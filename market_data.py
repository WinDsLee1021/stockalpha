"""Live market data client (Yahoo Finance, TWSE, CNN Fear & Greed, Google News RSS).

Uses Python standard library only, with thread-safe TTL caching and concurrent fetching.
"""
from __future__ import annotations

import datetime as dt
import email.utils
import html
import json
import re
import ssl
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, Dict, List, Optional, Tuple

from watchlist_store import KNOWN_SYMBOLS, get_symbol_meta, normalize_symbol

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
}

CNN_HEADERS = {
    **DEFAULT_HEADERS,
    "Referer": "https://edition.cnn.com/markets/fear-and-greed",
    "Origin": "https://edition.cnn.com",
}


class TTLCache:
    """Simple thread-safe in-memory TTL cache."""

    def __init__(self) -> None:
        self._store: Dict[str, Tuple[float, Any]] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> Optional[Any]:
        now = time.time()
        with self._lock:
            entry = self._store.get(key)
            if not entry:
                return None
            exp, val = entry
            if now > exp:
                self._store.pop(key, None)
                return None
            return val

    def set(self, key: str, value: Any, ttl_sec: float) -> Any:
        with self._lock:
            self._store[key] = (time.time() + ttl_sec, value)
        return value

    def clear(self) -> None:
        with self._lock:
            self._store.clear()


CACHE = TTLCache()


def _http_get_text(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 10.0) -> str:
    req = urllib.request.Request(url, headers=headers or DEFAULT_HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def _http_get_json(url: str, headers: Optional[Dict[str, str]] = None, timeout: float = 10.0) -> Any:
    return json.loads(_http_get_text(url, headers=headers, timeout=timeout))


def _parse_num(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    if not val:
        return 0.0
    s = str(val).replace(",", "").replace(" ", "").strip()
    try:
        return float(s)
    except ValueError:
        return 0.0


# ---------------------------------------------------------------------------
# Market session status (TWSE & US NYSE/NASDAQ)
# ---------------------------------------------------------------------------

def get_market_status() -> Dict[str, Any]:
    now_utc = dt.datetime.now(dt.timezone.utc)
    tw_now = now_utc + dt.timedelta(hours=8)
    # US Eastern Time approximation (EST -5, EDT -4 from Mar 2nd Sun to Nov 1st Sun)
    is_dst = 3 < now_utc.month < 11 or (now_utc.month == 3 and now_utc.day >= 10) or (now_utc.month == 11 and now_utc.day < 3)
    us_now = now_utc + dt.timedelta(hours=(-4 if is_dst else -5))

    tw_open = (
        tw_now.weekday() < 5
        and dt.time(9, 0) <= tw_now.time() <= dt.time(13, 35)
    )
    us_open = (
        us_now.weekday() < 5
        and dt.time(9, 30) <= us_now.time() <= dt.time(16, 0)
    )
    us_pre = us_now.weekday() < 5 and dt.time(4, 0) <= us_now.time() < dt.time(9, 30)
    us_after = us_now.weekday() < 5 and dt.time(16, 0) < us_now.time() <= dt.time(20, 0)

    us_label = "盤中交易" if us_open else ("盤前交易" if us_pre else ("盤後交易" if us_after else "休市中"))
    tw_label = "盤中交易" if tw_open else "已收盤 / 休市"

    return {
        "tw": {"open": tw_open, "label": tw_label, "local_time": tw_now.strftime("%Y-%m-%d %H:%M")},
        "us": {"open": us_open, "extended": us_pre or us_after, "label": us_label, "local_time": us_now.strftime("%Y-%m-%d %H:%M")},
        "updated_at": tw_now.strftime("%Y-%m-%d %H:%M:%S"),
    }


# ---------------------------------------------------------------------------
# Yahoo Finance OHLCV & Search
# ---------------------------------------------------------------------------

ALLOWED_CHART_RANGES = ("1mo", "3mo", "6mo", "1y", "2y", "5y")
ALLOWED_CHART_INTERVALS = ("1d", "1wk")


def fetch_yahoo_chart(
    symbol: str,
    range_str: str = "6mo",
    interval: str = "1d",
    force: bool = False,
) -> Optional[Dict[str, Any]]:
    """Fetch OHLCV candles and quote metadata from Yahoo Finance."""
    sym = normalize_symbol(symbol)
    if range_str not in ALLOWED_CHART_RANGES:
        range_str = "6mo"
    if interval not in ALLOWED_CHART_INTERVALS:
        interval = "1d"
    cache_key = f"yf:{sym}:{range_str}:{interval}"
    if not force:
        cached = CACHE.get(cache_key)
        if cached is not None:
            return cached

    encoded = urllib.parse.quote(sym, safe="")
    hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]
    last_err = None
    data = None
    for host in hosts:
        url = (
            f"https://{host}/v8/finance/chart/{encoded}"
            f"?interval={interval}&range={range_str}&includePrePost=false"
        )
        try:
            data = _http_get_json(url, timeout=9.0)
            break
        except Exception as exc:
            last_err = exc

    if not data:
        return None

    result_list = data.get("chart", {}).get("result")
    if not result_list:
        return None
    res = result_list[0]
    meta = res.get("meta", {})
    timestamps = res.get("timestamp") or []
    quote = (res.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    candles: List[Dict[str, Any]] = []
    seen_dates = set()
    for i, ts in enumerate(timestamps):
        if i >= len(closes):
            break
        c = closes[i]
        o = opens[i] if i < len(opens) else c
        h = highs[i] if i < len(highs) else c
        l = lows[i] if i < len(lows) else c
        v = volumes[i] if i < len(volumes) else 0
        if c is None or o is None or h is None or l is None:
            continue
        date_str = dt.datetime.fromtimestamp(ts, tz=dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d")
        if date_str in seen_dates and interval in ("1d", "1wk"):
            # Keep the latest bar for that date (handles intraday trailing bar on Yahoo)
            candles[-1] = {
                "time": date_str,
                "ts": int(ts),
                "open": round(float(o), 4),
                "high": round(float(h), 4),
                "low": round(float(l), 4),
                "close": round(float(c), 4),
                "volume": int(v or 0),
            }
            continue
        seen_dates.add(date_str)
        candles.append({
            "time": date_str,
            "ts": int(ts),
            "open": round(float(o), 4),
            "high": round(float(h), 4),
            "low": round(float(l), 4),
            "close": round(float(c), 4),
            "volume": int(v or 0),
        })

    if not candles:
        return None

    price = float(meta.get("regularMarketPrice") or candles[-1]["close"])
    prev_close = float(
        meta.get("chartPreviousClose")
        if len(candles) < 2
        else candles[-2]["close"]
    )
    # Prefer Yahoo previousClose if available & reasonable
    if meta.get("regularMarketPrice") and meta.get("previousClose"):
        prev_close = float(meta["previousClose"])
    elif len(candles) >= 2:
        prev_close = float(candles[-2]["close"])

    change = price - prev_close
    change_pct = (change / prev_close * 100.0) if prev_close else 0.0

    sym_meta = get_symbol_meta(sym, fallback_name=meta.get("shortName") or meta.get("longName"))
    payload = {
        "symbol": sym,
        "name": sym_meta["name"],
        "market": sym_meta["market"],
        "sector": sym_meta["sector"],
        "currency": meta.get("currency") or ("TWD" if sym_meta["market"] == "TW" else "USD"),
        "exchange": meta.get("exchangeName") or "",
        "price": round(price, 4),
        "prev_close": round(prev_close, 4),
        "change": round(change, 4),
        "change_pct": round(change_pct, 2),
        "day_high": round(float(meta.get("regularMarketDayHigh") or candles[-1]["high"]), 4),
        "day_low": round(float(meta.get("regularMarketDayLow") or candles[-1]["low"]), 4),
        "volume": int(meta.get("regularMarketVolume") or candles[-1]["volume"]),
        "fifty_two_week_high": round(float(meta.get("fiftyTwoWeekHigh") or max(x["high"] for x in candles)), 4),
        "fifty_two_week_low": round(float(meta.get("fiftyTwoWeekLow") or min(x["low"] for x in candles)), 4),
        "candles": candles,
        "fetched_at": time.time(),
    }

    ttl = 45.0 if range_str in ("1mo", "3mo", "6mo") else 120.0
    return CACHE.set(cache_key, payload, ttl)


def fetch_batch_charts(
    symbols: List[str],
    range_str: str = "6mo",
    interval: str = "1d",
    force: bool = False,
    max_workers: int = 10,
) -> Dict[str, Dict[str, Any]]:
    """Fetch multiple symbols concurrently."""
    unique_syms = list(dict.fromkeys(normalize_symbol(s) for s in symbols if s))
    results: Dict[str, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futs = {
            pool.submit(fetch_yahoo_chart, sym, range_str, interval, force): sym
            for sym in unique_syms
        }
        for fut in as_completed(futs):
            sym = futs[fut]
            try:
                res = fut.result()
                if res:
                    results[sym] = res
            except Exception:
                continue
    return results


def search_symbols(query: str) -> List[Dict[str, str]]:
    """Search TW & US symbols by code, English name, or Traditional Chinese name."""
    q = (query or "").strip()
    if not q:
        return []
    q_low = q.lower()
    matches: List[Dict[str, str]] = []
    seen = set()

    # 1. Local dictionary search (instant Chinese/code match)
    for sym, info in KNOWN_SYMBOLS.items():
        if info["market"] == "MACRO":
            continue
        if q_low in sym.lower() or q_low in info["name"].lower() or q_low in info["sector"].lower():
            matches.append({"symbol": sym, "name": info["name"], "market": info["market"], "sector": info["sector"]})
            seen.add(sym)

    # 2. Direct TW code helper if user types 4-6 digits (e.g., 2303, 00929, 8069)
    if q.isdigit() and 4 <= len(q) <= 6:
        for suffix in (".TW", ".TWO"):
            cand = f"{q}{suffix}"
            if cand not in seen:
                matches.append({"symbol": cand, "name": f"台股 {q}", "market": "TW", "sector": "上市" if suffix == ".TW" else "上櫃"})
                seen.add(cand)

    # 3. Live Yahoo Finance search
    try:
        url = (
            "https://query1.finance.yahoo.com/v1/finance/search?"
            + urllib.parse.urlencode({"q": q, "quotesCount": 8, "newsCount": 0})
        )
        data = _http_get_json(url, timeout=6.0)
        for item in data.get("quotes", []):
            sym = item.get("symbol")
            qtype = (item.get("quoteType") or "").upper()
            if not sym or sym in seen or qtype not in ("EQUITY", "ETF", "INDEX", ""):
                continue
            # Prefer TW and US markets
            exch = (item.get("exchange") or "").upper()
            if "." in sym and not (sym.endswith(".TW") or sym.endswith(".TWO")):
                continue
            meta = get_symbol_meta(sym, fallback_name=item.get("shortname") or item.get("longname") or sym)
            matches.append({
                "symbol": sym,
                "name": meta["name"],
                "market": meta["market"],
                "sector": item.get("sector") or meta["sector"],
                "exchange": exch,
            })
            seen.add(sym)
    except Exception:
        pass

    return matches[:12]


# ---------------------------------------------------------------------------
# CNN Fear & Greed + Crypto Fear & Greed
# ---------------------------------------------------------------------------

CNN_INDICATOR_LABELS = {
    "market_momentum_sp500": ("市場動能 (S&P 500 vs 125日均線)", "趨勢動能"),
    "stock_price_strength": ("股價強度 (52週新高 vs 新低家數)", "多頭廣度"),
    "stock_price_breadth": ("市場廣度 (上漲 vs 下跌成交量)", "資金擴散"),
    "put_call_options": ("選擇權 Put/Call 比率", "避險押注"),
    "market_volatility_vix": ("市場波動率 (VIX vs 50日均線)", "恐慌指標"),
    "junk_bond_demand": ("垃圾債需求 (高收益債利差)", "信用風險"),
    "safe_haven_demand": ("避險需求 (股市 vs 公債報酬差)", "避險輪動"),
}

RATING_ZH = {
    "extreme fear": "極度恐慌",
    "fear": "恐慌",
    "neutral": "中性",
    "greed": "貪婪",
    "extreme greed": "極度貪婪",
}


def fetch_sentiment(force: bool = False) -> Dict[str, Any]:
    cache_key = "sentiment:all"
    if not force:
        cached = CACHE.get(cache_key)
        if cached is not None:
            return cached

    cnn_result: Dict[str, Any] = {
        "available": False,
        "score": 50.0,
        "rating": "neutral",
        "rating_zh": "中性",
        "previous_close": None,
        "previous_1_week": None,
        "previous_1_month": None,
        "previous_1_year": None,
        "indicators": [],
        "history": [],
    }

    try:
        raw = _http_get_json("https://production.dataviz.cnn.io/index/fearandgreed/graphdata", headers=CNN_HEADERS, timeout=9.0)
        fg = raw.get("fear_and_greed", {})
        rating_en = str(fg.get("rating", "neutral")).lower()
        cnn_result.update({
            "available": True,
            "score": round(float(fg.get("score", 50.0)), 1),
            "rating": rating_en,
            "rating_zh": RATING_ZH.get(rating_en, rating_en),
            "timestamp": fg.get("timestamp"),
            "previous_close": round(float(fg.get("previous_close", 0)), 1) if fg.get("previous_close") is not None else None,
            "previous_1_week": round(float(fg.get("previous_1_week", 0)), 1) if fg.get("previous_1_week") is not None else None,
            "previous_1_month": round(float(fg.get("previous_1_month", 0)), 1) if fg.get("previous_1_month") is not None else None,
            "previous_1_year": round(float(fg.get("previous_1_year", 0)), 1) if fg.get("previous_1_year") is not None else None,
        })
        sub_list = []
        for key, (label, group) in CNN_INDICATOR_LABELS.items():
            sub = raw.get(key)
            if isinstance(sub, dict):
                r_en = str(sub.get("rating", "neutral")).lower()
                sub_list.append({
                    "key": key,
                    "label": label,
                    "group": group,
                    "score": round(float(sub.get("score", 50.0)), 1),
                    "rating": r_en,
                    "rating_zh": RATING_ZH.get(r_en, r_en),
                })
        cnn_result["indicators"] = sub_list

        hist = (raw.get("fear_and_greed_historical") or {}).get("data") or []
        cnn_result["history"] = [
            {
                "time": dt.datetime.fromtimestamp(pt["x"] / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%d"),
                "score": round(float(pt["y"]), 1),
            }
            for pt in hist[-30:]
            if isinstance(pt, dict) and "x" in pt and "y" in pt
        ]
    except Exception:
        pass

    crypto_fg: Dict[str, Any] = {"available": False, "score": 50, "rating_zh": "中性"}
    try:
        craw = _http_get_json("https://api.alternative.me/fng/?limit=2", timeout=6.0)
        if craw.get("data"):
            d0 = craw["data"][0]
            cls_en = str(d0.get("value_classification", "Neutral")).lower()
            crypto_fg = {
                "available": True,
                "score": int(d0.get("value", 50)),
                "rating": cls_en,
                "rating_zh": RATING_ZH.get(cls_en, d0.get("value_classification", "中性")),
                "previous": int(craw["data"][1]["value"]) if len(craw["data"]) > 1 else None,
            }
    except Exception:
        pass

    res = {"cnn": cnn_result, "crypto": crypto_fg}
    return CACHE.set(cache_key, res, 180.0)


# ---------------------------------------------------------------------------
# TWSE Institutional & Margin Chip Data (BFI82U, MI_MARGN, T86)
# ---------------------------------------------------------------------------

def _twse_fetch_with_lookback(base_url: str, max_days: int = 8) -> Optional[Dict[str, Any]]:
    """Query TWSE RWD JSON endpoint, walking back calendar days on weekends/holidays."""
    # Try default (latest) first
    try:
        data = _http_get_json(base_url, timeout=9.0)
        if data.get("stat") == "OK" and (data.get("data") or data.get("tables")):
            return data
    except Exception:
        pass

    today_tw = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
    sep = "&" if "?" in base_url else "?"
    for offset in range(1, max_days + 1):
        d = today_tw - dt.timedelta(days=offset)
        if d.weekday() >= 5:
            continue
        url = f"{base_url}{sep}date={d.strftime('%Y%m%d')}"
        try:
            data = _http_get_json(url, timeout=9.0)
            if data.get("stat") == "OK" and (data.get("data") or data.get("tables")):
                return data
        except Exception:
            continue
    return None


def fetch_tw_chips(force: bool = False) -> Dict[str, Any]:
    """Fetch TWSE Three Major Institutional Investors, Margin Trading, and Stock-level T86."""
    cache_key = "twse:chips"
    if not force:
        cached = CACHE.get(cache_key)
        if cached is not None:
            return cached

    with ThreadPoolExecutor(max_workers=3) as pool:
        f_bfi = pool.submit(_twse_fetch_with_lookback, "https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json")
        f_margn = pool.submit(_twse_fetch_with_lookback, "https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?selectType=MS&response=json")
        f_t86 = pool.submit(_twse_fetch_with_lookback, "https://www.twse.com.tw/rwd/zh/fund/T86?selectType=ALLBUT0999&response=json")

        bfi_raw = f_bfi.result()
        margn_raw = f_margn.result()
        t86_raw = f_t86.result()

    # 1. Parse BFI82U (unit: NTD -> convert to 億元)
    institutional: Dict[str, Any] = {
        "available": False,
        "date": "",
        "title": "",
        "foreign_bn": 0.0,
        "trust_bn": 0.0,
        "dealer_self_bn": 0.0,
        "dealer_hedge_bn": 0.0,
        "dealer_total_bn": 0.0,
        "total_bn": 0.0,
        "rows": [],
        "interpretation": "暫無最新法人資料",
    }
    if bfi_raw and bfi_raw.get("data"):
        institutional["available"] = True
        institutional["date"] = bfi_raw.get("date", "")
        institutional["title"] = bfi_raw.get("title", "三大法人買賣金額統計表")
        rows = []
        foreign_net = 0.0
        trust_net = 0.0
        dealer_self = 0.0
        dealer_hedge = 0.0
        total_net = 0.0
        for row in bfi_raw["data"]:
            if len(row) < 4:
                continue
            label = str(row[0]).strip()
            buy_bn = round(_parse_num(row[1]) / 1e8, 2)
            sell_bn = round(_parse_num(row[2]) / 1e8, 2)
            net_bn = round(_parse_num(row[3]) / 1e8, 2)
            rows.append({"name": label, "buy_bn": buy_bn, "sell_bn": sell_bn, "net_bn": net_bn})
            if "外資及陸資(不含" in label:
                foreign_net += net_bn
            elif "外資自營商" in label:
                foreign_net += net_bn
            elif "投信" in label:
                trust_net = net_bn
            elif "自營商(自行買賣)" in label:
                dealer_self = net_bn
            elif "自營商(避險)" in label:
                dealer_hedge = net_bn
            elif "合計" in label:
                total_net = net_bn

        dealer_total = round(dealer_self + dealer_hedge, 2)
        foreign_net = round(foreign_net, 2)
        if total_net == 0.0:
            total_net = round(foreign_net + trust_net + dealer_total, 2)

        institutional.update({
            "foreign_bn": foreign_net,
            "trust_bn": trust_net,
            "dealer_self_bn": dealer_self,
            "dealer_hedge_bn": dealer_hedge,
            "dealer_total_bn": dealer_total,
            "total_bn": total_net,
            "rows": rows,
        })

        # Smart institutional interpretation
        if foreign_net > 80 and trust_net > 0:
            interp = f"外資大買 {foreign_net:+.1f} 億且投信同步偏多，土洋合流有利多方延續。"
        elif foreign_net > 50 and trust_net < 0:
            interp = f"外資大買 {foreign_net:+.1f} 億主導盤勢，投信逢高調節（土洋對作），權值股相對強勢。"
        elif foreign_net < -80 and trust_net > 0:
            interp = f"外資大賣 {foreign_net:+.1f} 億提款，投信護盤承接（土洋對作），留意權值股賣壓。"
        elif foreign_net < -80 and trust_net < 0:
            interp = f"外資與投信同步賣超（三大法人合計 {total_net:+.1f} 億），籌碼明顯偏空，建議控制倉位。"
        elif total_net > 30:
            interp = f"三大法人合計買超 {total_net:+.1f} 億，整體籌碼偏多支撐大盤。"
        elif total_net < -30:
            interp = f"三大法人合計賣超 {total_net:+.1f} 億，短線籌碼承壓，宜待止穩。"
        else:
            interp = f"三大法人買賣超 {total_net:+.1f} 億呈中性整理，盤勢以個股輪動為主。"
        institutional["interpretation"] = interp

    # 2. Parse MI_MARGN (信用交易融資融券)
    margin: Dict[str, Any] = {
        "available": False,
        "date": "",
        "margin_balance_bn": 0.0,
        "margin_change_bn": 0.0,
        "margin_lots": 0,
        "margin_lots_change": 0,
        "short_lots": 0,
        "short_lots_change": 0,
        "short_to_margin_pct": 0.0,
        "interpretation": "暫無最新信用交易資料",
    }
    if margn_raw:
        tables = margn_raw.get("tables") or []
        if tables and tables[0].get("data"):
            margin["available"] = True
            margin["date"] = margn_raw.get("date", "")
            for row in tables[0]["data"]:
                if len(row) < 6:
                    continue
                item_name = str(row[0])
                prev_val = _parse_num(row[4])
                curr_val = _parse_num(row[5])
                diff = curr_val - prev_val
                if "融資金額" in item_name:
                    # 單位：仟元 -> 億元 (/ 1e5)
                    margin["margin_balance_bn"] = round(curr_val / 1e5, 2)
                    margin["margin_change_bn"] = round(diff / 1e5, 2)
                elif "融資(交易單位)" in item_name:
                    margin["margin_lots"] = int(curr_val)
                    margin["margin_lots_change"] = int(diff)
                elif "融券(交易單位)" in item_name:
                    margin["short_lots"] = int(curr_val)
                    margin["short_lots_change"] = int(diff)
            if margin["margin_lots"] > 0:
                margin["short_to_margin_pct"] = round(margin["short_lots"] / margin["margin_lots"] * 100.0, 2)

            mc = margin["margin_change_bn"]
            inst_tot = institutional["total_bn"]
            if mc < -10 and inst_tot > 0:
                margin["interpretation"] = f"融資減少 {mc:+.1f} 億、法人買超，散戶退場籌碼沉澱，屬健康多頭結構。"
            elif mc > 20 and inst_tot < 0:
                margin["interpretation"] = f"融資大增 {mc:+.1f} 億但法人賣超，籌碼流向散戶，須提防短線多殺多風險。"
            elif mc > 25:
                margin["interpretation"] = f"融資增加 {mc:+.1f} 億，散戶追價情緒偏熱，留意高檔震盪。"
            elif mc < -15:
                margin["interpretation"] = f"融資大減 {mc:+.1f} 億，浮額有效清洗，有助築底反彈。"
            else:
                margin["interpretation"] = f"融資餘額 {margin['margin_balance_bn']:.1f} 億（日變動 {mc:+.2f} 億），散戶槓桿水位平穩。"

    # 3. Parse T86 (個股三大法人買賣超，單位：股 -> 換算張數 / 1000)
    stock_chips_map: Dict[str, Dict[str, Any]] = {}
    parsed_t86: List[Dict[str, Any]] = []
    if t86_raw and t86_raw.get("data"):
        for row in t86_raw["data"]:
            if len(row) < 19:
                continue
            code = str(row[0]).strip()
            name = str(row[1]).strip()
            foreign_lots = round((_parse_num(row[4]) + _parse_num(row[7])) / 1000.0, 1)
            trust_lots = round(_parse_num(row[10]) / 1000.0, 1)
            dealer_lots = round(_parse_num(row[11]) / 1000.0, 1)
            total_lots = round(_parse_num(row[18]) / 1000.0, 1)
            rec = {
                "code": code,
                "symbol": f"{code}.TW",
                "name": name,
                "foreign_lots": foreign_lots,
                "trust_lots": trust_lots,
                "dealer_lots": dealer_lots,
                "total_lots": total_lots,
            }
            stock_chips_map[code] = rec
            stock_chips_map[f"{code}.TW"] = rec
            # Filter out leveraged/warrant clutter for cleaner top-10 lists unless standard stock/ETF
            if len(code) <= 6:
                parsed_t86.append(rec)

    rankings = {
        "foreign_buy": sorted(parsed_t86, key=lambda x: x["foreign_lots"], reverse=True)[:10],
        "foreign_sell": sorted(parsed_t86, key=lambda x: x["foreign_lots"])[:10],
        "trust_buy": sorted(parsed_t86, key=lambda x: x["trust_lots"], reverse=True)[:10],
        "total_buy": sorted(parsed_t86, key=lambda x: x["total_lots"], reverse=True)[:10],
        "total_sell": sorted(parsed_t86, key=lambda x: x["total_lots"])[:10],
    }

    result = {
        "date": institutional["date"] or margin["date"] or (t86_raw.get("date", "") if t86_raw else ""),
        "institutional": institutional,
        "margin": margin,
        "rankings": rankings,
        "stock_map": stock_chips_map,
    }
    return CACHE.set(cache_key, result, 300.0)


# ---------------------------------------------------------------------------
# Financial News (Google News RSS + Sentiment Classifier)
# ---------------------------------------------------------------------------

BULLISH_KW = [
    "大漲", "創高", "新高", "反彈", "強漲", "買超", "利多", "上看", "看好", "降息",
    "突破", "勁揚", "飆漲", "翻紅", "走高", "暢旺", "優於預期", "暴漲", "回溫", "收紅",
    "surge", "rally", "record high", "beats", "upgrade", "bullish", "soars", "jumps",
]
BEARISH_KW = [
    "大跌", "重挫", "暴跌", "賣超", "利空", "破底", "下修", "看壞", "升息", "通膨",
    "跳水", "翻黑", "走低", "疲軟", "不如預期", "恐慌", "急殺", "收黑", "崩", "警訊",
    "plunge", "slump", "falls", "drops", "downgrade", "bearish", "crash", "fears", "tariff",
]


def _classify_news_sentiment(title: str) -> str:
    t = title.lower()
    b_score = sum(1 for k in BULLISH_KW if k in t)
    s_score = sum(1 for k in BEARISH_KW if k in t)
    if b_score > s_score:
        return "bullish"
    if s_score > b_score:
        return "bearish"
    return "neutral"


def _format_rel_ts(ts: float) -> str:
    if not ts or ts <= 0:
        return ""
    diff_min = max(0, int((time.time() - ts) / 60))
    if diff_min < 1:
        return "剛剛"
    if diff_min < 60:
        return f"{diff_min} 分鐘前"
    if diff_min < 1440:
        return f"{diff_min // 60} 小時前"
    return f"{diff_min // 1440} 天前"


def _strip_html_tags(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", str(s or ""))).strip()


def _format_pub_time(pub_date: str) -> Tuple[str, float]:
    if not pub_date:
        return "", 0.0
    try:
        parsed = email.utils.parsedate_to_datetime(pub_date)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        ts = parsed.timestamp()
        return _format_rel_ts(ts), ts
    except Exception:
        return pub_date[:16], 0.0


def _fetch_cnyes_list(category: str, limit: int = 15) -> List[Dict[str, Any]]:
    url = f"https://api.cnyes.com/media/api/v1/newslist/category/{category}?limit={limit}"
    data = _http_get_json(url, timeout=5.0)
    arr = (data.get("items") or {}).get("data") or []
    out: List[Dict[str, Any]] = []
    for x in arr:
        title = _strip_html_tags(x.get("title", ""))
        if not title:
            continue
        ts = float(x.get("publishAt") or 0)
        news_id = x.get("newsId")
        out.append({
            "title": title,
            "link": f"https://news.cnyes.com/news/id/{news_id}" if news_id else "https://news.cnyes.com/",
            "source": "鉅亨網 Anue",
            "published_rel": _format_rel_ts(ts),
            "published_ts": ts,
            "sentiment": _classify_news_sentiment(title),
        })
    return out


def _fetch_cnyes_search(q: str, limit: int = 15) -> List[Dict[str, Any]]:
    url = "https://api.cnyes.com/media/api/v1/search?" + urllib.parse.urlencode({"q": q, "limit": limit})
    data = _http_get_json(url, timeout=5.0)
    arr = (data.get("items") or {}).get("data") or []
    out: List[Dict[str, Any]] = []
    for x in arr:
        title = _strip_html_tags(x.get("title", ""))
        if not title:
            continue
        ts = float(x.get("publishAt") or 0)
        news_id = x.get("newsId")
        out.append({
            "title": title,
            "link": f"https://news.cnyes.com/news/id/{news_id}" if news_id else "https://news.cnyes.com/",
            "source": "鉅亨網 Anue",
            "published_rel": _format_rel_ts(ts),
            "published_ts": ts,
            "sentiment": _classify_news_sentiment(title),
        })
    return out


def _fetch_yahoo_news(q: str, limit: int = 10) -> List[Dict[str, Any]]:
    url = (
        "https://query1.finance.yahoo.com/v1/finance/search?"
        + urllib.parse.urlencode({"q": q, "quotesCount": 0, "newsCount": limit})
    )
    data = _http_get_json(url, timeout=5.0)
    out: List[Dict[str, Any]] = []
    for x in data.get("news") or []:
        title = str(x.get("title") or "").strip()
        if not title:
            continue
        ts = float(x.get("providerPublishTime") or 0)
        out.append({
            "title": title,
            "link": str(x.get("link") or "https://finance.yahoo.com/").strip(),
            "source": str(x.get("publisher") or "Yahoo Finance").strip(),
            "published_rel": _format_rel_ts(ts),
            "published_ts": ts,
            "sentiment": _classify_news_sentiment(title),
        })
    return out


def _fetch_google_news_rss(search_q: str, limit: int = 18) -> List[Dict[str, Any]]:
    url = (
        "https://news.google.com/rss/search?"
        + urllib.parse.urlencode({
            "q": f"{search_q} when:3d",
            "hl": "zh-TW",
            "gl": "TW",
            "ceid": "TW:zh-Hant",
        })
    )
    items: List[Dict[str, Any]] = []
    xml_text = _http_get_text(url, timeout=8.0)
    root = ET.fromstring(xml_text)
    for item in root.findall(".//item"):
        raw_title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        source_el = item.find("source")
        source = source_el.text.strip() if source_el is not None and source_el.text else ""
        clean_title = re.sub(r"\s*-\s*[^-]+$", "", raw_title).strip() if source else raw_title
        if not clean_title:
            continue
        rel_time, ts = _format_pub_time(pub_date)
        items.append({
            "title": clean_title,
            "link": link,
            "source": source or "財經新聞",
            "published_rel": rel_time,
            "published_ts": ts,
            "sentiment": _classify_news_sentiment(clean_title),
        })
        if len(items) >= limit:
            break
    return items


_NEWS_STOP_TOKENS = {"股價", "新聞", "etf", "adr", "inc", "corp", "co", "ltd", "holdings", "the", "and", "or"}


def _extract_news_keywords(query: str) -> Tuple[List[str], List[str]]:
    """Extract (full_phrases, sub_tokens) from a user or stock news query."""
    parts = [re.sub(r"股價", "", p).strip() for p in re.split(r"\s+OR\s+", query, flags=re.IGNORECASE)]
    phrases = [p.lower() for p in parts if p]
    tokens: List[str] = []
    seen = set()
    for p in phrases:
        for tok in re.split(r"[\s()/、,，]+", p):
            tok = tok.strip()
            if len(tok) < 2 or tok in _NEWS_STOP_TOKENS or tok in seen:
                continue
            seen.add(tok)
            tokens.append(tok)
    return phrases, tokens


def _news_relevance_score(title: str, phrases: List[str], tokens: List[str]) -> int:
    t = title.lower()
    score = 0
    matched_tokens = set()

    def _hit(kw: str) -> bool:
        if kw.isascii() and len(kw) <= 4:
            return re.search(rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])", t) is not None
        return kw in t

    for p in phrases:
        if p and _hit(p):
            score += 3
            matched_tokens.add(p)
    for tok in tokens:
        if tok not in matched_tokens and _hit(tok):
            score += 2
            matched_tokens.add(tok)
    return score


def fetch_news(topic: str = "all", query: Optional[str] = None, limit: int = 18, force: bool = False) -> Dict[str, Any]:
    """Fetch financial news from cnyes Anue + Yahoo Finance (with Google News RSS fallback)."""
    norm_topic = (topic or "all").strip().lower()
    if norm_topic not in ("all", "tw", "us", "stock"):
        norm_topic = "all"
    clean_query = (query or "").strip() or None

    cache_key = f"news:{norm_topic}:{clean_query or ''}:{limit}"
    if not force:
        cached = CACHE.get(cache_key)
        if cached is not None:
            return cached

    raw_items: List[Dict[str, Any]] = []
    try:
        if clean_query:
            parts = [re.sub(r"股價", "", p).strip() for p in re.split(r"\s+OR\s+", clean_query, flags=re.IGNORECASE)]
            parts = [p for p in parts if p]
            primary_full = parts[0] if parts else clean_query
            # For mixed Chinese+English names like "輝達 NVIDIA", cnyes works best with the leading term
            cnyes_q = primary_full.split()[0] if (" " in primary_full and not primary_full.isascii()) else primary_full
            ticker_q = parts[1] if len(parts) > 1 else primary_full

            with ThreadPoolExecutor(max_workers=2) as pool:
                f_cn = pool.submit(_fetch_cnyes_search, cnyes_q, max(limit, 15))
                f_yf = pool.submit(_fetch_yahoo_news, ticker_q, 10)
                try:
                    raw_items.extend(f_cn.result())
                except Exception:
                    pass
                try:
                    raw_items.extend(f_yf.result())
                except Exception:
                    pass
        elif norm_topic == "tw":
            try:
                raw_items.extend(_fetch_cnyes_list("tw_stock", limit))
            except Exception:
                pass
        elif norm_topic == "us":
            with ThreadPoolExecutor(max_workers=2) as pool:
                f_cn = pool.submit(_fetch_cnyes_list, "us_stock", limit)
                f_yf = pool.submit(_fetch_yahoo_news, "S&P 500 Nasdaq", 6)
                try:
                    raw_items.extend(f_cn.result())
                except Exception:
                    pass
                try:
                    raw_items.extend(f_yf.result())
                except Exception:
                    pass
        else:
            with ThreadPoolExecutor(max_workers=2) as pool:
                f_tw = pool.submit(_fetch_cnyes_list, "tw_stock", max(12, limit))
                f_us = pool.submit(_fetch_cnyes_list, "us_stock", max(12, limit))
                try:
                    raw_items.extend(f_tw.result())
                except Exception:
                    pass
                try:
                    raw_items.extend(f_us.result())
                except Exception:
                    pass
    except Exception:
        pass

    # Dedup & relevance-rank when query is given, with Google News RSS fallback
    if clean_query:
        phrases, tokens = _extract_news_keywords(clean_query)
        scored_existing = [
            (it, _news_relevance_score(it["title"], phrases, tokens))
            for it in raw_items
            if it.get("title")
        ]
        matched_cnt = sum(1 for _, rel in scored_existing if rel > 0)
        if matched_cnt < min(3, limit):
            try:
                rss_items = _fetch_google_news_rss(clean_query, limit=max(limit, 12))
                raw_items.extend(rss_items)
            except Exception:
                pass

        best_by_title: Dict[str, Tuple[int, Dict[str, Any]]] = {}
        for it in raw_items:
            title = it.get("title", "")
            if not title:
                continue
            rel = _news_relevance_score(title, phrases, tokens)
            prev = best_by_title.get(title)
            if prev is None or (rel, it.get("published_ts", 0.0)) > (prev[0], prev[1].get("published_ts", 0.0)):
                best_by_title[title] = (rel, it)

        all_entries = list(best_by_title.values())
        relevant_entries = [(rel, it) for rel, it in all_entries if rel > 0]
        chosen = relevant_entries if relevant_entries else all_entries
        chosen.sort(key=lambda pair: (min(pair[0], 3), pair[1].get("published_ts", 0.0)), reverse=True)
        items = [it for _, it in chosen[:limit]]
    else:
        if not raw_items:
            if norm_topic == "tw":
                rss_q = "台股 OR 台積電 OR 外資 OR 加權指數"
            elif norm_topic == "us":
                rss_q = "美股 OR 輝達 OR 聯準會 OR 標普500 OR 那斯達克"
            else:
                rss_q = "台股 OR 美股 OR 聯準會 OR 費半 OR AI概念股"
            try:
                raw_items = _fetch_google_news_rss(rss_q, limit=limit)
            except Exception:
                raw_items = []

        seen_titles = set()
        items = []
        for it in sorted(raw_items, key=lambda x: x.get("published_ts", 0.0), reverse=True):
            title = it.get("title", "")
            if not title or title in seen_titles:
                continue
            seen_titles.add(title)
            items.append(it)
            if len(items) >= limit:
                break

    bull_cnt = sum(1 for x in items if x["sentiment"] == "bullish")
    bear_cnt = sum(1 for x in items if x["sentiment"] == "bearish")
    neut_cnt = len(items) - bull_cnt - bear_cnt

    result = {
        "topic": norm_topic,
        "query": clean_query or "",
        "summary": {
            "total": len(items),
            "bullish": bull_cnt,
            "bearish": bear_cnt,
            "neutral": neut_cnt,
        },
        "items": items,
    }
    return CACHE.set(cache_key, result, 180.0)


# ---------------------------------------------------------------------------
# Fast 5-Second Real-Time Quote Engine (TWSE Official MIS + US Pre/Reg/Post)
# ---------------------------------------------------------------------------

_MIS_SSL_CTX = ssl._create_unverified_context()


def _symbol_to_mis_ch(sym: str) -> Optional[str]:
    if sym == "^TWII":
        return "tse_t00.tw"
    if sym.endswith(".TW"):
        return f"tse_{sym[:-3]}.tw"
    if sym.endswith(".TWO"):
        return f"otc_{sym[:-4]}.tw"
    return None


def _parse_mis_levels(prices_str: str, vols_str: str) -> List[Dict[str, Any]]:
    ps = [x for x in (prices_str or "").split("_") if x and x != "-"]
    vs = [x for x in (vols_str or "").split("_") if x and x != "-"]
    levels = []
    for idx in range(min(5, len(ps))):
        p = _parse_num(ps[idx])
        v = int(_parse_num(vs[idx])) if idx < len(vs) else 0
        if p > 0:
            levels.append({"price": round(p, 2), "vol": v})
    return levels


def fetch_tw_mis_quotes(symbols: List[str], force: bool = False) -> Dict[str, Dict[str, Any]]:
    """Batch-fetch official Taiwan Stock Exchange / TPEx real-time quotes via MIS API."""
    ch_to_sym: Dict[str, str] = {}
    for raw in symbols:
        sym = normalize_symbol(raw)
        ch = _symbol_to_mis_ch(sym)
        if ch:
            ch_to_sym[ch] = sym
    if not ch_to_sym:
        return {}

    results: Dict[str, Dict[str, Any]] = {}
    to_fetch: List[str] = []
    if not force:
        for ch, sym in ch_to_sym.items():
            cached = CACHE.get(f"rt:{sym}")
            if cached is not None:
                results[sym] = cached
            else:
                to_fetch.append(ch)
    else:
        to_fetch = list(ch_to_sym.keys())

    # Fetch in chunks of 25 symbols per TWSE MIS call
    for start in range(0, len(to_fetch), 25):
        chunk = to_fetch[start : start + 25]
        ex_ch = "|".join(chunk)
        url = f"https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch={urllib.parse.quote(ex_ch, safe='|_')}&json=1&delay=0"
        try:
            req = urllib.request.Request(url, headers={
                **DEFAULT_HEADERS,
                "Referer": "https://mis.twse.com.tw/stock/index.jsp",
            })
            with urllib.request.urlopen(req, timeout=6.0, context=_MIS_SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
        except Exception:
            continue

        for m in data.get("msgArray") or []:
            code = str(m.get("c") or "").strip()
            ex = str(m.get("ex") or "tse").strip().lower()
            ch_key = f"{ex}_{code}.tw"
            sym = ch_to_sym.get(ch_key) or ch_to_sym.get(f"tse_{code}.tw") or ch_to_sym.get(f"otc_{code}.tw")
            if not sym:
                continue

            prev_close = _parse_num(m.get("y"))
            last_trade = _parse_num(m.get("z"))
            bids = _parse_mis_levels(m.get("b", ""), m.get("g", ""))
            asks = _parse_mis_levels(m.get("a", ""), m.get("f", ""))

            # During pre-open or no-trade tick, z may be '-' -> fallback to top bid/ask or prev_close
            price = last_trade
            if price <= 0:
                if bids:
                    price = bids[0]["price"]
                elif asks:
                    price = asks[0]["price"]
                else:
                    price = prev_close

            if price <= 0:
                continue

            change = price - prev_close if prev_close > 0 else 0.0
            change_pct = (change / prev_close * 100.0) if prev_close > 0 else 0.0
            o_val = _parse_num(m.get("o")) or price
            h_val = _parse_num(m.get("h")) or price
            l_val = _parse_num(m.get("l")) or price
            vol_lots = int(_parse_num(m.get("v")))

            tw_open = get_market_status()["tw"]["open"]
            q = {
                "symbol": sym,
                "price": round(price, 2),
                "prev_close": round(prev_close, 2),
                "change": round(change, 2),
                "change_pct": round(change_pct, 2),
                "open": round(o_val, 2),
                "high": round(h_val, 2),
                "low": round(l_val, 2),
                "volume": vol_lots * 1000 if sym != "^TWII" else vol_lots,
                "volume_lots": vol_lots,
                "quote_time": str(m.get("t") or ""),
                "source": "TWSE官方即時" if tw_open else "TWSE官方收盤",
                "session": "TWSE即時" if tw_open else "TWSE收盤",
                "orderbook": {"bids": bids, "asks": asks} if (bids or asks) else None,
            }
            CACHE.set(f"rt:{sym}", q, 4.0)
            results[sym] = q

    return results


def _fetch_prev_trading_close_5d(sym: str, force: bool = False) -> Optional[float]:
    """Fetch previous trading day's close from Yahoo 5d/1d chart (fixes ^VIX 0.00% after close)."""
    cache_key = f"prev5d:{sym}"
    if not force:
        cached = CACHE.get(cache_key)
        if cached is not None:
            return cached

    encoded = urllib.parse.quote(sym, safe="")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?interval=1d&range=5d&includePrePost=false"
    try:
        data = _http_get_json(url, timeout=5.0)
        res_list = data.get("chart", {}).get("result")
        if not res_list:
            return None
        res = res_list[0]
        timestamps = res.get("timestamp") or []
        quote = (res.get("indicators", {}).get("quote") or [{}])[0]
        closes = quote.get("close") or []
        daily_closes: List[float] = []
        seen_dates: Dict[str, int] = {}
        for i, ts in enumerate(timestamps):
            if i >= len(closes) or closes[i] is None:
                continue
            d_str = dt.datetime.fromtimestamp(ts, tz=dt.timezone.utc).strftime("%Y-%m-%d")
            c_val = float(closes[i])
            if d_str in seen_dates:
                daily_closes[seen_dates[d_str]] = c_val
            else:
                seen_dates[d_str] = len(daily_closes)
                daily_closes.append(c_val)
        if len(daily_closes) >= 2 and daily_closes[-2] > 0:
            return CACHE.set(cache_key, daily_closes[-2], 60.0)
    except Exception:
        return None
    return None


def fetch_us_live_quote(symbol: str, force: bool = False) -> Optional[Dict[str, Any]]:
    """Fetch fast 1-minute US/Global intraday quote including Pre-market & After-hours."""
    sym = normalize_symbol(symbol)
    cache_key = f"rt:{sym}"
    if not force:
        cached = CACHE.get(cache_key)
        if cached is not None:
            return cached

    encoded = urllib.parse.quote(sym, safe="")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?interval=1m&range=1d&includePrePost=true"
    try:
        data = _http_get_json(url, timeout=6.0)
    except Exception:
        return None

    res_list = data.get("chart", {}).get("result")
    if not res_list:
        return None
    res = res_list[0]
    meta = res.get("meta", {})
    timestamps = res.get("timestamp") or []
    quote = (res.get("indicators", {}).get("quote") or [{}])[0]
    closes = quote.get("close") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    opens = quote.get("open") or []

    now_ts = time.time()
    periods = meta.get("currentTradingPeriod") or {}
    pre_p = periods.get("pre") or {}
    reg_p = periods.get("regular") or {}
    post_p = periods.get("post") or {}

    in_pre = pre_p.get("start", 0) <= now_ts <= pre_p.get("end", 0)
    in_reg = reg_p.get("start", 0) <= now_ts <= reg_p.get("end", 0)
    in_post = post_p.get("start", 0) <= now_ts <= post_p.get("end", 0)

    # Latest valid 1m close (captures pre-market / after-hours trades too!)
    last_bar_close = None
    last_bar_ts = None
    for idx in range(len(closes) - 1, -1, -1):
        if closes[idx] is not None:
            last_bar_close = float(closes[idx])
            last_bar_ts = timestamps[idx] if idx < len(timestamps) else None
            break

    reg_price = float(meta.get("regularMarketPrice") or last_bar_close or 0.0)
    prev_close = float(meta.get("chartPreviousClose") or meta.get("previousClose") or reg_price)

    if in_pre and last_bar_close is not None:
        price = last_bar_close
        session_lbl = "美股盤前即時"
    elif in_post and last_bar_close is not None:
        price = last_bar_close
        session_lbl = "美股盤後即時"
    elif in_reg:
        price = reg_price
        session_lbl = "美股盤中即時"
    else:
        # After post-market close: show regular close (or extended if very recent)
        price = reg_price
        session_lbl = "收盤價"

    if price <= 0:
        return None

    # Yahoo 1m/1d returns chartPreviousClose == regularMarketPrice for ^VIX (and some symbols) after close.
    # Resolve the true previous trading day close from 5d/1d daily bars.
    if sym == "^VIX" or (not in_pre and abs(price - prev_close) < 1e-6):
        daily_prev = _fetch_prev_trading_close_5d(sym, force=force)
        if daily_prev and daily_prev > 0:
            prev_close = daily_prev

    change = price - prev_close
    change_pct = (change / prev_close * 100.0) if prev_close else 0.0
    qt_ts = last_bar_ts or meta.get("regularMarketTime") or int(now_ts)
    quote_time = dt.datetime.fromtimestamp(qt_ts, tz=dt.timezone(dt.timedelta(hours=8))).strftime("%H:%M:%S")

    valid_opens = [x for x in opens if x is not None]
    valid_highs = [x for x in highs if x is not None]
    valid_lows = [x for x in lows if x is not None]

    q = {
        "symbol": sym,
        "price": round(price, 4),
        "regular_price": round(reg_price, 4),
        "prev_close": round(prev_close, 4),
        "change": round(change, 4),
        "change_pct": round(change_pct, 2),
        "open": round(float(valid_opens[0]), 4) if valid_opens else round(price, 4),
        "high": round(float(meta.get("regularMarketDayHigh") or (max(valid_highs) if valid_highs else price)), 4),
        "low": round(float(meta.get("regularMarketDayLow") or (min(valid_lows) if valid_lows else price)), 4),
        "volume": int(meta.get("regularMarketVolume") or 0),
        "quote_time": quote_time,
        "source": "Yahoo即時",
        "session": session_lbl,
        "extended": in_pre or in_post,
    }
    return CACHE.set(cache_key, q, 4.0)


def fetch_live_quotes_batch(
    symbols: List[str],
    active_symbol: Optional[str] = None,
    force: bool = False,
) -> Dict[str, Dict[str, Any]]:
    """Fetch real-time quotes concurrently: TW via official TWSE MIS, US/Global via Yahoo 1m."""
    norm_syms = list(dict.fromkeys(normalize_symbol(s) for s in symbols if s))
    tw_syms = [s for s in norm_syms if _symbol_to_mis_ch(s) is not None]
    other_syms = [s for s in norm_syms if _symbol_to_mis_ch(s) is None]

    results: Dict[str, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=12) as pool:
        f_tw = pool.submit(fetch_tw_mis_quotes, tw_syms, force) if tw_syms else None
        f_others = {pool.submit(fetch_us_live_quote, s, force): s for s in other_syms}

        if f_tw is not None:
            try:
                results.update(f_tw.result())
            except Exception:
                pass
        for fut in as_completed(f_others):
            s = f_others[fut]
            try:
                q = fut.result()
                if q:
                    results[s] = q
            except Exception:
                continue

    # Strip orderbook from non-active symbols to keep 5s payload compact
    act_norm = normalize_symbol(active_symbol) if active_symbol else ""
    compact: Dict[str, Dict[str, Any]] = {}
    for sym, q in results.items():
        if sym == act_norm:
            compact[sym] = q
        else:
            compact[sym] = {k: v for k, v in q.items() if k != "orderbook"}
    return compact
