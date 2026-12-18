"""Watchlist persistence and symbol metadata management for TW & US stocks."""
from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Dict, List, Optional

DATA_DIR = Path(__file__).resolve().parent / "data"
WATCHLIST_FILE = DATA_DIR / "watchlist.json"
_LOCK = threading.Lock()

# Curated symbol name dictionary for clean Traditional Chinese display
KNOWN_SYMBOLS: Dict[str, Dict[str, str]] = {
    # Indices & Macro
    "^TWII": {"name": "台灣加權指數", "market": "TW", "sector": "大盤指數"},
    "^TWOII": {"name": "台灣櫃買指數", "market": "TW", "sector": "大盤指數"},
    "^GSPC": {"name": "S&P 500", "market": "US", "sector": "大盤指數"},
    "^IXIC": {"name": "那斯達克綜合", "market": "US", "sector": "大盤指數"},
    "^DJI": {"name": "道瓊工業指數", "market": "US", "sector": "大盤指數"},
    "^SOX": {"name": "費城半導體", "market": "US", "sector": "半導體指數"},
    "^RUT": {"name": "羅素 2000", "market": "US", "sector": "中小型指數"},
    "^VIX": {"name": "VIX 恐慌指數", "market": "MACRO", "sector": "波動率"},
    "^TNX": {"name": "美債10年殖利率", "market": "MACRO", "sector": "債市利率"},
    "DX-Y.NYB": {"name": "美元指數 DXY", "market": "MACRO", "sector": "匯率"},
    "TWD=X": {"name": "美元/台幣 USD/TWD", "market": "MACRO", "sector": "匯率"},
    "GC=F": {"name": "黃金期貨", "market": "MACRO", "sector": "避險商品"},
    "CL=F": {"name": "WTI 原油", "market": "MACRO", "sector": "能源商品"},
    "BTC-USD": {"name": "比特幣 BTC", "market": "MACRO", "sector": "風險資產"},
    # Taiwan Popular Stocks & ETFs
    "2330.TW": {"name": "台積電", "market": "TW", "sector": "半導體"},
    "2317.TW": {"name": "鴻海", "market": "TW", "sector": "AI伺服器/代工"},
    "2454.TW": {"name": "聯發科", "market": "TW", "sector": "IC設計"},
    "2382.TW": {"name": "廣達", "market": "TW", "sector": "AI伺服器"},
    "2308.TW": {"name": "台達電", "market": "TW", "sector": "電源/AI散熱"},
    "3231.TW": {"name": "緯創", "market": "TW", "sector": "AI伺服器"},
    "2603.TW": {"name": "長榮", "market": "TW", "sector": "航運"},
    "2881.TW": {"name": "富邦金", "market": "TW", "sector": "金融"},
    "2882.TW": {"name": "國泰金", "market": "TW", "sector": "金融"},
    "2303.TW": {"name": "聯電", "market": "TW", "sector": "晶圓代工"},
    "3711.TW": {"name": "日月光投控", "market": "TW", "sector": "封測"},
    "2357.TW": {"name": "華碩", "market": "TW", "sector": "電腦品牌"},
    "2376.TW": {"name": "技嘉", "market": "TW", "sector": "AI伺服器"},
    "6669.TW": {"name": "緯穎", "market": "TW", "sector": "AI伺服器"},
    "3008.TW": {"name": "大立光", "market": "TW", "sector": "光學鏡頭"},
    "2412.TW": {"name": "中華電", "market": "TW", "sector": "電信"},
    "1519.TW": {"name": "華城", "market": "TW", "sector": "重電能源"},
    "2609.TW": {"name": "陽明", "market": "TW", "sector": "航運"},
    "2618.TW": {"name": "長榮航", "market": "TW", "sector": "航空"},
    "0050.TW": {"name": "元大台灣50", "market": "TW", "sector": "市值ETF"},
    "0056.TW": {"name": "元大高股息", "market": "TW", "sector": "高息ETF"},
    "00878.TW": {"name": "國泰永續高股息", "market": "TW", "sector": "高息ETF"},
    "00919.TW": {"name": "群益台灣精選高息", "market": "TW", "sector": "高息ETF"},
    "006208.TW": {"name": "富邦台50", "market": "TW", "sector": "市值ETF"},
    "8069.TWO": {"name": "元太", "market": "TW", "sector": "電子紙"},
    "6488.TWO": {"name": "環球晶", "market": "TW", "sector": "矽晶圓"},
    # US Popular Stocks & ETFs
    "NVDA": {"name": "輝達 NVIDIA", "market": "US", "sector": "AI晶片"},
    "AAPL": {"name": "蘋果 Apple", "market": "US", "sector": "消費科技"},
    "MSFT": {"name": "微軟 Microsoft", "market": "US", "sector": "雲端/AI"},
    "TSM": {"name": "台積電 ADR", "market": "US", "sector": "半導體"},
    "TSLA": {"name": "特斯拉 Tesla", "market": "US", "sector": "電動車/AI"},
    "AVGO": {"name": "博通 Broadcom", "market": "US", "sector": "AI網通晶片"},
    "AMD": {"name": "超微 AMD", "market": "US", "sector": "半導體"},
    "META": {"name": "Meta", "market": "US", "sector": "社群/AI"},
    "GOOGL": {"name": "Alphabet (Google)", "market": "US", "sector": "雲端/搜尋AI"},
    "AMZN": {"name": "亞馬遜 Amazon", "market": "US", "sector": "電商/雲端"},
    "PLTR": {"name": "Palantir", "market": "US", "sector": "AI軟體"},
    "NFLX": {"name": "Netflix", "market": "US", "sector": "串流媒體"},
    "ASML": {"name": "艾司摩爾 ASML", "market": "US", "sector": "半導體設備"},
    "MU": {"name": "美光 Micron", "market": "US", "sector": "記憶體"},
    "ARM": {"name": "Arm Holdings", "market": "US", "sector": "晶片架構"},
    "JPM": {"name": "摩根大通 JPM", "market": "US", "sector": "金融"},
    "LLY": {"name": "禮來 Eli Lilly", "market": "US", "sector": "生技製藥"},
    "SPY": {"name": "SPDR S&P 500 ETF", "market": "US", "sector": "大盤ETF"},
    "QQQ": {"name": "Invesco 那斯達克100", "market": "US", "sector": "科技ETF"},
    "SOXX": {"name": "iShares 半導體ETF", "market": "US", "sector": "半導體ETF"},
    # Sector ETFs for Fund Flow
    "XLK": {"name": "科技 Technology", "market": "US", "sector": "攻擊板塊"},
    "SMH": {"name": "半導體 VanEck", "market": "US", "sector": "攻擊板塊"},
    "XLC": {"name": "通訊服務 Comm.", "market": "US", "sector": "攻擊板塊"},
    "XLY": {"name": "非必需消費 Disc.", "market": "US", "sector": "攻擊板塊"},
    "XLF": {"name": "金融 Financials", "market": "US", "sector": "景氣板塊"},
    "XLI": {"name": "工業 Industrials", "market": "US", "sector": "景氣板塊"},
    "XLE": {"name": "能源 Energy", "market": "US", "sector": "原物料/能源"},
    "XLV": {"name": "醫療保健 Health", "market": "US", "sector": "防禦板塊"},
    "XLP": {"name": "必需消費 Staples", "market": "US", "sector": "防禦板塊"},
    "XLU": {"name": "公用事業 Utilities", "market": "US", "sector": "防禦板塊"},
    "XLRE": {"name": "房地產 Real Estate", "market": "US", "sector": "利率敏感"},
    "TLT": {"name": "20年+美債 ETF", "market": "US", "sector": "避險債市"},
    "GLD": {"name": "黃金 ETF", "market": "US", "sector": "避險資產"},
    "HYG": {"name": "高收益債 ETF", "market": "US", "sector": "信用風險"},
}

DEFAULT_WATCHLIST: List[Dict[str, str]] = [
    {"symbol": "2330.TW", "name": "台積電", "market": "TW", "sector": "半導體"},
    {"symbol": "2317.TW", "name": "鴻海", "market": "TW", "sector": "AI伺服器/代工"},
    {"symbol": "2454.TW", "name": "聯發科", "market": "TW", "sector": "IC設計"},
    {"symbol": "2382.TW", "name": "廣達", "market": "TW", "sector": "AI伺服器"},
    {"symbol": "2308.TW", "name": "台達電", "market": "TW", "sector": "電源/AI散熱"},
    {"symbol": "2603.TW", "name": "長榮", "market": "TW", "sector": "航運"},
    {"symbol": "0050.TW", "name": "元大台灣50", "market": "TW", "sector": "市值ETF"},
    {"symbol": "2881.TW", "name": "富邦金", "market": "TW", "sector": "金融"},
    {"symbol": "NVDA", "name": "輝達 NVIDIA", "market": "US", "sector": "AI晶片"},
    {"symbol": "TSM", "name": "台積電 ADR", "market": "US", "sector": "半導體"},
    {"symbol": "AAPL", "name": "蘋果 Apple", "market": "US", "sector": "消費科技"},
    {"symbol": "MSFT", "name": "微軟 Microsoft", "market": "US", "sector": "雲端/AI"},
    {"symbol": "TSLA", "name": "特斯拉 Tesla", "market": "US", "sector": "電動車/AI"},
    {"symbol": "AVGO", "name": "博通 Broadcom", "market": "US", "sector": "AI網通晶片"},
    {"symbol": "AMD", "name": "超微 AMD", "market": "US", "sector": "半導體"},
    {"symbol": "META", "name": "Meta", "market": "US", "sector": "社群/AI"},
]

# Extra liquid leaders included in AI Screener pool (merged with user watchlist)
SCREENER_BASE_UNIVERSE: List[str] = [
    "2330.TW", "2317.TW", "2454.TW", "2382.TW", "2308.TW", "3231.TW",
    "2603.TW", "2881.TW", "2882.TW", "3711.TW", "2357.TW", "6669.TW",
    "1519.TW", "0050.TW", "0056.TW",
    "NVDA", "TSM", "AAPL", "MSFT", "TSLA", "AVGO", "AMD", "META",
    "GOOGL", "AMZN", "PLTR", "ASML", "MU", "JPM", "LLY",
]


def normalize_symbol(raw: str) -> str:
    """Normalize user-entered symbol (e.g. '2330' -> '2330.TW', 'nvda' -> 'NVDA')."""
    s = (raw or "").strip().upper()
    if not s:
        return ""
    if s.startswith("^") or "." in s or "=" in s or "-" in s:
        return s
    # Pure digits or Taiwan ETF/stock code (e.g. 2330, 0050, 00878, 00631L)
    if s.isdigit() and 4 <= len(s) <= 6:
        candidate_two = f"{s}.TWO"
        if candidate_two in KNOWN_SYMBOLS:
            return candidate_two
        return f"{s}.TW"
    if len(s) >= 5 and s[:4].isdigit():
        return f"{s}.TW"
    return s


def infer_market(symbol: str) -> str:
    if symbol in KNOWN_SYMBOLS:
        return KNOWN_SYMBOLS[symbol]["market"]
    if symbol.endswith(".TW") or symbol.endswith(".TWO") or symbol in ("^TWII", "^TWOII"):
        return "TW"
    if symbol.startswith("^") or symbol.endswith("=F") or symbol.endswith("=X") or symbol.endswith("-USD"):
        return "MACRO"
    return "US"


def get_symbol_meta(symbol: str, fallback_name: Optional[str] = None) -> Dict[str, str]:
    sym = normalize_symbol(symbol)
    if sym in KNOWN_SYMBOLS:
        meta = dict(KNOWN_SYMBOLS[sym])
        meta["symbol"] = sym
        return meta
    return {
        "symbol": sym,
        "name": fallback_name or sym.replace(".TW", "").replace(".TWO", ""),
        "market": infer_market(sym),
        "sector": "自訂標的",
    }


def load_watchlist() -> List[Dict[str, str]]:
    with _LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        if not WATCHLIST_FILE.exists():
            WATCHLIST_FILE.write_text(
                json.dumps(DEFAULT_WATCHLIST, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            return [dict(x) for x in DEFAULT_WATCHLIST]
        try:
            items = json.loads(WATCHLIST_FILE.read_text(encoding="utf-8"))
            if isinstance(items, list) and items:
                return items
        except Exception:
            pass
        return [dict(x) for x in DEFAULT_WATCHLIST]


def save_watchlist(items: List[Dict[str, str]]) -> List[Dict[str, str]]:
    with _LOCK:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        WATCHLIST_FILE.write_text(
            json.dumps(items, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return items


def add_to_watchlist(symbol: str, name: Optional[str] = None, sector: Optional[str] = None) -> List[Dict[str, str]]:
    sym = normalize_symbol(symbol)
    items = load_watchlist()
    if any(x["symbol"] == sym for x in items):
        return items
    meta = get_symbol_meta(sym, fallback_name=name)
    if name:
        meta["name"] = name
    if sector:
        meta["sector"] = sector
    items.insert(0, meta)
    return save_watchlist(items)


def remove_from_watchlist(symbol: str) -> List[Dict[str, str]]:
    sym = normalize_symbol(symbol)
    items = [x for x in load_watchlist() if x["symbol"] != sym]
    return save_watchlist(items)


def reset_watchlist() -> List[Dict[str, str]]:
    return save_watchlist([dict(x) for x in DEFAULT_WATCHLIST])
