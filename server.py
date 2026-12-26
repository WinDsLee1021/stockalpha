"""Local multi-threaded HTTP server for StockAlpha TW/US Market Bull-Bear Analyzer."""
from __future__ import annotations

import json
import mimetypes
import os
import sys
import traceback
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional

from analytics import (
    analyze_fund_flows,
    analyze_symbol,
    analyze_vix_regime,
    build_market_verdict,
)
from market_data import (
    ALLOWED_CHART_INTERVALS,
    ALLOWED_CHART_RANGES,
    CACHE,
    fetch_batch_charts,
    fetch_live_quotes_batch,
    fetch_news,
    fetch_sentiment,
    fetch_tw_chips,
    fetch_tw_mis_quotes,
    fetch_yahoo_chart,
    get_market_status,
    search_symbols,
)
from watchlist_store import (
    KNOWN_SYMBOLS,
    SCREENER_BASE_UNIVERSE,
    add_to_watchlist,
    infer_market,
    load_watchlist,
    normalize_symbol,
    remove_from_watchlist,
    reset_watchlist,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
MAX_JSON_BODY_BYTES = 65536
ALLOWED_NEWS_TOPICS = ("all", "tw", "us", "stock")

INDEX_SYMBOLS = ["^TWII", "0050.TW", "^GSPC", "^IXIC", "^DJI", "^SOX", "^RUT"]
MACRO_SYMBOLS = ["^VIX", "^TNX", "DX-Y.NYB", "TWD=X", "GC=F", "CL=F", "BTC-USD"]
SECTOR_SYMBOLS = ["SMH", "XLK", "XLC", "XLY", "XLF", "XLI", "XLE", "XLV", "XLP", "XLU", "XLRE", "TLT", "GLD", "HYG"]


def _apply_twse_name(ch: Dict[str, Any], stock_map: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    """Prefer TWSE T86 Traditional Chinese name for unknown .TW symbols over Yahoo's truncated English name."""
    sym = ch.get("symbol", "")
    if sym and sym not in KNOWN_SYMBOLS:
        chip_rec = stock_map.get(sym)
        if chip_rec and chip_rec.get("name"):
            ch = dict(ch)
            ch["name"] = chip_rec["name"]
    return ch


def _build_overview(force: bool = False) -> Dict[str, Any]:
    if force:
        CACHE.clear()
    watchlist = load_watchlist()
    wl_syms = [w["symbol"] for w in watchlist]

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_sentiment = pool.submit(fetch_sentiment, force)
        f_chips = pool.submit(fetch_tw_chips, force)
        f_charts = pool.submit(
            fetch_batch_charts,
            INDEX_SYMBOLS + MACRO_SYMBOLS + SECTOR_SYMBOLS + wl_syms[:12],
            "1y",
            "1d",
            force,
            12,
        )
        sentiment = f_sentiment.result()
        tw_chips = f_chips.result()
        all_charts = f_charts.result()

    stock_map = tw_chips.get("stock_map") or {}

    indices_analyzed: Dict[str, Dict[str, Any]] = {}
    indices_list: List[Dict[str, Any]] = []
    for sym in INDEX_SYMBOLS:
        ch = all_charts.get(sym)
        if ch:
            an = analyze_symbol(ch, include_series=False)
            indices_analyzed[sym] = an
            indices_list.append(an)

    vix_info = analyze_vix_regime(all_charts.get("^VIX"))

    macro_list: List[Dict[str, Any]] = []
    for sym in MACRO_SYMBOLS:
        ch = all_charts.get(sym)
        if ch:
            closes = [c["close"] for c in ch.get("candles", [])]
            macro_list.append({
                "symbol": ch["symbol"],
                "name": ch["name"],
                "price": ch["price"],
                "change": ch["change"],
                "change_pct": ch["change_pct"],
                "sparkline": [round(x, 3) for x in closes[-20:]],
            })

    sector_charts = {s: all_charts[s] for s in SECTOR_SYMBOLS if s in all_charts}
    fund_flows = analyze_fund_flows(sector_charts)

    verdict = build_market_verdict(indices_analyzed, vix_info, sentiment, tw_chips, fund_flows)

    # Aggregate reversal radar alerts across indices + watchlist (deduplicated)
    radar_alerts: List[Dict[str, Any]] = []
    scan_syms = list(dict.fromkeys(INDEX_SYMBOLS + wl_syms[:12]))
    for sym in scan_syms:
        ch = all_charts.get(sym)
        if not ch:
            continue
        ch = _apply_twse_name(ch, stock_map)
        an = indices_analyzed.get(sym) or analyze_symbol(ch, tw_chip_info=stock_map.get(sym), include_series=False)
        for sig in an.get("reversals", []):
            radar_alerts.append({
                "symbol": an["symbol"],
                "name": an["name"],
                "market": an["market"],
                "price": an["price"],
                "change_pct": an["change_pct"],
                "ai_score": an["ai"]["score"],
                "type": sig["type"],
                "strength": sig["strength"],
                "signal_name": sig["name"],
                "detail": sig["detail"],
            })

    # Prioritize strong signals first
    radar_alerts.sort(key=lambda x: (0 if x["strength"] == "strong" else 1, -abs(x["change_pct"])))

    # Strip large stock_map from overview payload to keep JSON lightweight
    chips_public = {
        "date": tw_chips.get("date", ""),
        "institutional": tw_chips.get("institutional"),
        "margin": tw_chips.get("margin"),
        "rankings": tw_chips.get("rankings"),
    }

    return {
        "market_status": get_market_status(),
        "verdict": verdict,
        "indices": indices_list,
        "vix": vix_info,
        "macro": macro_list,
        "sentiment": sentiment,
        "chips": chips_public,
        "fund_flows": fund_flows,
        "reversals_radar": radar_alerts[:18],
    }


def _build_watchlist(force: bool = False) -> Dict[str, Any]:
    wl = load_watchlist()
    syms = [w["symbol"] for w in wl]
    if not syms:
        return {"items": [], "count": 0, "market_status": get_market_status()}
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_charts = pool.submit(fetch_batch_charts, syms, "1y", "1d", force, 10)
        f_chips = pool.submit(fetch_tw_chips, False)
        charts = f_charts.result()
        chips = f_chips.result()

    stock_map = chips.get("stock_map") or {}
    items = []
    for meta in wl:
        sym = meta["symbol"]
        ch = charts.get(sym)
        if not ch:
            items.append({
                "symbol": sym,
                "name": meta["name"],
                "market": meta["market"],
                "sector": meta["sector"],
                "error": True,
            })
            continue
        ch = _apply_twse_name(ch, stock_map)
        # Respect user/saved custom name if provided
        if meta.get("name"):
            ch = dict(ch)
            ch["name"] = meta["name"]
        an = analyze_symbol(ch, tw_chip_info=stock_map.get(sym), include_series=False)
        items.append(an)

    return {"items": items, "count": len(items), "market_status": get_market_status()}


def _build_stock_detail(symbol: str, range_str: str = "6mo", interval: str = "1d", force: bool = False) -> Dict[str, Any]:
    sym = normalize_symbol(symbol)
    if not sym:
        return {"error": "無效的股票代號"}

    if range_str not in ALLOWED_CHART_RANGES:
        range_str = "6mo"
    if interval not in ALLOWED_CHART_INTERVALS:
        interval = "1d"

    # Ensure enough history for MA60 & MACD even if user picks 1mo or 3mo display window
    fetch_range = "1y" if range_str in ("1mo", "3mo", "6mo") and interval == "1d" else (
        "5y" if interval == "1wk" else range_str
    )

    is_tw = infer_market(sym) == "TW"
    with ThreadPoolExecutor(max_workers=3) as pool:
        f_chart = pool.submit(fetch_yahoo_chart, sym, fetch_range, interval, force)
        f_chips = pool.submit(fetch_tw_chips, False) if is_tw else None
        f_live = pool.submit(fetch_live_quotes_batch, [sym], sym, force)
        ch = f_chart.result()
        chips = f_chips.result() if f_chips is not None else {}
        live_map = f_live.result()

    # Fallback .TW -> .TWO for 4-6 digit OTC stocks entered without suffix (e.g. 3293 -> 3293.TWO)
    if not ch and sym.endswith(".TW"):
        alt = sym[:-3] + ".TWO"
        ch = fetch_yahoo_chart(alt, fetch_range, interval, force)
        if ch:
            sym = alt
            live_map = fetch_live_quotes_batch([sym], sym, force)

    if not ch:
        return {"error": f"無法取得 {sym} 的報價資料，請確認代號是否正確（台股請輸入如 2330 或 2330.TW，美股如 NVDA）"}

    stock_map = chips.get("stock_map") or {}
    ch = _apply_twse_name(ch, stock_map)

    live_q = live_map.get(sym)
    if live_q and live_q.get("price", 0) > 0:
        ch = dict(ch)
        ch["price"] = live_q["price"]
        if live_q.get("prev_close", 0) > 0:
            ch["prev_close"] = live_q["prev_close"]
            ch["change"] = live_q["change"]
            ch["change_pct"] = live_q["change_pct"]

    an = analyze_symbol(ch, tw_chip_info=stock_map.get(sym), include_series=True)
    if live_q:
        an["live"] = {
            "source": live_q.get("source"),
            "session": live_q.get("session"),
            "quote_time": live_q.get("quote_time"),
            "extended": live_q.get("extended", False),
            "orderbook": live_q.get("orderbook"),
        }

    # Trim displayed series according to requested visual range while keeping accurate indicators!
    series = an.get("series") or []
    limit_map = {"1mo": 25, "3mo": 68, "6mo": 135, "1y": 260, "2y": 520}
    if interval == "1d" and range_str in limit_map and len(series) > limit_map[range_str]:
        cutoff_series = series[-limit_map[range_str] :]
        first_time = cutoff_series[0]["time"]
        an["series"] = cutoff_series
        an["markers"] = [m for m in an.get("markers", []) if m["time"] >= first_time]

    # Fetch stock-specific news
    news_q = f"{an['name']} OR {sym.replace('.TW', '').replace('.TWO', '')} 股價"
    an["news"] = fetch_news(topic="stock", query=news_q, limit=8, force=force)
    an["range"] = range_str
    an["interval"] = interval
    an["in_watchlist"] = any(w["symbol"] == sym for w in load_watchlist())
    return an


def _build_screener(market: str = "all", preset: str = "all", force: bool = False) -> Dict[str, Any]:
    wl_syms = [w["symbol"] for w in load_watchlist()]
    universe = list(dict.fromkeys(wl_syms + SCREENER_BASE_UNIVERSE))

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_charts = pool.submit(fetch_batch_charts, universe, "1y", "1d", force, 12)
        f_chips = pool.submit(fetch_tw_chips, False)
        charts = f_charts.result()
        chips = f_chips.result()

    stock_map = chips.get("stock_map") or {}
    analyzed: List[Dict[str, Any]] = []
    for sym in universe:
        ch = charts.get(sym)
        if not ch:
            continue
        ch = _apply_twse_name(ch, stock_map)
        an = analyze_symbol(ch, tw_chip_info=stock_map.get(sym), include_series=False)
        if market in ("TW", "US") and an["market"] != market:
            continue
        analyzed.append(an)

    if preset == "reversal":
        filtered = [
            x for x in analyzed
            if (
                (x["indicators"].get("bb_pct_b") or 50) <= 48
                or (x["indicators"].get("rsi14") or 50) <= 48
                or (x["indicators"].get("kd_k") or 50) <= 40
                or x["ai"]["score"] < 58
            )
            and (
                any(s["type"] == "bullish" for s in x.get("reversals", []))
                or (x["indicators"].get("rsi14") is not None and x["indicators"]["rsi14"] <= 38)
                or (x["indicators"].get("bb_pct_b") is not None and x["indicators"]["bb_pct_b"] <= 22)
                or (x["indicators"].get("kd_k") is not None and x["indicators"]["kd_k"] <= 28)
            )
        ]
        filtered.sort(key=lambda x: (len([s for s in x["reversals"] if s["type"] == "bullish"]), x["ai"]["score"]), reverse=True)
    elif preset == "squeeze":
        filtered = [
            x for x in analyzed
            if x["indicators"].get("bb_bandwidth") is not None and x["indicators"]["bb_bandwidth"] < 14.5
        ]
        filtered.sort(key=lambda x: x["indicators"].get("bb_bandwidth") or 99)
    elif preset == "chips":
        filtered = [
            x for x in analyzed
            if (x.get("chips") and x["chips"].get("total_lots", 0) > 100)
            or (x["market"] == "US" and x["indicators"].get("obv_trend") == "up" and (x["indicators"].get("vol_ratio") or 0) >= 1.1)
        ]
        filtered.sort(key=lambda x: x["ai"]["factors"]["volume_chips"], reverse=True)
    elif preset == "bear_alert":
        filtered = [
            x for x in analyzed
            if x["ai"]["score"] < 48
            or (x["ai"]["score"] < 58 and any(s["type"] == "bearish" and "布林上軌" not in s["name"] for s in x.get("reversals", [])))
        ]
        filtered.sort(key=lambda x: x["ai"]["score"])
    else:
        filtered = sorted(analyzed, key=lambda x: x["ai"]["score"], reverse=True)

    return {
        "market": market,
        "preset": preset,
        "total_scanned": len(analyzed),
        "items": filtered[:25],
    }


class PulseAlphaHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Quiet concise request logs
        sys.stdout.write(f"[HTTP] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _send_json(self, payload: Any, status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def _send_file(self, file_path: Path) -> None:
        if not file_path.exists() or not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        ctype, _ = mimetypes.guess_type(str(file_path))
        if file_path.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif file_path.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif file_path.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> Optional[Dict[str, Any]]:
        raw_len = self.headers.get("Content-Length", "0") or "0"
        try:
            length = int(raw_len)
        except ValueError:
            self.close_connection = True
            self._send_json({"error": "無效的 Content-Length 標頭"}, status=400)
            return None
        if length < 0:
            self.close_connection = True
            self._send_json({"error": "無效的請求長度"}, status=400)
            return None
        if length > MAX_JSON_BODY_BYTES:
            self.close_connection = True
            self._send_json({"error": "請求內容過大（上限 64KB）"}, status=413)
            return None
        if length == 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            return {}
        return parsed if isinstance(parsed, dict) else {}

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        def qget(key: str, default: str = "") -> str:
            vals = qs.get(key)
            return vals[0] if (vals and vals[0] != "") else default

        force = qget("force", "0") in ("1", "true", "yes")

        try:
            if path in ("/", "/index.html"):
                self._send_file(STATIC_DIR / "index.html")
                return
            if path in ("/styles.css", "/app.js", "/manifest.json", "/icon.svg", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"):
                self._send_file(STATIC_DIR / path.lstrip("/"))
                return
            if path.startswith("/static/"):
                rel = path[len("/static/"):].lstrip("/")
                target = (STATIC_DIR / rel).resolve()
                if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
                    self.send_error(HTTPStatus.FORBIDDEN)
                    return
                self._send_file(target)
                return

            if path == "/api/health":
                self._send_json({"ok": True, "market_status": get_market_status()})
                return
            if path == "/api/live_quotes":
                raw_syms = qget("symbols", "")
                active_sym = qget("active", "")
                syms = [s.strip() for s in raw_syms.split(",") if s.strip()]
                if not syms:
                    syms = INDEX_SYMBOLS + ["^VIX"]
                quotes = fetch_live_quotes_batch(syms, active_symbol=active_sym, force=force)
                self._send_json({
                    "quotes": quotes,
                    "market_status": get_market_status(),
                })
                return
            if path == "/api/overview":
                self._send_json(_build_overview(force=force))
                return
            if path == "/api/watchlist":
                self._send_json(_build_watchlist(force=force))
                return
            if path == "/api/stock":
                if "symbol" in qs:
                    sym = (qs["symbol"][0] or "").strip()
                    if not sym:
                        self._send_json({"error": "請提供有效的股票代號"}, status=400)
                        return
                else:
                    sym = "2330.TW"
                rng = qget("range", "6mo")
                itv = qget("interval", "1d")
                if rng not in ALLOWED_CHART_RANGES:
                    rng = "6mo"
                if itv not in ALLOWED_CHART_INTERVALS:
                    itv = "1d"
                res = _build_stock_detail(sym, range_str=rng, interval=itv, force=force)
                self._send_json(res, status=404 if "error" in res else 200)
                return
            if path == "/api/screener":
                mkt = qget("market", "all").upper()
                if mkt == "ALL":
                    mkt = "all"
                preset = qget("preset", "all")
                self._send_json(_build_screener(market=mkt, preset=preset, force=force))
                return
            if path == "/api/news":
                raw_topic = qget("topic", "all").strip().lower()
                topic = raw_topic if raw_topic in ALLOWED_NEWS_TOPICS else "all"
                query = qget("q", "").strip() or None
                self._send_json(fetch_news(topic=topic, query=query, limit=20, force=force))
                return
            if path == "/api/search":
                q = qget("q", "")
                self._send_json({"results": search_symbols(q)})
                return

            self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")
        except Exception:
            traceback.print_exc()
            self._send_json({"error": "伺服器暫時發生錯誤，請稍後再試"}, status=500)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_json_body()
        if body is None:
            return

        try:
            if path == "/api/watchlist/add":
                raw_sym = str(body.get("symbol", "")).strip()
                sym = normalize_symbol(raw_sym)
                if not sym:
                    self._send_json({"error": "請輸入有效的股票代號"}, status=400)
                    return
                # Verify symbol exists on Yahoo Finance (if .TW fails on 4-digit, auto-try .TWO!)
                ch = fetch_yahoo_chart(sym, range_str="1mo", interval="1d")
                if not ch and sym.endswith(".TW"):
                    alt = sym[:-3] + ".TWO"
                    ch = fetch_yahoo_chart(alt, range_str="1mo", interval="1d")
                    if ch:
                        sym = alt
                if not ch:
                    self._send_json({"error": f"找不到標的「{raw_sym}」，請確認台股代號（如 2330）或美股代號（如 NVDA）"}, status=404)
                    return
                if not body.get("name") and sym not in KNOWN_SYMBOLS and sym.endswith(".TW"):
                    chips = fetch_tw_chips(False)
                    ch = _apply_twse_name(ch, chips.get("stock_map") or {})
                name = body.get("name") or ch.get("name")
                sector = body.get("sector") or ch.get("sector")
                add_to_watchlist(sym, name=name, sector=sector)
                self._send_json({"ok": True, "symbol": sym, "watchlist": _build_watchlist(force=False)})
                return

            if path == "/api/watchlist/remove":
                sym = normalize_symbol(str(body.get("symbol", "")))
                remove_from_watchlist(sym)
                self._send_json({"ok": True, "symbol": sym, "watchlist": _build_watchlist(force=False)})
                return

            if path == "/api/watchlist/reset":
                reset_watchlist()
                self._send_json({"ok": True, "watchlist": _build_watchlist(force=False)})
                return

            self.send_error(HTTPStatus.NOT_FOUND, "Endpoint not found")
        except Exception:
            traceback.print_exc()
            self._send_json({"error": "伺服器暫時發生錯誤，請稍後再試"}, status=500)


def run_server(host: str = "127.0.0.1", port: int = 8765) -> None:
    server = ThreadingHTTPServer((host, port), PulseAlphaHandler)
    print(f"============================================================")
    print(f"  StockAlpha 台美股多空分析與策略智囊 已啟動！")
    print(f"  請開啟瀏覽器前往： http://{host}:{port}")
    print(f"  按 Ctrl+C 可停止伺服器")
    print(f"============================================================")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在關閉伺服器...")
        server.shutdown()


if __name__ == "__main__":
    p = int(os.environ.get("PORT", "8765"))
    run_server(port=p)
