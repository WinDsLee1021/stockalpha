/**
 * StockAlpha — Global Edge Real-Time Market API (Cloudflare Workers)
 * Zero dependencies. Standard Fetch API + Cloudflare Edge Cache.
 * Endpoints: /api/health, /api/overview, /api/watchlist, /api/stock,
 *            /api/live_quotes, /api/screener, /api/news, /api/search,
 *            /api/watchlist/validate
 */

const ALLOWED_ORIGINS = new Set([
  "https://windslee1021.github.io",
  "http://127.0.0.1:8765",
  "http://localhost:8765",
]);

const ALLOWED_RANGES = new Set(["1mo", "3mo", "6mo", "1y", "2y", "5y"]);
const ALLOWED_INTERVALS = new Set(["1d", "1wk"]);
const ALLOWED_TOPICS = new Set(["all", "tw", "us", "stock"]);
const SYMBOL_RE = /^[A-Z0-9.^=-]{1,20}$/;

function buildCorsHeaders(request) {
  const origin = request?.headers?.get("Origin") || "";
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

const DEFAULT_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7",
};

const CNN_HEADERS = {
  ...DEFAULT_HEADERS,
  Referer: "https://edition.cnn.com/markets/fear-and-greed",
  Origin: "https://edition.cnn.com",
};

const INDEX_SYMBOLS = ["^TWII", "0050.TW", "^GSPC", "^IXIC", "^DJI", "^SOX", "^RUT"];
const MACRO_SYMBOLS = ["^VIX", "^TNX", "DX-Y.NYB", "TWD=X", "GC=F", "CL=F", "BTC-USD"];
const SECTOR_SYMBOLS = [
  "SMH", "XLK", "XLC", "XLY", "XLF", "XLI", "XLE",
  "XLV", "XLP", "XLU", "XLRE", "TLT", "GLD", "HYG",
];

const DEFAULT_WATCHLIST_SYMS = [
  "2330.TW", "2317.TW", "2454.TW", "2382.TW", "2308.TW", "2603.TW", "0050.TW", "2881.TW",
  "NVDA", "TSM", "AAPL", "MSFT", "TSLA", "AVGO", "AMD", "META",
];

const SCREENER_UNIVERSE = [
  "2330.TW", "2317.TW", "2454.TW", "2382.TW", "2308.TW", "3231.TW",
  "2603.TW", "2881.TW", "3711.TW", "6669.TW", "1519.TW", "0050.TW",
  "NVDA", "TSM", "AAPL", "MSFT", "TSLA", "AVGO", "AMD", "META",
  "GOOGL", "AMZN", "PLTR", "ASML",
];

const KNOWN_SYMBOLS = {
  "^TWII": { name: "台灣加權指數", market: "TW", sector: "大盤指數" },
  "^GSPC": { name: "S&P 500", market: "US", sector: "大盤指數" },
  "^IXIC": { name: "那斯達克綜合", market: "US", sector: "大盤指數" },
  "^DJI": { name: "道瓊工業指數", market: "US", sector: "大盤指數" },
  "^SOX": { name: "費城半導體", market: "US", sector: "半導體指數" },
  "^RUT": { name: "羅素 2000", market: "US", sector: "中小型指數" },
  "^VIX": { name: "VIX 恐慌指數", market: "MACRO", sector: "波動率" },
  "^TNX": { name: "美債10年殖利率", market: "MACRO", sector: "債市利率" },
  "DX-Y.NYB": { name: "美元指數 DXY", market: "MACRO", sector: "匯率" },
  "TWD=X": { name: "美元/台幣 USD/TWD", market: "MACRO", sector: "匯率" },
  "GC=F": { name: "黃金期貨", market: "MACRO", sector: "避險商品" },
  "CL=F": { name: "WTI 原油", market: "MACRO", sector: "能源商品" },
  "BTC-USD": { name: "比特幣 BTC", market: "MACRO", sector: "風險資產" },
  "2330.TW": { name: "台積電", market: "TW", sector: "半導體" },
  "2317.TW": { name: "鴻海", market: "TW", sector: "AI伺服器/代工" },
  "2454.TW": { name: "聯發科", market: "TW", sector: "IC設計" },
  "2382.TW": { name: "廣達", market: "TW", sector: "AI伺服器" },
  "2308.TW": { name: "台達電", market: "TW", sector: "電源/AI散熱" },
  "3231.TW": { name: "緯創", market: "TW", sector: "AI伺服器" },
  "2603.TW": { name: "長榮", market: "TW", sector: "航運" },
  "2881.TW": { name: "富邦金", market: "TW", sector: "金融" },
  "2882.TW": { name: "國泰金", market: "TW", sector: "金融" },
  "2303.TW": { name: "聯電", market: "TW", sector: "晶圓代工" },
  "3711.TW": { name: "日月光投控", market: "TW", sector: "封測" },
  "2357.TW": { name: "華碩", market: "TW", sector: "電腦品牌" },
  "2376.TW": { name: "技嘉", market: "TW", sector: "AI伺服器" },
  "6669.TW": { name: "緯穎", market: "TW", sector: "AI伺服器" },
  "3008.TW": { name: "大立光", market: "TW", sector: "光學鏡頭" },
  "2412.TW": { name: "中華電", market: "TW", sector: "電信" },
  "1519.TW": { name: "華城", market: "TW", sector: "重電能源" },
  "2609.TW": { name: "陽明", market: "TW", sector: "航運" },
  "2618.TW": { name: "長榮航", market: "TW", sector: "航空" },
  "0050.TW": { name: "元大台灣50", market: "TW", sector: "市值ETF" },
  "0056.TW": { name: "元大高股息", market: "TW", sector: "高息ETF" },
  "00878.TW": { name: "國泰永續高股息", market: "TW", sector: "高息ETF" },
  "00919.TW": { name: "群益台灣精選高息", market: "TW", sector: "高息ETF" },
  "006208.TW": { name: "富邦台50", market: "TW", sector: "市值ETF" },
  "8069.TWO": { name: "元太", market: "TW", sector: "電子紙" },
  "6488.TWO": { name: "環球晶", market: "TW", sector: "矽晶圓" },
  NVDA: { name: "輝達 NVIDIA", market: "US", sector: "AI晶片" },
  AAPL: { name: "蘋果 Apple", market: "US", sector: "消費科技" },
  MSFT: { name: "微軟 Microsoft", market: "US", sector: "雲端/AI" },
  TSM: { name: "台積電 ADR", market: "US", sector: "半導體" },
  TSLA: { name: "特斯拉 Tesla", market: "US", sector: "電動車/AI" },
  AVGO: { name: "博通 Broadcom", market: "US", sector: "AI網通晶片" },
  AMD: { name: "超微 AMD", market: "US", sector: "半導體" },
  META: { name: "Meta", market: "US", sector: "社群/AI" },
  GOOGL: { name: "Alphabet (Google)", market: "US", sector: "雲端/搜尋AI" },
  AMZN: { name: "亞馬遜 Amazon", market: "US", sector: "電商/雲端" },
  PLTR: { name: "Palantir", market: "US", sector: "AI軟體" },
  NFLX: { name: "Netflix", market: "US", sector: "串流媒體" },
  ASML: { name: "艾司摩爾 ASML", market: "US", sector: "半導體設備" },
  MU: { name: "美光 Micron", market: "US", sector: "記憶體" },
  ARM: { name: "Arm Holdings", market: "US", sector: "晶片架構" },
  JPM: { name: "摩根大通 JPM", market: "US", sector: "金融" },
  LLY: { name: "禮來 Eli Lilly", market: "US", sector: "生技製藥" },
  SPY: { name: "SPDR S&P 500 ETF", market: "US", sector: "大盤ETF" },
  QQQ: { name: "Invesco 那斯達克100", market: "US", sector: "科技ETF" },
  SOXX: { name: "iShares 半導體ETF", market: "US", sector: "半導體ETF" },
  XLK: { name: "科技 Technology", market: "US", sector: "攻擊板塊" },
  SMH: { name: "半導體 VanEck", market: "US", sector: "攻擊板塊" },
  XLC: { name: "通訊服務 Comm.", market: "US", sector: "攻擊板塊" },
  XLY: { name: "非必需消費 Disc.", market: "US", sector: "攻擊板塊" },
  XLF: { name: "金融 Financials", market: "US", sector: "景氣板塊" },
  XLI: { name: "工業 Industrials", market: "US", sector: "景氣板塊" },
  XLE: { name: "能源 Energy", market: "US", sector: "原物料/能源" },
  XLV: { name: "醫療保健 Health", market: "US", sector: "防禦板塊" },
  XLP: { name: "必需消費 Staples", market: "US", sector: "防禦板塊" },
  XLU: { name: "公用事業 Utilities", market: "US", sector: "防禦板塊" },
  XLRE: { name: "房地產 Real Estate", market: "US", sector: "利率敏感" },
  TLT: { name: "20年+美債 ETF", market: "US", sector: "避險債市" },
  GLD: { name: "黃金 ETF", market: "US", sector: "避險資產" },
  HYG: { name: "高收益債 ETF", market: "US", sector: "信用風險" },
};

const CNN_INDICATOR_LABELS = {
  market_momentum_sp500: ["市場動能 (S&P 500 vs 125日均線)", "趨勢動能"],
  stock_price_strength: ["股價強度 (52週新高 vs 新低家數)", "多頭廣度"],
  stock_price_breadth: ["市場廣度 (上漲 vs 下跌成交量)", "資金擴散"],
  put_call_options: ["選擇權 Put/Call 比率", "避險押注"],
  market_volatility_vix: ["市場波動率 (VIX vs 50日均線)", "恐慌指標"],
  junk_bond_demand: ["垃圾債需求 (高收益債利差)", "信用風險"],
  safe_haven_demand: ["避險需求 (股市 vs 公債報酬差)", "避險輪動"],
};

const RATING_ZH = {
  "extreme fear": "極度恐慌",
  fear: "恐慌",
  neutral: "中性",
  greed: "貪婪",
  "extreme greed": "極度貪婪",
};

const BULLISH_KW = [
  "大漲", "創高", "新高", "反彈", "強漲", "買超", "利多", "上看", "看好", "降息",
  "突破", "勁揚", "飆漲", "翻紅", "走高", "暢旺", "優於預期", "暴漲", "回溫", "收紅",
  "surge", "rally", "record high", "beats", "upgrade", "bullish", "soars", "jumps",
];
const BEARISH_KW = [
  "大跌", "重挫", "暴跌", "賣超", "利空", "破底", "下修", "看壞", "升息", "通膨",
  "跳水", "翻黑", "走低", "疲軟", "不如預期", "恐慌", "急殺", "收黑", "崩", "警訊",
  "plunge", "slump", "falls", "drops", "downgrade", "bearish", "crash", "fears", "tariff",
];

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function normalizeSymbol(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s) return "";
  if (s.startsWith("^") || s.includes(".") || s.includes("=") || s.includes("-")) return s;
  if (/^\d{4,6}$/.test(s)) {
    if (KNOWN_SYMBOLS[`${s}.TWO`]) return `${s}.TWO`;
    return `${s}.TW`;
  }
  if (s.length >= 5 && /^\d{4}/.test(s)) return `${s}.TW`;
  return s;
}

function inferMarket(sym) {
  if (KNOWN_SYMBOLS[sym]) return KNOWN_SYMBOLS[sym].market;
  if (sym.endsWith(".TW") || sym.endsWith(".TWO") || sym === "^TWII" || sym === "^TWOII") return "TW";
  if (sym.startsWith("^") || sym.endsWith("=F") || sym.endsWith("=X") || sym.endsWith("-USD")) return "MACRO";
  return "US";
}

function getSymbolMeta(sym, fallbackName = null) {
  const norm = normalizeSymbol(sym);
  if (KNOWN_SYMBOLS[norm]) return { symbol: norm, ...KNOWN_SYMBOLS[norm] };
  return {
    symbol: norm,
    name: fallbackName || norm.replace(/\.TWO?$/, ""),
    market: inferMarket(norm),
    sector: "自訂標的",
  };
}

function parseNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (!v) return 0;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function roundTo(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

function formatTwDate(tsMs) {
  const d = new Date(tsMs + 8 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatTwDateTime(tsMs) {
  const d = new Date(tsMs + 8 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
}

function formatTwTime(tsMs) {
  return formatTwDateTime(tsMs).slice(11);
}

function getMarketStatus() {
  const nowMs = Date.now();
  const tw = new Date(nowMs + 8 * 3600 * 1000);
  const utcMonth = new Date(nowMs).getUTCMonth() + 1;
  const utcDay = new Date(nowMs).getUTCDate();
  const isDst = (utcMonth > 3 && utcMonth < 11) || (utcMonth === 3 && utcDay >= 10) || (utcMonth === 11 && utcDay < 3);
  const us = new Date(nowMs + (isDst ? -4 : -5) * 3600 * 1000);

  const twWd = tw.getUTCDay();
  const twMin = tw.getUTCHours() * 60 + tw.getUTCMinutes();
  const twOpen = twWd >= 1 && twWd <= 5 && twMin >= 540 && twMin <= 815;

  const usWd = us.getUTCDay();
  const usMin = us.getUTCHours() * 60 + us.getUTCMinutes();
  const usOpen = usWd >= 1 && usWd <= 5 && usMin >= 570 && usMin <= 960;
  const usPre = usWd >= 1 && usWd <= 5 && usMin >= 240 && usMin < 570;
  const usAfter = usWd >= 1 && usWd <= 5 && usMin > 960 && usMin <= 1200;

  return {
    tw: { open: twOpen, label: twOpen ? "盤中交易" : "已收盤 / 休市", local_time: formatTwDateTime(nowMs).slice(0, 16) },
    us: {
      open: usOpen,
      extended: usPre || usAfter,
      label: usOpen ? "盤中交易" : usPre ? "盤前交易" : usAfter ? "盤後交易" : "休市中",
    },
    updated_at: formatTwDateTime(nowMs),
  };
}

async function fetchJson(url, headers = DEFAULT_HEADERS, cacheTtl = 30, timeoutMs = 6500) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers,
      signal: ctrl.signal,
      cf: cacheTtl > 0 ? { cacheTtl, cacheEverything: true } : { cacheTtl: 0 },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(tid);
  }
}

function jsonResp(payload, status = 200, maxAge = 0, corsHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": maxAge > 0 ? `public, max-age=${maxAge}` : "no-store",
      "X-Content-Type-Options": "nosniff",
      ...corsHeaders,
    },
  });
}

// ---------------------------------------------------------------------------
// Data Fetchers
// ---------------------------------------------------------------------------

async function fetchYahooChart(symbol, rangeStr = "6mo", interval = "1d", force = false, allowFallbackHost = true) {
  const sym = normalizeSymbol(symbol);
  if (!sym || !SYMBOL_RE.test(sym)) return null;
  const safeRange = ALLOWED_RANGES.has(rangeStr) || rangeStr === "5d" ? rangeStr : "6mo";
  const safeInterval = ALLOWED_INTERVALS.has(interval) ? interval : "1d";
  const enc = encodeURIComponent(sym);
  const ttl = force ? 0 : safeRange === "1mo" ? 30 : 45;
  const hosts = allowFallbackHost
    ? ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]
    : ["query1.finance.yahoo.com"];
  let data = null;
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${enc}?interval=${safeInterval}&range=${safeRange}&includePrePost=false`;
      data = await fetchJson(url, DEFAULT_HEADERS, ttl);
      break;
    } catch (_) {}
  }
  const res = data?.chart?.result?.[0];
  if (!res) return null;

  const meta = res.meta || {};
  const tsList = res.timestamp || [];
  const q = res.indicators?.quote?.[0] || {};
  const opens = q.open || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const closes = q.close || [];
  const vols = q.volume || [];

  const candles = [];
  const seen = new Set();
  for (let i = 0; i < tsList.length && i < closes.length; i++) {
    const c = closes[i];
    const o = opens[i] ?? c;
    const h = highs[i] ?? c;
    const l = lows[i] ?? c;
    const v = vols[i] ?? 0;
    if (c == null || o == null || h == null || l == null) continue;
    const dateStr = formatTwDate(tsList[i] * 1000);
    const bar = {
      time: dateStr,
      ts: tsList[i],
      open: roundTo(o, 4),
      high: roundTo(h, 4),
      low: roundTo(l, 4),
      close: roundTo(c, 4),
      volume: Math.round(v || 0),
    };
    if (seen.has(dateStr) && (interval === "1d" || interval === "1wk")) {
      candles[candles.length - 1] = bar;
      continue;
    }
    seen.add(dateStr);
    candles.push(bar);
  }
  if (!candles.length) return null;

  const price = Number(meta.regularMarketPrice || candles[candles.length - 1].close);
  let prevClose = candles.length >= 2 ? candles[candles.length - 2].close : Number(meta.chartPreviousClose || price);
  if (meta.regularMarketPrice && meta.previousClose) prevClose = Number(meta.previousClose);
  const change = price - prevClose;
  const changePct = prevClose ? (change / prevClose) * 100 : 0;

  const symMeta = getSymbolMeta(sym, meta.shortName || meta.longName);
  return {
    symbol: sym,
    name: symMeta.name,
    market: symMeta.market,
    sector: symMeta.sector,
    currency: meta.currency || (symMeta.market === "TW" ? "TWD" : "USD"),
    price: roundTo(price, 4),
    prev_close: roundTo(prevClose, 4),
    change: roundTo(change, 4),
    change_pct: roundTo(changePct, 2),
    day_high: roundTo(Number(meta.regularMarketDayHigh || candles[candles.length - 1].high), 4),
    day_low: roundTo(Number(meta.regularMarketDayLow || candles[candles.length - 1].low), 4),
    volume: Math.round(Number(meta.regularMarketVolume || candles[candles.length - 1].volume)),
    fifty_two_week_high: roundTo(Number(meta.fiftyTwoWeekHigh || Math.max(...candles.map((x) => x.high))), 4),
    fifty_two_week_low: roundTo(Number(meta.fiftyTwoWeekLow || Math.min(...candles.map((x) => x.low))), 4),
    candles,
  };
}

async function fetchBatchCharts(symbols, rangeStr = "1y", interval = "1d", force = false) {
  const uniq = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  const entries = await Promise.all(
    uniq.map(async (s) => [s, await fetchYahooChart(s, rangeStr, interval, force, false).catch(() => null)])
  );
  const out = {};
  for (const [s, d] of entries) if (d) out[s] = d;
  return out;
}

function symbolToMisCh(sym) {
  if (sym === "^TWII") return "tse_t00.tw";
  if (sym.endsWith(".TW")) return `tse_${sym.slice(0, -3)}.tw`;
  if (sym.endsWith(".TWO")) return `otc_${sym.slice(0, -4)}.tw`;
  return null;
}

function parseMisLevels(psStr, vsStr) {
  const ps = String(psStr || "").split("_").filter((x) => x && x !== "-");
  const vs = String(vsStr || "").split("_").filter((x) => x && x !== "-");
  const out = [];
  for (let i = 0; i < Math.min(5, ps.length); i++) {
    const p = parseNum(ps[i]);
    const v = Math.round(parseNum(vs[i] || 0));
    if (p > 0) out.push({ price: roundTo(p, 2), vol: v });
  }
  return out;
}

async function fetchTwMisQuotes(symbols, force = false) {
  const chToSym = {};
  for (const raw of symbols) {
    const sym = normalizeSymbol(raw);
    const ch = symbolToMisCh(sym);
    if (ch) chToSym[ch] = sym;
  }
  const chList = Object.keys(chToSym);
  if (!chList.length) return {};

  const results = {};
  try {
    const exCh = chList.slice(0, 25).join("|");
    const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(exCh)}&json=1&delay=0`;
    const data = await fetchJson(
      url,
      { ...DEFAULT_HEADERS, Referer: "https://mis.twse.com.tw/stock/index.jsp" },
      force ? 0 : 4
    );
    for (const m of data.msgArray || []) {
      const code = String(m.c || "").trim();
      const ex = String(m.ex || "tse").trim().toLowerCase();
      const sym = chToSym[`${ex}_${code}.tw`] || chToSym[`tse_${code}.tw`] || chToSym[`otc_${code}.tw`];
      if (!sym) continue;
      const prevClose = parseNum(m.y);
      const bids = parseMisLevels(m.b, m.g);
      const asks = parseMisLevels(m.a, m.f);
      let price = parseNum(m.z);
      if (price <= 0) price = bids[0]?.price || asks[0]?.price || prevClose;
      if (price <= 0) continue;
      const change = prevClose > 0 ? price - prevClose : 0;
      const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;
      const twIsOpen = getMarketStatus().tw.open;
      results[sym] = {
        symbol: sym,
        tw_name: String(m.n || "").trim(),
        price: roundTo(price, 2),
        prev_close: roundTo(prevClose, 2),
        change: roundTo(change, 2),
        change_pct: roundTo(changePct, 2),
        quote_time: String(m.t || ""),
        source: twIsOpen ? "TWSE官方即時" : "TWSE官方收盤",
        session: twIsOpen ? "TWSE即時" : "TWSE收盤",
        orderbook: bids.length || asks.length ? { bids, asks } : null,
      };
    }
  } catch (_) {}
  return results;
}

async function fetchUsLiveQuote(symbol, force = false, allow5dFallback = true) {
  const sym = normalizeSymbol(symbol);
  if (!sym || !SYMBOL_RE.test(sym)) return null;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1m&range=1d&includePrePost=true`;
    const data = await fetchJson(url, DEFAULT_HEADERS, force ? 0 : 4);
    const res = data?.chart?.result?.[0];
    if (!res) return null;
    const meta = res.meta || {};
    const tsList = res.timestamp || [];
    const closes = res.indicators?.quote?.[0]?.close || [];
    let lastClose = null;
    let lastTs = null;
    for (let i = closes.length - 1; i >= 0; i--) {
      if (closes[i] != null) {
        lastClose = Number(closes[i]);
        lastTs = tsList[i];
        break;
      }
    }
    const nowSec = Date.now() / 1000;
    const periods = meta.currentTradingPeriod || {};
    const inPre = nowSec >= (periods.pre?.start || 0) && nowSec <= (periods.pre?.end || 0);
    const inReg = nowSec >= (periods.regular?.start || 0) && nowSec <= (periods.regular?.end || 0);
    const inPost = nowSec >= (periods.post?.start || 0) && nowSec <= (periods.post?.end || 0);

    const regPrice = Number(meta.regularMarketPrice || lastClose || 0);
    let prevClose = Number(meta.chartPreviousClose || meta.previousClose || regPrice);
    let price = regPrice;
    let session = "收盤價";
    if (inPre && lastClose != null) {
      price = lastClose;
      session = "美股盤前即時";
    } else if (inPost && lastClose != null) {
      price = lastClose;
      session = "美股盤後即時";
    } else if (inReg) {
      price = regPrice;
      session = "美股盤中即時";
    }
    if (price <= 0) return null;

    // Yahoo 1m/1d frequently returns prevClose === regularMarketPrice for index symbols (^VIX) after close.
    // Restrict 5d/1d fallback to index symbols (with per-batch cap) so /api/live_quotes stays well below CF 50-subrequest limit.
    if (allow5dFallback && !inPre && (sym === "^VIX" || (sym.startsWith("^") && Math.abs(price - prevClose) < 1e-6))) {
      try {
        const dUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=5d&includePrePost=false`;
        const dData = await fetchJson(dUrl, DEFAULT_HEADERS, force ? 0 : 60);
        const dRes = dData?.chart?.result?.[0];
        const dTs = dRes?.timestamp || [];
        const dCl = dRes?.indicators?.quote?.[0]?.close || [];
        const byDay = [];
        const dayIdx = new Map();
        for (let j = 0; j < dTs.length && j < dCl.length; j++) {
          if (dCl[j] == null) continue;
          const estDate = new Date(dTs[j] * 1000 - 5 * 3600 * 1000).toISOString().slice(0, 10);
          if (dayIdx.has(estDate)) byDay[dayIdx.get(estDate)] = Number(dCl[j]);
          else {
            dayIdx.set(estDate, byDay.length);
            byDay.push(Number(dCl[j]));
          }
        }
        if (byDay.length >= 2) {
          prevClose = byDay[byDay.length - 2];
        }
      } catch (_) {}
    }

    const change = price - prevClose;
    const changePct = prevClose ? (change / prevClose) * 100 : 0;
    const qtMs = (lastTs || meta.regularMarketTime || Math.floor(nowSec)) * 1000;
    return {
      symbol: sym,
      price: roundTo(price, 4),
      prev_close: roundTo(prevClose, 4),
      change: roundTo(change, 4),
      change_pct: roundTo(changePct, 2),
      quote_time: formatTwTime(qtMs),
      source: "Yahoo即時",
      session,
      extended: inPre || inPost,
    };
  } catch (_) {
    return null;
  }
}

async function fetchLiveQuotesBatch(symbols, activeSymbol = "", force = false) {
  const uniq = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))].slice(0, 22);
  const twSyms = uniq.filter((s) => symbolToMisCh(s) !== null);
  const otherSyms = uniq.filter((s) => symbolToMisCh(s) === null);
  const fallbackEligible = new Set(
    otherSyms
      .filter((s) => s.startsWith("^"))
      .sort((a, b) => (a === "^VIX" ? -1 : b === "^VIX" ? 1 : 0))
      .slice(0, 4)
  );

  const [twMap, otherEntries] = await Promise.all([
    fetchTwMisQuotes(twSyms, force),
    Promise.all(otherSyms.map(async (s) => [s, await fetchUsLiveQuote(s, force, fallbackEligible.has(s))])),
  ]);

  const combined = { ...twMap };
  for (const [s, q] of otherEntries) if (q) combined[s] = q;

  // Fallback for any TW symbol that MIS missed (no 5d extra fetch to keep worst-case subrequests <= 30)
  const missedTw = twSyms.filter((s) => !combined[s]).slice(0, 4);
  if (missedTw.length) {
    const fb = await Promise.all(missedTw.map(async (s) => [s, await fetchUsLiveQuote(s, force, false)]));
    for (const [s, q] of fb) if (q) combined[s] = q;
  }

  const actNorm = activeSymbol ? normalizeSymbol(activeSymbol) : "";
  const compact = {};
  for (const [sym, q] of Object.entries(combined)) {
    if (sym === actNorm) compact[sym] = q;
    else {
      const { orderbook, tw_name, ...rest } = q;
      compact[sym] = rest;
    }
  }
  return compact;
}

async function fetchSentiment(force = false) {
  const cnnRes = {
    available: false, score: 50, rating: "neutral", rating_zh: "中性",
    previous_close: null, previous_1_week: null, previous_1_month: null, previous_1_year: null,
    indicators: [], history: [],
  };
  const cryptoRes = { available: false, score: 50, rating_zh: "中性" };
  const ttl = force ? 0 : 180;

  await Promise.all([
    (async () => {
      try {
        const raw = await fetchJson("https://production.dataviz.cnn.io/index/fearandgreed/graphdata", CNN_HEADERS, ttl);
        const fg = raw.fear_and_greed || {};
        const rEn = String(fg.rating || "neutral").toLowerCase();
        Object.assign(cnnRes, {
          available: true,
          score: roundTo(Number(fg.score ?? 50), 1),
          rating: rEn,
          rating_zh: RATING_ZH[rEn] || rEn,
          previous_close: fg.previous_close != null ? roundTo(Number(fg.previous_close), 1) : null,
          previous_1_week: fg.previous_1_week != null ? roundTo(Number(fg.previous_1_week), 1) : null,
          previous_1_month: fg.previous_1_month != null ? roundTo(Number(fg.previous_1_month), 1) : null,
          previous_1_year: fg.previous_1_year != null ? roundTo(Number(fg.previous_1_year), 1) : null,
        });
        for (const [key, [label, group]] of Object.entries(CNN_INDICATOR_LABELS)) {
          const sub = raw[key];
          if (sub && typeof sub === "object") {
            const sr = String(sub.rating || "neutral").toLowerCase();
            cnnRes.indicators.push({
              key, label, group,
              score: roundTo(Number(sub.score ?? 50), 1),
              rating: sr, rating_zh: RATING_ZH[sr] || sr,
            });
          }
        }
      } catch (_) {}
    })(),
    (async () => {
      try {
        const craw = await fetchJson("https://api.alternative.me/fng/?limit=2", DEFAULT_HEADERS, ttl);
        if (craw?.data?.[0]) {
          const d0 = craw.data[0];
          const cls = String(d0.value_classification || "Neutral").toLowerCase();
          Object.assign(cryptoRes, {
            available: true,
            score: Number(d0.value || 50),
            rating: cls,
            rating_zh: RATING_ZH[cls] || d0.value_classification,
          });
        }
      } catch (_) {}
    })(),
  ]);
  return { cnn: cnnRes, crypto: cryptoRes };
}

async function twseFetchLatest(baseUrl, force = false) {
  try {
    const d = await fetchJson(baseUrl, DEFAULT_HEADERS, force ? 0 : 300);
    if (d?.stat === "OK" && (d.data?.length || d.tables?.length)) return d;
  } catch (_) {}
  const nowTw = Date.now() + 8 * 3600 * 1000;
  const sep = baseUrl.includes("?") ? "&" : "?";
  // At most 2 weekday fallbacks (3 attempts max) to stay safely below CF 50-subrequest limit
  let tried = 0;
  for (let off = 1; off <= 7 && tried < 2; off++) {
    const dt = new Date(nowTw - off * 86400 * 1000);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    tried++;
    const ymd = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, "0")}${String(dt.getUTCDate()).padStart(2, "0")}`;
    try {
      const d = await fetchJson(`${baseUrl}${sep}date=${ymd}`, DEFAULT_HEADERS, force ? 0 : 600);
      if (d?.stat === "OK" && (d.data?.length || d.tables?.length)) return d;
    } catch (_) {}
  }
  return null;
}

async function fetchTwChips(includeFull = true, force = false) {
  const [bfiRaw, margnRaw, t86Raw] = await Promise.all([
    includeFull ? twseFetchLatest("https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json", force) : Promise.resolve(null),
    includeFull ? twseFetchLatest("https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?selectType=MS&response=json", force) : Promise.resolve(null),
    twseFetchLatest("https://www.twse.com.tw/rwd/zh/fund/T86?selectType=ALLBUT0999&response=json", force),
  ]);

  const institutional = {
    available: false, date: "", foreign_bn: 0, trust_bn: 0,
    dealer_self_bn: 0, dealer_hedge_bn: 0, dealer_total_bn: 0, total_bn: 0,
    interpretation: "暫無最新法人資料",
  };
  if (bfiRaw?.data) {
    institutional.available = true;
    institutional.date = bfiRaw.date || "";
    let fNet = 0, tNet = 0, ds = 0, dh = 0, tot = 0;
    for (const row of bfiRaw.data) {
      if (row.length < 4) continue;
      const lbl = String(row[0]).trim();
      const netBn = roundTo(parseNum(row[3]) / 1e8, 2);
      if (lbl.includes("外資及陸資(不含") || lbl.includes("外資自營商")) fNet += netBn;
      else if (lbl.includes("投信")) tNet = netBn;
      else if (lbl.includes("自營商(自行買賣)")) ds = netBn;
      else if (lbl.includes("自營商(避險)")) dh = netBn;
      else if (lbl.includes("合計")) tot = netBn;
    }
    fNet = roundTo(fNet, 2);
    const dTot = roundTo(ds + dh, 2);
    if (tot === 0) tot = roundTo(fNet + tNet + dTot, 2);
    Object.assign(institutional, { foreign_bn: fNet, trust_bn: tNet, dealer_self_bn: ds, dealer_hedge_bn: dh, dealer_total_bn: dTot, total_bn: tot });
    if (fNet > 80 && tNet > 0) institutional.interpretation = `外資大買 ${fNet >= 0 ? "+" : ""}${fNet.toFixed(1)} 億且投信同步偏多，土洋合流有利多方延續。`;
    else if (fNet > 50 && tNet < 0) institutional.interpretation = `外資大買 ${fNet >= 0 ? "+" : ""}${fNet.toFixed(1)} 億主導盤勢，投信逢高調節（土洋對作），權值股相對強勢。`;
    else if (fNet < -80 && tNet > 0) institutional.interpretation = `外資大賣 ${fNet.toFixed(1)} 億提款，投信護盤承接（土洋對作），留意權值股賣壓。`;
    else if (fNet < -80 && tNet < 0) institutional.interpretation = `外資與投信同步賣超（三大法人合計 ${tot.toFixed(1)} 億），籌碼明顯偏空，建議控制倉位。`;
    else if (tot > 30) institutional.interpretation = `三大法人合計買超 +${tot.toFixed(1)} 億，整體籌碼偏多支撐大盤。`;
    else if (tot < -30) institutional.interpretation = `三大法人合計賣超 ${tot.toFixed(1)} 億，短線籌碼承壓，宜待止穩。`;
    else institutional.interpretation = `三大法人買賣超 ${tot >= 0 ? "+" : ""}${tot.toFixed(1)} 億呈中性整理，盤勢以個股輪動為主。`;
  }

  const margin = {
    available: false, date: "", margin_balance_bn: 0, margin_change_bn: 0,
    margin_lots: 0, margin_lots_change: 0, short_lots: 0, short_lots_change: 0,
    short_to_margin_pct: 0, interpretation: "暫無最新信用交易資料",
  };
  if (margnRaw?.tables?.[0]?.data) {
    margin.available = true;
    margin.date = margnRaw.date || "";
    for (const row of margnRaw.tables[0].data) {
      if (row.length < 6) continue;
      const name = String(row[0]);
      const prev = parseNum(row[4]);
      const curr = parseNum(row[5]);
      const diff = curr - prev;
      if (name.includes("融資金額")) {
        margin.margin_balance_bn = roundTo(curr / 1e5, 2);
        margin.margin_change_bn = roundTo(diff / 1e5, 2);
      } else if (name.includes("融資(交易單位)")) {
        margin.margin_lots = Math.round(curr);
        margin.margin_lots_change = Math.round(diff);
      } else if (name.includes("融券(交易單位)")) {
        margin.short_lots = Math.round(curr);
        margin.short_lots_change = Math.round(diff);
      }
    }
    if (margin.margin_lots > 0) margin.short_to_margin_pct = roundTo((margin.short_lots / margin.margin_lots) * 100, 2);
    const mc = margin.margin_change_bn;
    if (mc < -10 && institutional.total_bn > 0) margin.interpretation = `融資減少 ${mc.toFixed(1)} 億、法人買超，散戶退場籌碼沉澱，屬健康多頭結構。`;
    else if (mc > 20 && institutional.total_bn < 0) margin.interpretation = `融資大增 +${mc.toFixed(1)} 億但法人賣超，籌碼流向散戶，須提防短線多殺多風險。`;
    else if (mc < -15) margin.interpretation = `融資大減 ${mc.toFixed(1)} 億，浮額有效清洗，有助築底反彈。`;
    else margin.interpretation = `融資餘額 ${margin.margin_balance_bn.toFixed(1)} 億（日變動 ${mc >= 0 ? "+" : ""}${mc.toFixed(2)} 億），散戶槓桿水位平穩。`;
  }

  const stockMap = {};
  const parsed = [];
  if (t86Raw?.data) {
    for (const row of t86Raw.data) {
      if (row.length < 19) continue;
      const code = String(row[0]).trim();
      const name = String(row[1]).trim();
      const rec = {
        code,
        symbol: `${code}.TW`,
        name,
        foreign_lots: roundTo((parseNum(row[4]) + parseNum(row[7])) / 1000, 1),
        trust_lots: roundTo(parseNum(row[10]) / 1000, 1),
        dealer_lots: roundTo(parseNum(row[11]) / 1000, 1),
        total_lots: roundTo(parseNum(row[18]) / 1000, 1),
      };
      stockMap[code] = rec;
      stockMap[`${code}.TW`] = rec;
      if (code.length <= 6) parsed.push(rec);
    }
  }

  const rankings = {
    foreign_buy: [...parsed].sort((a, b) => b.foreign_lots - a.foreign_lots).slice(0, 10),
    foreign_sell: [...parsed].sort((a, b) => a.foreign_lots - b.foreign_lots).slice(0, 10),
    trust_buy: [...parsed].sort((a, b) => b.trust_lots - a.trust_lots).slice(0, 10),
    total_buy: [...parsed].sort((a, b) => b.total_lots - a.total_lots).slice(0, 10),
    total_sell: [...parsed].sort((a, b) => a.total_lots - b.total_lots).slice(0, 10),
  };

  return { date: institutional.date || margin.date || t86Raw?.date || "", institutional, margin, rankings, stock_map: stockMap };
}

function decodeXmlEntities(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function classifySentiment(title) {
  const t = title.toLowerCase();
  const b = BULLISH_KW.filter((k) => t.includes(k)).length;
  const s = BEARISH_KW.filter((k) => t.includes(k)).length;
  if (b > s) return "bullish";
  if (s > b) return "bearish";
  return "neutral";
}

function formatRelTs(tsMs) {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - tsMs) / 60000));
  if (diffMin < 1) return "剛剛";
  if (diffMin < 60) return `${diffMin} 分鐘前`;
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)} 小時前`;
  return `${Math.floor(diffMin / 1440)} 天前`;
}

function stripHtmlTags(s) {
  return decodeXmlEntities(String(s || "").replace(/<[^>]+>/g, "")).trim();
}

const NEWS_ALIAS_GROUPS = [
  ["2330", "2330.tw", "台積電", "台積", "tsmc", "tsm"],
  ["2317", "2317.tw", "鴻海", "foxconn", "hon hai"],
  ["2454", "2454.tw", "聯發科", "mediatek"],
  ["2382", "2382.tw", "廣達", "quanta"],
  ["2308", "2308.tw", "台達電", "delta"],
  ["3231", "3231.tw", "緯創", "wistron"],
  ["2603", "2603.tw", "長榮", "evergreen"],
  ["2881", "2881.tw", "富邦金", "富邦"],
  ["2882", "2882.tw", "國泰金"],
  ["2303", "2303.tw", "聯電", "umc"],
  ["3711", "3711.tw", "日月光投控", "日月光", "ase"],
  ["2357", "2357.tw", "華碩", "asus"],
  ["2376", "2376.tw", "技嘉", "gigabyte"],
  ["6669", "6669.tw", "緯穎", "wiwynn"],
  ["3008", "3008.tw", "大立光", "largan"],
  ["2412", "2412.tw", "中華電"],
  ["1519", "1519.tw", "華城"],
  ["0050", "0050.tw", "元大台灣50", "台灣50"],
  ["nvda", "nvidia", "輝達", "英偉達"],
  ["aapl", "apple", "蘋果", "iphone"],
  ["msft", "microsoft", "微軟"],
  ["tsla", "tesla", "特斯拉"],
  ["avgo", "broadcom", "博通"],
  ["amd", "超微"],
  ["meta", "臉書", "facebook"],
  ["googl", "goog", "google", "alphabet", "谷歌"],
  ["amzn", "amazon", "亞馬遜"],
  ["pltr", "palantir"],
  ["nflx", "netflix", "網飛"],
  ["asml", "艾司摩爾"],
  ["mu", "micron", "美光"],
  ["arm", "arm holdings"],
  ["jpm", "jpmorgan", "摩根大通"],
  ["lly", "eli lilly", "禮來"],
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildNewsQueryProfile(rawQuery) {
  const parts = String(rawQuery || "")
    .split(/\s+OR\s+/i)
    .map((s) => s.replace(/股價/g, "").trim())
    .filter(Boolean);
  const rawTokens = new Set();
  for (const p of parts) {
    rawTokens.add(p.toLowerCase());
    for (const sub of p.split(/[\s,/()]+/).filter(Boolean)) {
      if (sub.length >= 2) rawTokens.add(sub.toLowerCase());
    }
  }

  const aliasTokens = new Set(rawTokens);
  for (const group of NEWS_ALIAS_GROUPS) {
    if (group.some((g) => rawTokens.has(g) || parts.some((p) => p.toLowerCase().includes(g) && g.length >= 2))) {
      for (const g of group) aliasTokens.add(g);
    }
  }
  for (const [sym, info] of Object.entries(KNOWN_SYMBOLS)) {
    const base = sym.replace(/\.TWO?$/, "").toLowerCase();
    const nameLow = info.name.toLowerCase();
    if (rawTokens.has(sym.toLowerCase()) || rawTokens.has(base) || rawTokens.has(nameLow)) {
      if (base.length >= 2) aliasTokens.add(base);
      aliasTokens.add(nameLow);
      for (const piece of nameLow.split(/[\s()]+/).filter((x) => x.length >= 2)) {
        aliasTokens.add(piece);
      }
    }
  }

  const cleanTokens = [...aliasTokens].filter(
    (t) => t && !/^(tw|two|etf|adr|inc|co|ltd|corp|holdings|group|index|spdr|invesco|ishares|vaneck)$/i.test(t)
  );
  const zhPref =
    cleanTokens.find((t) => /[\u4e00-\u9fff]/.test(t) && !/\s/.test(t)) ||
    cleanTokens.find((t) => /[\u4e00-\u9fff]/.test(t));
  const enPref =
    cleanTokens.find((t) => /^[a-z][a-z0-9.&-]{1,}$/i.test(t) && !/\.two?$/i.test(t)) ||
    cleanTokens.find((t) => /^[a-z0-9.&-]{2,}$/i.test(t) && !/\.two?$/i.test(t));
  const cnyesQ = zhPref || parts[0] || String(rawQuery || "").trim();
  const yahooQ = enPref || parts[1] || parts[0] || String(rawQuery || "").trim();
  return { tokens: cleanTokens, cnyesQ, yahooQ };
}

function scoreNewsRelevance(text, tokens) {
  if (!text || !tokens.length) return 0;
  const low = text.toLowerCase();
  let hits = 0;
  for (const tok of tokens) {
    if (/^[a-z0-9]+$/i.test(tok) && tok.length <= 4) {
      const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(tok)}(?![a-z0-9])`, "i");
      if (re.test(low)) hits++;
    } else if (low.includes(tok)) {
      hits++;
    }
  }
  return hits;
}

async function fetchCnyesList(category, limit = 15, force = false) {
  const url = `https://api.cnyes.com/media/api/v1/newslist/category/${category}?limit=${limit}`;
  const d = await fetchJson(url, DEFAULT_HEADERS, force ? 0 : 120, 3000);
  const arr = d?.items?.data || [];
  return arr.map((x) => {
    const title = stripHtmlTags(x.title);
    const ts = Number(x.publishAt || 0) * 1000;
    return {
      title,
      link: x.newsId ? `https://news.cnyes.com/news/id/${x.newsId}` : "https://news.cnyes.com/",
      source: "鉅亨網 Anue",
      published_rel: formatRelTs(ts),
      published_ts: ts,
      sentiment: classifySentiment(title),
    };
  }).filter((x) => x.title);
}

async function fetchCnyesSearch(q, limit = 12, force = false) {
  const url = `https://api.cnyes.com/media/api/v1/search?q=${encodeURIComponent(q)}&limit=${limit}`;
  const d = await fetchJson(url, DEFAULT_HEADERS, force ? 0 : 120, 3000);
  const arr = d?.items?.data || [];
  return arr.map((x) => {
    const title = stripHtmlTags(x.title);
    const summary = stripHtmlTags(x.summary || "");
    const ts = Number(x.publishAt || 0) * 1000;
    return {
      title,
      _summary: summary,
      link: x.newsId ? `https://news.cnyes.com/news/id/${x.newsId}` : "https://news.cnyes.com/",
      source: "鉅亨網 Anue",
      published_rel: formatRelTs(ts),
      published_ts: ts,
      sentiment: classifySentiment(title),
    };
  }).filter((x) => x.title);
}

async function fetchYahooNews(q, limit = 8, force = false) {
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=0&newsCount=${limit}`;
  const d = await fetchJson(url, DEFAULT_HEADERS, force ? 0 : 120, 2800);
  return (d?.news || []).map((x) => {
    const title = String(x.title || "").trim();
    const ts = Number(x.providerPublishTime || 0) * 1000;
    return {
      title,
      link: x.link || "https://finance.yahoo.com/",
      source: x.publisher || "Yahoo Finance",
      published_rel: formatRelTs(ts),
      published_ts: ts,
      sentiment: classifySentiment(title),
    };
  }).filter((x) => x.title);
}

async function fetchNews(topic = "all", query = "", limit = 18, force = false) {
  const rawTopic = String(topic || "all").toLowerCase();
  const normTopic = ALLOWED_TOPICS.has(rawTopic) ? rawTopic : "all";
  const cleanQuery = String(query || "").trim();
  let rawItems = [];
  let profile = null;
  try {
    if (cleanQuery) {
      profile = buildNewsQueryProfile(cleanQuery);
      const cnLimit = Math.min(30, Math.max(limit * 2, 24));
      const yfLimit = Math.min(18, Math.max(limit, 12));
      const [cn, yf] = await Promise.all([
        fetchCnyesSearch(profile.cnyesQ, cnLimit, force).catch(() => []),
        fetchYahooNews(profile.yahooQ, yfLimit, force).catch(() => []),
      ]);
      rawItems = [...cn, ...yf];
    } else if (normTopic === "tw") {
      rawItems = await fetchCnyesList("tw_stock", limit, force).catch(() => []);
    } else if (normTopic === "us") {
      const [cn, yf] = await Promise.all([
        fetchCnyesList("us_stock", limit, force).catch(() => []),
        fetchYahooNews("S&P 500 Nasdaq", 6, force).catch(() => []),
      ]);
      rawItems = [...cn, ...yf];
    } else {
      const [twL, usL] = await Promise.all([
        fetchCnyesList("tw_stock", 12, force).catch(() => []),
        fetchCnyesList("us_stock", 12, force).catch(() => []),
      ]);
      rawItems = [...twL, ...usL];
    }
  } catch (_) {}

  const seen = new Set();
  const deduped = [];
  for (const it of rawItems) {
    if (!it.title || seen.has(it.title)) continue;
    seen.add(it.title);
    deduped.push(it);
  }

  let selected = deduped;
  if (cleanQuery && profile && profile.tokens.length) {
    const scored = deduped.map((it) => {
      const titleHits = scoreNewsRelevance(it.title, profile.tokens);
      const sumHits = scoreNewsRelevance(it._summary || "", profile.tokens);
      const relScore = titleHits * 10 + (sumHits > 0 ? Math.min(6, sumHits * 3) : 0);
      return { it, titleHits, relScore };
    });
    const titleMatched = scored
      .filter((x) => x.titleHits > 0)
      .sort((a, b) => b.it.published_ts - a.it.published_ts)
      .map((x) => x.it);
    const summaryMatched = scored
      .filter((x) => x.titleHits === 0 && x.relScore > 0)
      .sort((a, b) => b.it.published_ts - a.it.published_ts)
      .map((x) => x.it);
    const matched = [...titleMatched, ...summaryMatched];
    if (matched.length > 0) {
      selected = matched;
    } else {
      selected = deduped.sort((a, b) => b.published_ts - a.published_ts).slice(0, Math.min(6, limit));
    }
  } else {
    selected = deduped.sort((a, b) => b.published_ts - a.published_ts);
  }

  const items = selected.slice(0, limit).map(({ _summary, ...clean }) => clean);
  const bull = items.filter((x) => x.sentiment === "bullish").length;
  const bear = items.filter((x) => x.sentiment === "bearish").length;
  return {
    topic: normTopic,
    query: cleanQuery,
    summary: { total: items.length, bullish: bull, bearish: bear, neutral: items.length - bull - bear },
    items,
  };
}

async function searchSymbols(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const qLow = q.toLowerCase();
  const out = [];
  const seen = new Set();

  for (const [sym, info] of Object.entries(KNOWN_SYMBOLS)) {
    if (info.market === "MACRO") continue;
    if (sym.toLowerCase().includes(qLow) || info.name.toLowerCase().includes(qLow) || info.sector.toLowerCase().includes(qLow)) {
      out.push({ symbol: sym, name: info.name, market: info.market, sector: info.sector });
      seen.add(sym);
    }
  }
  if (/^\d{4,6}$/.test(q)) {
    for (const suf of [".TW", ".TWO"]) {
      const c = `${q}${suf}`;
      if (!seen.has(c)) {
        out.push({ symbol: c, name: `台股 ${q}`, market: "TW", sector: suf === ".TW" ? "上市" : "上櫃" });
        seen.add(c);
      }
    }
  }
  try {
    const data = await fetchJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`, DEFAULT_HEADERS, 60);
    for (const item of data.quotes || []) {
      const sym = item.symbol;
      const qt = String(item.quoteType || "").toUpperCase();
      if (!sym || seen.has(sym) || !["EQUITY", "ETF", "INDEX", ""].includes(qt)) continue;
      if (sym.includes(".") && !sym.endsWith(".TW") && !sym.endsWith(".TWO")) continue;
      const meta = getSymbolMeta(sym, item.shortname || item.longname || sym);
      out.push({ symbol: sym, name: meta.name, market: meta.market, sector: item.sector || meta.sector });
      seen.add(sym);
    }
  } catch (_) {}
  return out.slice(0, 12);
}

// ---------------------------------------------------------------------------
// Technical Indicators & Analytics Engine (Full parity with Python analytics.py)
// ---------------------------------------------------------------------------

function sma(vals, p) {
  const out = new Array(vals.length).fill(null);
  if (vals.length < p) return out;
  let sum = 0;
  for (let i = 0; i < p; i++) sum += vals[i];
  out[p - 1] = sum / p;
  for (let i = p; i < vals.length; i++) {
    sum += vals[i] - vals[i - p];
    out[i] = sum / p;
  }
  return out;
}

function ema(vals, p) {
  const out = new Array(vals.length).fill(null);
  if (vals.length < p) return out;
  const k = 2 / (p + 1);
  let e = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out[p - 1] = e;
  for (let i = p; i < vals.length; i++) {
    e = vals[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function bollinger(closes, p = 20, mult = 2) {
  const n = closes.length;
  const mid = sma(closes, p);
  const upper = new Array(n).fill(null);
  const lower = new Array(n).fill(null);
  const pctB = new Array(n).fill(null);
  const bw = new Array(n).fill(null);
  for (let i = p - 1; i < n; i++) {
    const m = mid[i];
    let v = 0;
    for (let j = i - p + 1; j <= i; j++) v += (closes[j] - m) ** 2;
    const std = Math.sqrt(v / p);
    const u = m + mult * std;
    const l = m - mult * std;
    upper[i] = u;
    lower[i] = l;
    const span = u - l;
    pctB[i] = span > 1e-9 ? (closes[i] - l) / span : 0.5;
    bw[i] = m > 1e-9 ? (span / m) * 100 : 0;
  }
  return { upper, middle: mid, lower, pct_b: pctB, bandwidth: bw };
}

function macdCalc(closes) {
  const n = closes.length;
  const ef = ema(closes, 12);
  const es = ema(closes, 26);
  const dif = new Array(n).fill(null);
  const valid = [];
  const idxMap = [];
  for (let i = 0; i < n; i++) {
    if (ef[i] != null && es[i] != null) {
      dif[i] = ef[i] - es[i];
      valid.push(dif[i]);
      idxMap.push(i);
    }
  }
  const dea = new Array(n).fill(null);
  const hist = new Array(n).fill(null);
  if (valid.length >= 9) {
    const dRaw = ema(valid, 9);
    for (let j = 0; j < idxMap.length; j++) {
      const oi = idxMap[j];
      if (dRaw[j] != null) {
        dea[oi] = dRaw[j];
        hist[oi] = dif[oi] - dRaw[j];
      }
    }
  }
  return { dif, dea, hist };
}

function rsiCalc(closes, p = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= p) return out;
  const gains = [], losses = [];
  for (let i = 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(Math.max(diff, 0));
    losses.push(Math.max(-diff, 0));
  }
  let ag = gains.slice(0, p).reduce((a, b) => a + b, 0) / p;
  let al = losses.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out[p] = ag === 0 && al === 0 ? 50 : al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = p; i < gains.length; i++) {
    ag = (ag * (p - 1) + gains[i]) / p;
    al = (al * (p - 1) + losses[i]) / p;
    out[i + 1] = ag === 0 && al === 0 ? 50 : al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

function kdCalc(highs, lows, closes, p = 9) {
  const n = closes.length;
  const kL = new Array(n).fill(null);
  const dL = new Array(n).fill(null);
  if (n < p) return { k: kL, d: dL };
  let kv = 50, dv = 50;
  for (let i = p - 1; i < n; i++) {
    const hh = Math.max(...highs.slice(i - p + 1, i + 1));
    const ll = Math.min(...lows.slice(i - p + 1, i + 1));
    const rsv = hh - ll > 1e-9 ? ((closes[i] - ll) / (hh - ll)) * 100 : 50;
    kv = (2 / 3) * kv + (1 / 3) * rsv;
    dv = (2 / 3) * dv + (1 / 3) * kv;
    kL[i] = kv;
    dL[i] = dv;
  }
  return { k: kL, d: dL };
}

function atrCalc(highs, lows, closes, p = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= p) return out;
  const trs = [highs[0] - lows[0]];
  for (let i = 1; i < n; i++) {
    trs.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])));
  }
  let a = trs.slice(1, p + 1).reduce((x, y) => x + y, 0) / p;
  out[p] = a;
  for (let i = p + 1; i < n; i++) {
    a = (a * (p - 1) + trs[i]) / p;
    out[i] = a;
  }
  return out;
}

function obvCalc(closes, vols) {
  if (!closes.length) return [];
  const out = [0];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > closes[i - 1]) out.push(out[i - 1] + vols[i]);
    else if (closes[i] < closes[i - 1]) out.push(out[i - 1] - vols[i]);
    else out.push(out[i - 1]);
  }
  return out;
}

function detectReversals(candles, ma5, ma20, ma60, bb, macd, kd, rsi) {
  const n = candles.length;
  const signals = [];
  const markers = [];
  if (n < 25) return { signals, markers };

  const startI = Math.max(26, n - 90);
  let lastM = -10;
  for (let i = startI; i < n; i++) {
    let bull = null, bear = null;
    if (macd.dif[i] != null && macd.dea[i] != null && macd.dif[i - 1] != null && macd.dea[i - 1] != null) {
      if (macd.dif[i - 1] <= macd.dea[i - 1] && macd.dif[i] > macd.dea[i]) bull = "MACD金叉";
      else if (macd.dif[i - 1] >= macd.dea[i - 1] && macd.dif[i] < macd.dea[i]) bear = "MACD死叉";
    }
    if (!bull && kd.k[i] != null && kd.d[i] != null && kd.k[i - 1] != null && kd.d[i - 1] != null) {
      if (kd.k[i - 1] <= kd.d[i - 1] && kd.k[i] > kd.d[i] && kd.k[i] < 32) bull = "KD低檔金叉";
      else if (kd.k[i - 1] >= kd.d[i - 1] && kd.k[i] < kd.d[i] && kd.k[i] > 72) bear = "KD高檔死叉";
    }
    if (!bull && bb.pct_b[i] != null && bb.pct_b[i - 1] != null) {
      if (bb.pct_b[i - 1] < 0.02 && bb.pct_b[i] > 0.08 && candles[i].close > candles[i].open) bull = "布林下軌反彈";
      else if (bb.pct_b[i - 1] > 0.98 && bb.pct_b[i] < 0.92 && candles[i].close < candles[i].open) bear = "布林上軌回落";
    }
    if ((bull || bear) && (i - lastM >= 14 || i === n - 1)) {
      lastM = i;
      markers.push({ time: candles[i].time, type: bull ? "bullish" : "bearish", text: bull || bear });
    }
  }

  const i = n - 1;
  const c0 = candles[i], c1 = candles[i - 1];

  // 1-2. MACD Cross (within last 2 bars)
  for (const lag of [0, 1]) {
    const idx = i - lag;
    if (idx >= 1 && macd.dif[idx] != null && macd.dea[idx] != null && macd.dif[idx - 1] != null && macd.dea[idx - 1] != null) {
      if (macd.dif[idx - 1] <= macd.dea[idx - 1] && macd.dif[idx] > macd.dea[idx]) {
        signals.push({
          type: "bullish",
          strength: macd.dif[idx] < 0 ? "strong" : "medium",
          name: "MACD 黃金交叉",
          detail: "DIF 向上突破 DEA，短中期動能由空翻多" + (macd.dif[idx] < 0 ? "（零軸下方反轉更具潛力）" : "（多頭續強訊號）"),
        });
        break;
      } else if (macd.dif[idx - 1] >= macd.dea[idx - 1] && macd.dif[idx] < macd.dea[idx]) {
        signals.push({
          type: "bearish",
          strength: macd.dif[idx] > 0 ? "strong" : "medium",
          name: "MACD 死亡交叉",
          detail: "DIF 跌破 DEA，上漲動能轉弱，須防波段拉回",
        });
        break;
      }
    }
  }

  // 3-4. MACD Divergence (compare recent 10 bars vs prior 18 bars: n-28..n-10)
  if (n >= 35) {
    let allDifValid = true;
    for (let j = n - 28; j < n; j++) {
      if (macd.dif[j] == null) { allDifValid = false; break; }
    }
    if (allDifValid) {
      let recLowI = n - 10;
      for (let j = n - 9; j < n; j++) {
        if (candles[j].low < candles[recLowI].low) recLowI = j;
      }
      let priLowI = n - 28;
      for (let j = n - 27; j < n - 10; j++) {
        if (candles[j].low < candles[priLowI].low) priLowI = j;
      }
      if (candles[recLowI].low < candles[priLowI].low * 0.995 && macd.dif[recLowI] > macd.dif[priLowI] * 0.85 && macd.dif[priLowI] < 0) {
        signals.push({
          type: "bullish",
          strength: "strong",
          name: "MACD 底背離反轉",
          detail: "股價創新低但 MACD 動能未破前低，空方力竭，具強烈多頭反轉訊號",
        });
      }

      let recHighI = n - 10;
      for (let j = n - 9; j < n; j++) {
        if (candles[j].high > candles[recHighI].high) recHighI = j;
      }
      let priHighI = n - 28;
      for (let j = n - 27; j < n - 10; j++) {
        if (candles[j].high > candles[priHighI].high) priHighI = j;
      }
      if (candles[recHighI].high > candles[priHighI].high * 1.005 && macd.dif[recHighI] < macd.dif[priHighI] * 0.90 && macd.dif[priHighI] > 0) {
        signals.push({
          type: "bearish",
          strength: "strong",
          name: "MACD 頂背離警戒",
          detail: "股價創波段高但 MACD 動能走低，追價力道不足，慎防高檔反轉",
        });
      }
    }
  }

  // 5-7. KD Reversal & High-Zone Passivation
  if (kd.k[i] != null && kd.d[i] != null && kd.k[i - 1] != null && kd.d[i - 1] != null) {
    if (kd.k[i - 1] <= kd.d[i - 1] && kd.k[i] > kd.d[i] && kd.k[i] < 35) {
      signals.push({ type: "bullish", strength: "strong", name: "KD 低檔黃金交叉", detail: `K(${kd.k[i].toFixed(1)}) 於超賣區上穿 D(${kd.d[i].toFixed(1)})，短線止跌反彈訊號浮現` });
    } else if (kd.k[i - 1] >= kd.d[i - 1] && kd.k[i] < kd.d[i] && kd.k[i] > 70) {
      signals.push({ type: "bearish", strength: "strong", name: "KD 高檔死亡交叉", detail: `K(${kd.k[i].toFixed(1)}) 於超買區下穿 D(${kd.d[i].toFixed(1)})，短線過熱留意獲利了結賣壓` });
    } else if (kd.k[i] > 80 && kd.d[i] > 80) {
      signals.push({ type: "bullish", strength: "medium", name: "KD 高檔鈍化強勢", detail: `K(${kd.k[i].toFixed(1)})/D(${kd.d[i].toFixed(1)}) 維持 80 以上強勢軋空區，未破 5 日線前不預設立場` });
    }
  }

  // 8-9. Bollinger Band Extremes & Squeeze
  const pb0 = bb.pct_b[i], bw0 = bb.bandwidth[i];
  if (pb0 != null) {
    if (pb0 <= 0.05) signals.push({ type: "bullish", strength: "medium", name: "觸及布林下軌超賣", detail: `布林 %B = ${(pb0 * 100).toFixed(0)}%，股價靠近 2 倍標準差下緣，留意均值回歸反彈` });
    else if (pb0 >= 0.98) signals.push({ type: "bearish", strength: "medium", name: "突破布林上軌乖離", detail: `布林 %B = ${(pb0 * 100).toFixed(0)}%，短線正乖離偏大，忌過度追高，可沿上軌移動停利` });
  }
  const validBws = bb.bandwidth.slice(Math.max(0, n - 60), n).filter((x) => x != null);
  if (bw0 != null && validBws.length >= 20 && bw0 <= Math.min(...validBws) * 1.15 && bw0 < 12) {
    signals.push({ type: "neutral", strength: "strong", name: "布林通道極致壓縮 (Squeeze)", detail: `布林帶寬收斂至 ${bw0.toFixed(1)}%（近60日低檔），變盤在即，關注帶量突破方向` });
  }

  // 10-11. MA20 / MA60 Cross
  if (ma20[i] != null && ma60[i] != null && ma20[i - 1] != null && ma60[i - 1] != null) {
    if (ma20[i - 1] <= ma60[i - 1] && ma20[i] > ma60[i]) {
      signals.push({ type: "bullish", strength: "strong", name: "月線季線黃金交叉", detail: "MA20 向上穿越 MA60，波段結構正式轉強" });
    } else if (ma20[i - 1] >= ma60[i - 1] && ma20[i] < ma60[i]) {
      signals.push({ type: "bearish", strength: "strong", name: "月線季線死亡交叉", detail: "MA20 跌破 MA60，中線趨勢轉弱，反彈以減碼為主" });
    }
  }

  // 12-13. Candlestick Patterns (Hammer / Shooting Star & Engulfing)
  const body = Math.abs(c0.close - c0.open), prevBody = Math.abs(c1.close - c1.open);
  const upperShadow = c0.high - Math.max(c0.open, c0.close);
  const lowerShadow = Math.min(c0.open, c0.close) - c0.low;
  if (lowerShadow > body * 2.2 && upperShadow < body * 0.6 && pb0 != null && pb0 < 0.35) {
    signals.push({ type: "bullish", strength: "medium", name: "低檔長下影線（錘子線）", detail: "盤中下殺獲買盤強力承接，具短線止跌反轉契機" });
  } else if (upperShadow > body * 2.2 && lowerShadow < body * 0.6 && pb0 != null && pb0 > 0.72) {
    signals.push({ type: "bearish", strength: "medium", name: "高檔長上影線（避雷針）", detail: "高檔遇獲利了結賣壓壓回，短線須留意轉折" });
  }
  if (c1.close < c1.open && c0.close > c0.open && c0.close > c1.open && c0.open <= c1.close && body > prevBody * 1.1) {
    signals.push({ type: "bullish", strength: "strong", name: "多頭吞噬型態", detail: "今日長紅 K 完整包覆昨日黑 K，多方強勢表態反攻" });
  } else if (c1.close > c1.open && c0.close < c0.open && c0.close < c1.open && c0.open >= c1.close && body > prevBody * 1.1) {
    signals.push({ type: "bearish", strength: "strong", name: "空頭吞噬型態", detail: "今日長黑 K 完整吞噬昨日紅 K，空方反撲力道轉強" });
  }

  // RSI Extreme
  if (rsi[i] != null) {
    if (rsi[i] <= 28) signals.push({ type: "bullish", strength: "medium", name: `RSI 極度超賣 (${rsi[i].toFixed(1)})`, detail: "14日 RSI 跌入超賣區，短線醞釀技術性反彈" });
    else if (rsi[i] >= 76) signals.push({ type: "bearish", strength: "medium", name: `RSI 過熱超買 (${rsi[i].toFixed(1)})`, detail: "14日 RSI 進入超買警戒區，勿盲目追高" });
  }
  return { signals, markers };
}

function analyzeSymbol(chart, twChip = null, includeSeries = false) {
  const candles = chart.candles || [];
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const vols = candles.map((c) => c.volume);

  const ma5 = sma(closes, 5), ma10 = sma(closes, 10), ma20 = sma(closes, 20), ma60 = sma(closes, 60), ma120 = sma(closes, 120);
  const bb = bollinger(closes, 20, 2);
  const macd = macdCalc(closes);
  const kd = kdCalc(highs, lows, closes, 9);
  const rsi = rsiCalc(closes, 14);
  const atr = atrCalc(highs, lows, closes, 14);
  const obv = obvCalc(closes, vols);

  const price = Number(chart.price);
  const i = n - 1;
  const m5 = ma5[i], m20 = ma20[i], m60 = ma60[i], m120 = ma120[i];
  const bbU = bb.upper[i], bbM = bb.middle[i], bbL = bb.lower[i], bbPb = bb.pct_b[i], bbBw = bb.bandwidth[i];
  const dif0 = macd.dif[i], dea0 = macd.dea[i], hist0 = macd.hist[i], hist1 = i > 0 ? macd.hist[i - 1] : null;
  const k0 = kd.k[i], d0 = kd.d[i], r0 = rsi[i];
  const atr0 = atr[i] || price * 0.025;
  const atrPct = price > 0 ? (atr0 / price) * 100 : 2;
  const dec = price < 1 ? 4 : price < 500 ? 2 : 1;

  const vw = vols.slice(Math.max(0, n - 21), Math.max(0, n - 1)).filter((v) => v > 0);
  const avgVol = vw.length ? vw.reduce((a, b) => a + b, 0) / vw.length : vols[i] || 1;
  const volRatio = avgVol > 0 ? vols[i] / avgVol : 1;
  const obvTrend = n >= 12 ? (obv[i] > obv[i - 10] ? "up" : obv[i] < obv[i - 10] ? "down" : "flat") : "flat";

  const ret5 = n >= 6 ? (price / closes[n - 6] - 1) * 100 : 0;
  const ret20 = n >= 21 ? (price / closes[n - 21] - 1) * 100 : 0;
  const ret60 = n >= 61 ? (price / closes[n - 61] - 1) * 100 : 0;

  const rec20Low = Math.min(...lows.slice(Math.max(0, n - 20)));
  const rec20High = Math.max(...highs.slice(Math.max(0, n - 20)));
  const rec60Low = Math.min(...lows.slice(Math.max(0, n - 60)));
  const rec60High = Math.max(...highs.slice(Math.max(0, n - 60)));

  const supCands = [rec20Low, bbL, m20, m60].filter((x) => x != null && x < price * 0.995);
  const resCands = [rec20High, bbU, m20, m60].filter((x) => x != null && x > price * 1.005);
  const support1 = supCands.length ? Math.max(...supCands) : price * 0.95;
  const support2 = Math.min(rec60Low, support1 * 0.96);
  const resist1 = resCands.length ? Math.min(...resCands) : price * 1.06;
  const resist2 = Math.max(rec60High, resist1 * 1.05);

  const { signals: reversals, markers } = detectReversals(candles, ma5, ma20, ma60, bb, macd, kd, rsi);

  // 5-Factor AI Scoring
  let trendScore = 50;
  if (m5) trendScore += price > m5 ? 8 : -8;
  if (m20) trendScore += price > m20 ? 14 : -14;
  if (m60) trendScore += price > m60 ? 14 : -14;
  if (m20 && m60) trendScore += m20 > m60 ? 10 : -10;
  if (m120) trendScore += price > m120 ? 6 : -6;
  trendScore = Math.max(5, Math.min(98, trendScore));

  let momScore = 50;
  if (dif0 != null && dea0 != null) {
    momScore += dif0 > dea0 ? 14 : -14;
    momScore += dif0 > 0 ? 6 : -6;
  }
  if (hist0 != null && hist1 != null) momScore += hist0 > hist1 ? 8 : -8;
  if (r0 != null) {
    if (r0 >= 50 && r0 <= 70) momScore += 10;
    else if (r0 >= 30 && r0 < 50) momScore -= 4;
    else if (r0 < 30) momScore += 4;
    else if (r0 > 75) momScore -= 6;
  }
  if (k0 != null && d0 != null) momScore += k0 > d0 ? 8 : -8;
  momScore = Math.max(5, Math.min(98, momScore));

  let bbScore = 50;
  if (bbPb != null) {
    if (bbPb >= 0.5 && bbPb <= 0.85) bbScore += 18;
    else if (bbPb < 0.2) bbScore += 8;
    else if (bbPb > 0.95) bbScore -= 5;
    else if (bbPb >= 0.2 && bbPb < 0.45) bbScore -= 12;
  }
  for (const s of reversals) {
    if (s.type === "bullish") bbScore += s.strength === "strong" ? 12 : 7;
    else if (s.type === "bearish") bbScore -= s.strength === "strong" ? 12 : 7;
  }
  bbScore = Math.max(5, Math.min(98, bbScore));

  let vcScore = 50;
  if (obvTrend === "up") vcScore += 14;
  else if (obvTrend === "down") vcScore -= 12;
  if (chart.change_pct > 0 && volRatio >= 1.25) vcScore += 14;
  else if (chart.change_pct < 0 && volRatio >= 1.35) vcScore -= 14;
  else if (chart.change_pct < 0 && volRatio < 0.85) vcScore += 4;
  if (twChip) {
    if (twChip.total_lots > 1000) vcScore += 16;
    else if (twChip.total_lots > 200) vcScore += 8;
    else if (twChip.total_lots < -1000) vcScore -= 16;
    else if (twChip.total_lots < -200) vcScore -= 8;
    if (twChip.trust_lots > 300) vcScore += 6;
    if (twChip.foreign_lots > 1500) vcScore += 6;
  }
  vcScore = Math.max(5, Math.min(98, vcScore));

  const rrVal = Math.max(resist2 - price, price * 0.02) / Math.max(price - support1, price * 0.015);
  const rrScore = Math.max(10, Math.min(95, 50 + Math.min(30, (rrVal - 1.2) * 18) - Math.max(0, (atrPct - 4) * 5)));

  const aiScore = roundTo(trendScore * 0.25 + momScore * 0.25 + bbScore * 0.15 + vcScore * 0.2 + rrScore * 0.15, 1);
  let stance = "區間震盪", stanceCode = "neutral";
  if (aiScore >= 72) { stance = "強勢偏多"; stanceCode = "strong_bull"; }
  else if (aiScore >= 58) { stance = "溫和偏多"; stanceCode = "bull"; }
  else if (aiScore < 32) { stance = "弱勢空頭"; stanceCode = "strong_bear"; }
  else if (aiScore < 44) { stance = "偏空警戒"; stanceCode = "bear"; }

  // Strictly guarded Short-term & Swing prices: stop < entryLo <= price < target
  const shortStopRaw = Math.max(price * 0.90, Math.min(price * 0.985, Math.min(price - 1.25 * atr0, support1 * 0.992)));
  const shortStop = roundTo(shortStopRaw, dec);
  const shortEntryLo = roundTo(Math.max(shortStop * 1.008, Math.min(price * 0.995, (m5 || price) * 0.992)), dec);
  const shortEntryHi = roundTo(Math.max(shortEntryLo, price * 1.004), dec);
  const shortTpRaw = Math.min(price * 1.15, Math.max(price + 1.8 * atr0, resist1));
  const shortTp = roundTo(Math.max(shortTpRaw, price * 1.025), dec);
  const shortRr = roundTo((shortTp - price) / Math.max(price - shortStop, 1e-6), 2);

  const swingStopCand = Math.min(support1, m60 || support1) * 0.975;
  const swingStopRaw = Math.max(price * 0.85, Math.min(price * 0.965, swingStopCand >= price * 0.965 ? price - 2.2 * atr0 : swingStopCand));
  const swingStop = roundTo(swingStopRaw, dec);
  const swingEntryLo = roundTo(Math.max(swingStop * 1.015, Math.min(price * 0.99, (m20 || support1) * 0.99)), dec);
  const swingEntryHi = roundTo(Math.max(swingEntryLo, price * 1.008), dec);
  const swingTpCap = Math.min(price * 1.35, price + 5.5 * atr0);
  const swingTpRaw = Math.min(swingTpCap, Math.max(resist2, price + 3.2 * atr0));
  const swingTp = roundTo(Math.max(swingTpRaw, price * 1.06), dec);
  const swingRr = roundTo((swingTp - price) / Math.max(price - swingStop, 1e-6), 2);
  const longDef = roundTo(Math.max(price * 0.72, Math.min(m120 || support2, support2) * 0.95), dec);

  let shortAction, shortBias, shortNote;
  if ((k0 != null && k0 > 78) || (bbPb != null && bbPb > 0.95)) {
    shortAction = "勿追高・分批獲利";
    shortBias = "caution";
    shortNote = `短線指標偏熱（RSI ${(r0 ?? 50).toFixed(0)} / 布林%B ${((bbPb ?? 0.5) * 100).toFixed(0)}%），建議等拉回 5 日線 (${roundTo(m5, dec) ?? "-"}) 附近再承接，持有者可設 ${shortStop} 移動停利。`;
  } else if (reversals.some((s) => s.type === "bullish") && aiScore >= 52) {
    if (shortRr >= 1.0) {
      shortAction = "順勢偏多操作";
      shortBias = "bullish";
      shortNote = `出現多頭反轉訊號，建議於 ${shortEntryLo}–${shortEntryHi} 區間分批進場，短線目標看 ${shortTp}，嚴守停損 ${shortStop}（風報比 1:${shortRr}）。`;
    } else {
      shortAction = "反轉偏多・待拉回再接";
      shortBias = "caution";
      shortNote = `出現多頭反轉訊號，但目前短線風報比 1:${shortRr} 偏低，建議等拉回 ${shortEntryLo} 附近再分批承接，目標 ${shortTp}、停損守 ${shortStop}。`;
    }
  } else if (aiScore < 42) {
    shortAction = "空手觀望 / 反彈減碼";
    shortBias = "bearish";
    shortNote = `短線均線與動能偏空，避免逆勢接刀；若反彈至壓力 ${roundTo(resist1, dec)} 附近無量突破宜逢高減碼。`;
  } else {
    shortAction = "區間低買高賣";
    shortBias = "neutral";
    shortNote = `短線整理格局，可沿支撐 ${roundTo(support1, dec)} 低接、壓力 ${roundTo(resist1, dec)} 減碼，跌破 ${shortStop} 即刻停損。`;
  }

  let swingAction, swingBias, swingNote;
  if (trendScore >= 65 && momScore >= 58) {
    swingAction = "沿月線波段續抱 / 拉回加碼";
    swingBias = "bullish";
    const m20R = roundTo(m20 || price, dec);
    const swLo = Math.min(swingEntryLo, m20R);
    const swHi = Math.max(swingEntryLo, m20R);
    swingNote = `中線多頭排列完整（月線 ${roundTo(m20, dec) ?? "-"} / 季線 ${roundTo(m60, dec) ?? "-"}），建議拉回月線附近 (${swLo}–${swHi}) 分 2–3 批佈局，波段目標 ${swingTp}，跌破季線/防守點 ${swingStop} 退場。`;
  } else if (trendScore <= 38) {
    swingAction = "保守減碼・靜待打底";
    swingBias = "bearish";
    swingNote = `股價位於月季線之下且 MACD 偏弱，建議降低波段持股，待重新站穩月線 (${roundTo(m20, dec) ?? "-"}) 且 MACD 翻多再行進場。`;
  } else {
    swingAction = "箱型震盪・等待帶量突破";
    swingBias = "neutral";
    swingNote = `波段處於整理轉換期，重點觀察上方壓力 ${roundTo(resist1, dec)} 帶量突破或回測季線 (${roundTo(m60, dec) ?? "-"}) 支撐表現，建議先以 30%–50% 試單。`;
  }

  const distM60 = m60 ? (price / m60 - 1) * 100 : 0;
  const dist52h = chart.fifty_two_week_high ? (price / chart.fifty_two_week_high - 1) * 100 : 0;
  let longAction, longBias, longNote;
  if (m60 && price > m60 && distM60 > 18) {
    longAction = "定期定額續抱・勿單筆重壓";
    longBias = "caution";
    longNote = `長線趨勢強勁但距季線正乖離達 +${distM60.toFixed(1)}%，建議維持核心底倉並以定期定額參與，大筆加碼待回測季線 (${roundTo(m60, dec)})。`;
  } else if (m60 && price > m60) {
    longAction = "長多格局・逢回分批配置";
    longBias = "bullish";
    longNote = `站穩季線之上且乖離健康（${distM60 >= 0 ? "+" : ""}${distM60.toFixed(1)}%），距 52 週高點 ${dist52h.toFixed(1)}%，適合長線投資人分批配置核心部位，長線防守參考 ${longDef}。`;
  } else if (dist52h <= -20 && r0 != null && r0 < 45) {
    longAction = "左側價值分批定投區";
    longBias = "neutral";
    longNote = `已自 52 週高點回檔 ${Math.abs(dist52h).toFixed(1)}%，評價與乖離逐步修正，長線可採金字塔小額定投攤平，切忌融資槓桿。`;
  } else {
    longAction = "耐心觀察・等待季線翻揚";
    longBias = "bearish";
    longNote = `目前位於季線下方（乖離 ${distM60 >= 0 ? "+" : ""}${distM60.toFixed(1)}%），長線配置不急於一次到位，以月度定期定額或等季線走平翻揚再加碼為宜。`;
  }

  const bullReasons = [], bearReasons = [];
  if (m20 && price > m20) bullReasons.push(`站穩月線 MA20 (${roundTo(m20, dec)}) 之上`);
  else if (m20) bearReasons.push(`位於月線 MA20 (${roundTo(m20, dec)}) 下方`);
  if (m60 && price > m60) bullReasons.push(`中線站穩季線 MA60 (${roundTo(m60, dec)})`);
  else if (m60) bearReasons.push(`跌破季線 MA60 (${roundTo(m60, dec)}) 承壓`);
  if (dif0 != null && dea0 != null) {
    if (dif0 > dea0) bullReasons.push("MACD 處於多方結構（DIF > DEA）");
    else bearReasons.push("MACD 動能偏弱（DIF < DEA）");
  }
  if (k0 != null && d0 != null) {
    if (k0 > d0 && k0 < 78) bullReasons.push(`KD 偏多向上（K${k0.toFixed(0)} > D${d0.toFixed(0)}）`);
    else if (k0 >= 80) bearReasons.push(`KD 進入高檔過熱區（K${k0.toFixed(0)}）`);
    else if (k0 < d0) bearReasons.push(`KD 向下走弱（K${k0.toFixed(0)} < D${d0.toFixed(0)}）`);
  }
  if (r0 != null) {
    if (r0 <= 32) bullReasons.push(`RSI (${r0.toFixed(0)}) 超賣區醞釀反彈`);
    else if (r0 >= 74) bearReasons.push(`RSI (${r0.toFixed(0)}) 偏熱忌追高`);
  }
  if (bbPb != null) {
    if (bbPb >= 0.5 && bbPb <= 0.88) bullReasons.push(`沿布林中上軌健康走強（%B ${(bbPb * 100).toFixed(0)}%）`);
    else if (bbPb > 0.95) bearReasons.push(`觸及布林上軌乖離偏大（%B ${(bbPb * 100).toFixed(0)}%）`);
    else if (bbPb < 0.12) bullReasons.push("貼近布林下軌具均值回歸機會");
  }
  if (twChip) {
    if (twChip.total_lots > 300) bullReasons.push(`三大法人買超 +${Math.round(twChip.total_lots).toLocaleString()} 張`);
    else if (twChip.total_lots < -300) bearReasons.push(`三大法人賣超 ${Math.round(twChip.total_lots).toLocaleString()} 張`);
  } else if (obvTrend === "up") bullReasons.push("OBV 能量潮走揚，主力資金累積");
  else if (obvTrend === "down") bearReasons.push("OBV 能量潮走低，量能偏流出");

  for (const s of reversals) {
    if (s.type === "bullish") bullReasons.unshift(`反轉訊號：${s.name}`);
    else if (s.type === "bearish") bearReasons.unshift(`警戒訊號：${s.name}`);
  }
  if (!bullReasons.length) bullReasons.push("短線跌幅收斂，留意支撐區止穩");
  if (!bearReasons.length) bearReasons.push("留意上方壓力區獲利了結賣壓");

  const bullPct = Math.round(Math.max(8, Math.min(92, aiScore)));
  const bearPct = 100 - bullPct;
  const actionShort = aiScore >= 72 ? "▲▲ 積極偏多" : aiScore >= 58 ? "▲ 偏多佈局" : aiScore >= 44 ? "◆ 區間觀望" : aiScore >= 32 ? "▼ 偏空減碼" : "▼▼ 空方避開";
  const actionDetail =
    aiScore >= 72 ? `多方動能強勁（多方 ${bullPct}%），建議順勢偏多操作，拉回 ${roundTo(support1, dec)} 附近承接，波段目標看 ${swingTp}。`
    : aiScore >= 58 ? `整體趨勢偏多（多方 ${bullPct}%），採買黑不買紅策略，沿支撐 ${roundTo(support1, dec)} 佈局，嚴守防守點 ${swingStop}。`
    : aiScore >= 44 ? `多空力道接近（多 ${bullPct}% vs 空 ${bearPct}%），建議於支撐 ${roundTo(support1, dec)} 與壓力 ${roundTo(resist1, dec)} 間區間操作。`
    : `空方佔上風（空方 ${bearPct}%），建議反彈靠近壓力 ${roundTo(resist1, dec)} 逢高減碼，未站回月線前勿急於抄底。`;

  const tags = [];
  if (m20 && m60 && price > m20 && m20 > m60) tags.push("多頭排列");
  else if (m20 && m60 && price < m20 && m20 < m60) tags.push("空頭排列");
  if (dif0 != null && dea0 != null && dif0 > dea0) tags.push("MACD偏多");
  if (bbBw != null && bbBw < 10.5) tags.push("布林壓縮");
  if (volRatio >= 1.5) tags.push(`爆量${volRatio.toFixed(1)}x`);
  if (twChip?.total_lots > 500) tags.push("法人大買");
  else if (twChip?.total_lots < -500) tags.push("法人調節");
  for (const s of reversals.slice(0, 2)) tags.push(s.name);

  const out = {
    symbol: chart.symbol, name: chart.name, market: chart.market, sector: chart.sector, currency: chart.currency,
    price: chart.price, prev_close: chart.prev_close, change: chart.change, change_pct: chart.change_pct,
    day_high: chart.day_high, day_low: chart.day_low, volume: chart.volume,
    fifty_two_week_high: chart.fifty_two_week_high, fifty_two_week_low: chart.fifty_two_week_low,
    returns: { d5: roundTo(ret5, 2), d20: roundTo(ret20, 2), d60: roundTo(ret60, 2) },
    indicators: {
      ma5: roundTo(m5, dec), ma10: roundTo(ma10[i], dec), ma20: roundTo(m20, dec), ma60: roundTo(m60, dec), ma120: roundTo(m120, dec),
      bb_upper: roundTo(bbU, dec), bb_middle: roundTo(bbM, dec), bb_lower: roundTo(bbL, dec),
      bb_pct_b: bbPb != null ? roundTo(bbPb * 100, 1) : null, bb_bandwidth: roundTo(bbBw, 2),
      macd_dif: roundTo(dif0, 3), macd_dea: roundTo(dea0, 3), macd_hist: roundTo(hist0, 3),
      kd_k: roundTo(k0, 1), kd_d: roundTo(d0, 1), rsi14: roundTo(r0, 1),
      atr14: roundTo(atr0, dec), atr_pct: roundTo(atrPct, 2), vol_ratio: roundTo(volRatio, 2), obv_trend: obvTrend,
    },
    levels: { support_1: roundTo(support1, dec), support_2: roundTo(support2, dec), resistance_1: roundTo(resist1, dec), resistance_2: roundTo(resist2, dec) },
    chips: twChip,
    ai: {
      score: aiScore, stance, stance_code: stanceCode, action_short: actionShort, action_detail: actionDetail,
      bull_pct: bullPct, bear_pct: bearPct,
      bull_reasons: [...new Set(bullReasons)].slice(0, 4),
      bear_reasons: [...new Set(bearReasons)].slice(0, 4),
      factors: { trend: roundTo(trendScore, 1), momentum: roundTo(momScore, 1), bollinger: roundTo(bbScore, 1), volume_chips: roundTo(vcScore, 1), risk_reward: roundTo(rrScore, 1) },
      tags: [...new Set(tags)].slice(0, 5),
    },
    reversals,
    strategies: {
      short: {
        horizon: "短線 (1–5日)",
        action: shortAction,
        bias: shortBias,
        entry_zone: `${shortEntryLo} ~ ${shortEntryHi}`,
        target: shortTp, stop_loss: shortStop, rr: `1 : ${shortRr}`,
        note: shortNote,
      },
      swing: {
        horizon: "波段 (2–8週)",
        action: swingAction,
        bias: swingBias,
        entry_zone: `${swingEntryLo} ~ ${swingEntryHi}`,
        target: swingTp, stop_loss: swingStop, rr: `1 : ${swingRr}`,
        note: swingNote,
      },
      long: {
        horizon: "長線 (3–12月)",
        action: longAction,
        bias: longBias,
        entry_zone: `季線 ${roundTo(m60, dec) ?? "-"} 附近分批`,
        target: roundTo(Math.max(chart.fifty_two_week_high, price * 1.18), dec),
        stop_loss: longDef, rr: "核心配置",
        note: longNote,
      },
    },
    sparkline: closes.slice(-24).map((c) => roundTo(c, dec)),
  };

  if (includeSeries) {
    const sDec = Math.max(3, dec);
    out.series = candles.map((b, idx) => ({
      ...b,
      ma5: roundTo(ma5[idx], sDec), ma20: roundTo(ma20[idx], sDec), ma60: roundTo(ma60[idx], sDec),
      bb_upper: roundTo(bb.upper[idx], sDec), bb_middle: roundTo(bb.middle[idx], sDec), bb_lower: roundTo(bb.lower[idx], sDec),
      dif: roundTo(macd.dif[idx], 4), dea: roundTo(macd.dea[idx], 4), hist: roundTo(macd.hist[idx], 4),
      k: roundTo(kd.k[idx], 2), d: roundTo(kd.d[idx], 2), rsi: roundTo(rsi[idx], 2),
    }));
    out.markers = markers;
  }
  return out;
}

function analyzeFundFlows(sectorCharts) {
  const offSyms = new Set(["XLK", "SMH", "XLY", "XLC"]);
  const defSyms = new Set(["XLU", "XLP", "XLV", "TLT", "GLD"]);
  const sectors = [];
  for (const sym of SECTOR_SYMBOLS) {
    const ch = sectorCharts[sym];
    if (!ch?.candles?.length) continue;
    const cl = ch.candles.map((c) => c.close), vl = ch.candles.map((c) => c.volume), n = cl.length;
    const r5 = n >= 6 ? (cl[n - 1] / cl[n - 6] - 1) * 100 : 0;
    const r20 = n >= 21 ? (cl[n - 1] / cl[n - 21] - 1) * 100 : 0;
    const avgV = vl.slice(Math.max(0, n - 21), Math.max(0, n - 1)).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(20, n - 1));
    const vr = avgV > 0 ? vl[n - 1] / avgV : 1;
    sectors.push({
      symbol: sym, name: ch.name, group: ch.sector, price: ch.price,
      change_pct: ch.change_pct, ret_5d: roundTo(r5, 2), ret_20d: roundTo(r20, 2),
      vol_ratio: roundTo(vr, 2), flow_score: roundTo(ch.change_pct * 0.35 + r5 * 0.4 + r20 * 0.25, 2),
    });
  }
  const offVals = sectors.filter((x) => offSyms.has(x.symbol)).map((x) => x.ret_5d);
  const defVals = sectors.filter((x) => defSyms.has(x.symbol)).map((x) => x.ret_5d);
  const offAvg = offVals.length ? offVals.reduce((a, b) => a + b, 0) / offVals.length : 0;
  const defAvg = defVals.length ? defVals.reduce((a, b) => a + b, 0) / defVals.length : 0;
  const spread = roundTo(offAvg - defAvg, 2);
  const regime = spread > 1.2 ? "Risk-On 積極攻擊" : spread < -1.2 ? "Risk-Off 避險輪動" : "板塊健康輪動";
  const code = spread > 1.2 ? "risk_on" : spread < -1.2 ? "risk_off" : "balanced";
  const ranked = [...sectors].sort((a, b) => b.flow_score - a.flow_score);
  return {
    regime, regime_code: code, risk_spread: spread,
    offensive_avg_5d: roundTo(offAvg, 2), defensive_avg_5d: roundTo(defAvg, 2),
    summary: `近 5 日攻擊板塊平均 ${offAvg >= 0 ? "+" : ""}${offAvg.toFixed(2)}% vs 防禦避險平均 ${defAvg >= 0 ? "+" : ""}${defAvg.toFixed(2)}%，資金呈現「${regime}」。`,
    sectors: ranked,
  };
}

function analyzeVix(vixChart) {
  if (!vixChart?.candles?.length) return { price: 18, change: 0, change_pct: 0, ma20: 18, level_zh: "正常波動", level_code: "normal", advice: "VIX 處於常態區間。", sparkline: [] };
  const p = Number(vixChart.price);
  const cl = vixChart.candles.map((c) => c.close);
  const ma20 = cl.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, cl.length);
  let lvl = "低波動健康多頭", advice = "VIX 處於 14–20 溫和區間，大盤系統性風險低，適合順勢波段操作。";
  if (p < 14) { lvl = "極低波動（過度樂觀）"; advice = "VIX 低於 14 顯示市場極度安逸，雖利多頭續攻，須防突發回檔。"; }
  else if (p >= 35) { lvl = "極端恐慌・左側機會醞釀"; advice = "VIX 突破 35 屬極端恐慌，切忌融資追殺，長線可分批佈局。"; }
  else if (p >= 26) { lvl = "高度恐慌・留意反轉"; advice = "VIX 飆升至 26–35 恐慌區，若出現急衝回落常伴隨波段低點。"; }
  else if (p >= 20) { lvl = "波動升溫・謹慎警戒"; advice = "VIX 突破 20 警戒線，盤面震盪加劇，建議縮小槓桿分批操作。"; }
  return { price: roundTo(p, 2), change: roundTo(vixChart.change, 2), change_pct: roundTo(vixChart.change_pct, 2), ma20: roundTo(ma20, 2), level_zh: lvl, advice, sparkline: cl.slice(-24).map((x) => roundTo(x, 2)) };
}

function buildVerdict(indicesMap, vix, sentiment, chips, flows) {
  const tw = indicesMap["^TWII"], sp = indicesMap["^GSPC"], ix = indicesMap["^IXIC"], sox = indicesMap["^SOX"];
  const idxSc = [tw, sp, ix, sox].filter(Boolean).map((x) => x.ai.score);
  const techAvg = idxSc.length ? idxSc.reduce((a, b) => a + b, 0) / idxSc.length : 50;
  const vp = vix.price || 18;
  const vixSc = vp < 16 ? 72 : vp < 20 ? 64 : vp < 25 ? 45 : vp < 32 ? 32 : 38;
  const cnnSc = sentiment?.cnn?.score ?? 50;
  const moodComp = vixSc * 0.55 + (cnnSc > 82 ? 62 : cnnSc < 22 ? 44 : cnnSc) * 0.45;
  const totBn = chips?.institutional?.total_bn || 0;
  const chipSc = 50 + Math.max(-35, Math.min(35, totBn * 0.25));
  const spread = flows.risk_spread || 0;
  const flowComp = 50 + Math.max(-30, Math.min(30, spread * 10));
  const overall = roundTo(techAvg * 0.4 + moodComp * 0.2 + chipSc * 0.2 + flowComp * 0.2, 1);

  const mkSig = (sc) => sc >= 70 ? ["▲▲ 積極偏多", "strong_bull"] : sc >= 57 ? ["▲ 偏多佈局", "bull"] : sc >= 45 ? ["◆ 區間震盪", "neutral"] : sc >= 34 ? ["▼ 偏空警戒", "bear"] : ["▼▼ 防守避險", "strong_bear"];
  const [actionBadge, code] = mkSig(overall);
  const regime = overall >= 70 ? "多頭主導・順勢偏多" : overall >= 57 ? "溫和偏多・震盪走堅" : overall >= 45 ? "多空拉鋸・區間整理" : overall >= 34 ? "偏空警戒・防禦優先" : "空頭防禦・嚴控風險";
  const exposure = overall >= 70 ? "70% – 85%" : overall >= 57 ? "55% – 70%" : overall >= 45 ? "40% – 55%" : overall >= 34 ? "20% – 35%" : "10% – 25%";
  const headline = overall >= 57 ? "大盤多方佔優，建議「買黑不買紅」拉回月線佈局強勢 AI/權值與法人鎖碼股。" : overall >= 45 ? "台美大盤進入箱型拉鋸，建議控制半數資金保留彈性，精選強勢股汰弱留強。" : "技術均線承壓或波動升高，建議降低高 Beta 持股並拉高現金防禦比例。";

  const twSc = tw?.ai?.score ?? 50;
  const usList = [sp, ix, sox].filter(Boolean).map((x) => x.ai.score);
  const usSc = usList.length ? roundTo(usList.reduce((a, b) => a + b, 0) / usList.length, 1) : 50;
  const [twSig, twCode] = mkSig(twSc);
  const [usSig, usCode] = mkSig(usSc);
  const bullPct = Math.round(Math.max(10, Math.min(90, overall)));

  const bullFactors = [], bearFactors = [];
  if (techAvg >= 55) bullFactors.push(`台美大盤技術結構偏多（${techAvg.toFixed(0)} 分）`);
  else bearFactors.push(`大盤技術均線承壓（${techAvg.toFixed(0)} 分）`);
  if (totBn >= 20) bullFactors.push(`台股三大法人大買 +${totBn.toFixed(1)} 億撐盤`);
  else if (totBn <= -20) bearFactors.push(`台股三大法人賣超 ${totBn.toFixed(1)} 億`);
  if (spread > 0.8) bullFactors.push(`全球資金 Risk-On 湧向科技／半導體（+${spread.toFixed(1)}%）`);
  else if (spread < -0.8) bearFactors.push(`資金轉向避險防禦板塊（${spread.toFixed(1)}%）`);
  if (vp < 20) bullFactors.push(`VIX 處於健康低波動（${vp.toFixed(1)}）`);
  else if (vp >= 22) bearFactors.push(`VIX 偏高（${vp.toFixed(1)}）波動擴大`);
  if (cnnSc < 42) bearFactors.push(`CNN 市場情緒仍偏恐慌（${cnnSc.toFixed(0)}）`);

  return {
    score: overall, bull_pct: bullPct, bear_pct: 100 - bullPct, action_badge: actionBadge,
    tw_score: roundTo(twSc, 1), us_score: usSc,
    tw_advice: { signal: twSig, code: twCode, score: roundTo(twSc, 1), summary: `加權指數 ${tw?.ai?.stance || "整理"}・三大法人 ${totBn >= 0 ? "+" : ""}${totBn.toFixed(1)} 億` },
    us_advice: { signal: usSig, code: usCode, score: usSc, summary: `美股主要指數均分 ${usSc}・VIX ${vp.toFixed(1)}・${flows.regime}` },
    bull_factors: bullFactors.slice(0, 3), bear_factors: bearFactors.slice(0, 3),
    regime, regime_code: code, recommended_exposure: exposure, headline,
    pillars: { technical: roundTo(techAvg, 1), sentiment: roundTo(moodComp, 1), chips: roundTo(chipSc, 1), fund_flow: roundTo(flowComp, 1) },
    strategies: {
      short: { title: "短線交易建議 (1–5日)", stance: overall >= 55 ? "▲ 逢回低接" : overall >= 45 ? "◆ 區間快打" : "▼ 嚴控停損", bias: overall >= 55 ? "bullish" : overall >= 45 ? "neutral" : "bearish", detail: `當前 VIX ${vp.toFixed(1)}、CNN 情緒 ${cnnSc.toFixed(0)}，操作以支撐區分批承接強勢股為主。` },
      swing: { title: "波段交易建議 (2–8週)", stance: overall >= 58 ? "▲ 順勢偏多抱股" : overall >= 45 ? "◆ 汰弱留強精選股" : "▼ 減碼避險", bias: overall >= 58 ? "bullish" : overall >= 45 ? "neutral" : "bearish", detail: `建議波段倉位維持 ${exposure}，優先關注布林上軌強勢股與法人買超族群。` },
      long: { title: "長線資產配置 (3–12月)", stance: cnnSc < 45 ? "▲ 逢恐慌分批加碼" : "▲ 定期定額續抱", bias: "bullish", detail: `以 0050 / SPY / QQQ 等市值型 ETF 作為核心底倉，搭配半導體龍頭紀律定投。` },
    },
  };
}

// ---------------------------------------------------------------------------
// Worker Main Fetch Handler
// ---------------------------------------------------------------------------

export default {
  async fetch(request) {
    const corsHeaders = buildCorsHeaders(request);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    const respond = (payload, status = 200, maxAge = 0) => jsonResp(payload, status, maxAge, corsHeaders);
    const url = new URL(request.url);
    const path = url.pathname;
    const qget = (k, def = "") => url.searchParams.get(k) || def;
    const force = ["1", "true", "yes"].includes(qget("force", "0"));

    try {
      if (path === "/" || path === "/api/health") {
        return respond({ ok: true, service: "StockAlpha Edge API", market_status: getMarketStatus() });
      }

      if (path === "/api/overview") {
        const [sentiment, chips, allCharts] = await Promise.all([
          fetchSentiment(force),
          fetchTwChips(true, force),
          fetchBatchCharts([...INDEX_SYMBOLS, ...MACRO_SYMBOLS, ...SECTOR_SYMBOLS], "1y", "1d", force),
        ]);
        const indicesMap = {}, indicesList = [];
        for (const s of INDEX_SYMBOLS) {
          if (allCharts[s]) {
            const an = analyzeSymbol(allCharts[s], null, false);
            indicesMap[s] = an;
            indicesList.push(an);
          }
        }
        const vix = analyzeVix(allCharts["^VIX"]);
        const macro = MACRO_SYMBOLS.filter((s) => allCharts[s]).map((s) => {
          const ch = allCharts[s];
          return { symbol: ch.symbol, name: ch.name, price: ch.price, change: ch.change, change_pct: ch.change_pct, sparkline: ch.candles.slice(-20).map((c) => roundTo(c.close, 3)) };
        });
        const sectorCharts = {};
        for (const s of SECTOR_SYMBOLS) if (allCharts[s]) sectorCharts[s] = allCharts[s];
        const fundFlows = analyzeFundFlows(sectorCharts);
        const verdict = buildVerdict(indicesMap, vix, sentiment, chips, fundFlows);

        const radar = [];
        for (const an of indicesList) {
          for (const sig of an.reversals || []) {
            radar.push({
              symbol: an.symbol, name: an.name, market: an.market, price: an.price, change_pct: an.change_pct,
              ai_score: an.ai.score, type: sig.type, strength: sig.strength, signal_name: sig.name, detail: sig.detail,
            });
          }
        }
        radar.sort((a, b) => (a.strength === "strong" ? 0 : 1) - (b.strength === "strong" ? 0 : 1) || Math.abs(b.change_pct) - Math.abs(a.change_pct));
        const { stock_map, ...chipsPublic } = chips;
        return respond({
          market_status: getMarketStatus(),
          verdict, indices: indicesList, vix, macro, sentiment, chips: chipsPublic, fund_flows: fundFlows, reversals_radar: radar.slice(0, 18),
        }, 200, force ? 0 : 20);
      }

      if (path === "/api/watchlist") {
        const rawSyms = qget("symbols", "");
        const syms = rawSyms ? rawSyms.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 24) : DEFAULT_WATCHLIST_SYMS;
        const hasTwSym = syms.some((s) => normalizeSymbol(s).endsWith(".TW"));
        const [charts, chips] = await Promise.all([
          fetchBatchCharts(syms, "1y", "1d", force),
          hasTwSym ? fetchTwChips(false, force) : Promise.resolve({ stock_map: {} }),
        ]);
        const items = syms.map((s) => {
          const norm = normalizeSymbol(s);
          const ch = charts[norm];
          if (!ch) {
            const meta = getSymbolMeta(norm);
            return { ...meta, error: true };
          }
          const twChip = chips.stock_map[norm] || null;
          if (!KNOWN_SYMBOLS[norm] && twChip?.name) ch.name = twChip.name;
          return analyzeSymbol(ch, twChip, false);
        });
        return respond({ items, count: items.length, market_status: getMarketStatus() }, 200, force ? 0 : 15);
      }

      if (path === "/api/watchlist/validate" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const rawSym = String(body.symbol || "").trim();
        let sym = normalizeSymbol(rawSym);
        if (!sym || !SYMBOL_RE.test(sym)) return respond({ error: "請輸入有效的股票代號" }, 400);
        let ch = await fetchYahooChart(sym, "1mo", "1d", false);
        if (!ch && sym.endsWith(".TW")) {
          const alt = `${sym.slice(0, -3)}.TWO`;
          ch = await fetchYahooChart(alt, "1mo", "1d", false);
          if (ch) sym = alt;
        }
        if (!ch) return respond({ error: `找不到標的「${rawSym}」` }, 404);
        return respond({ ok: true, symbol: sym, name: body.name || ch.name, market: ch.market, sector: ch.sector });
      }

      if (path === "/api/stock") {
        const hasSymParam = url.searchParams.has("symbol");
        const rawSym = hasSymParam ? (url.searchParams.get("symbol") || "").trim() : "2330.TW";
        let sym = normalizeSymbol(rawSym);
        if (!sym || !SYMBOL_RE.test(sym)) return respond({ error: "請提供有效的股票代號" }, 400);

        const rawRng = qget("range", "6mo");
        const rawItv = qget("interval", "1d");
        const rng = ALLOWED_RANGES.has(rawRng) ? rawRng : "6mo";
        const itv = ALLOWED_INTERVALS.has(rawItv) ? rawItv : "1d";
        const fetchRng = itv === "1d" && ["1mo", "3mo", "6mo"].includes(rng) ? "1y" : itv === "1wk" ? "5y" : rng;
        const metaHint = getSymbolMeta(sym);
        const newsQueryHint = `${metaHint.name} OR ${sym.replace(/\.TWO?$/, "")}`;
        const needTwChips = sym.endsWith(".TW");

        let [ch, chips, liveMap, stockNews] = await Promise.all([
          fetchYahooChart(sym, fetchRng, itv, force),
          needTwChips ? fetchTwChips(false, force) : Promise.resolve({ stock_map: {} }),
          fetchLiveQuotesBatch([sym], sym, force),
          fetchNews("stock", newsQueryHint, 8, force).catch(() => ({ summary: { total: 0, bullish: 0, bearish: 0, neutral: 0 }, items: [] })),
        ]);

        // OTC .TWO fallback for 4-6 digit TW symbols
        if (!ch && sym.endsWith(".TW")) {
          const alt = `${sym.slice(0, -3)}.TWO`;
          const [altCh, altLive] = await Promise.all([
            fetchYahooChart(alt, fetchRng, itv, force),
            fetchLiveQuotesBatch([alt], alt, force),
          ]);
          if (altCh) {
            sym = alt;
            ch = altCh;
            liveMap = altLive;
          }
        }
        if (!ch) return respond({ error: `無法取得 ${sym} 的報價資料` }, 404);

        const liveQ = liveMap[sym];
        if (liveQ?.price > 0) {
          ch.price = liveQ.price;
          if (liveQ.prev_close > 0) {
            ch.prev_close = liveQ.prev_close;
            ch.change = liveQ.change;
            ch.change_pct = liveQ.change_pct;
          }
        }
        const twChip = chips.stock_map[sym] || null;
        if (!KNOWN_SYMBOLS[sym]) {
          if (twChip?.name) ch.name = twChip.name;
          else if (liveQ?.tw_name) ch.name = liveQ.tw_name;
        }
        const an = analyzeSymbol(ch, twChip, true);
        if (liveQ) an.live = { source: liveQ.source, session: liveQ.session, quote_time: liveQ.quote_time, extended: !!liveQ.extended, orderbook: liveQ.orderbook || null };
        const lim = { "1mo": 25, "3mo": 68, "6mo": 135, "1y": 260, "2y": 520 }[rng];
        if (itv === "1d" && lim && an.series.length > lim) {
          an.series = an.series.slice(-lim);
          const firstT = an.series[0].time;
          an.markers = an.markers.filter((m) => m.time >= firstT);
        }
        an.news = stockNews;
        an.range = rng;
        an.interval = itv;
        return respond(an, 200, force ? 0 : 10);
      }

      if (path === "/api/live_quotes") {
        const raw = qget("symbols", "");
        const active = qget("active", "");
        const syms = raw ? raw.split(",").map((x) => x.trim()).filter(Boolean) : [...INDEX_SYMBOLS, "^VIX"];
        const quotes = await fetchLiveQuotesBatch(syms, active, force);
        for (const q of Object.values(quotes)) {
          if (q && "tw_name" in q) delete q.tw_name;
        }
        return respond({ quotes, market_status: getMarketStatus() }, 200, force ? 0 : 3);
      }

      if (path === "/api/screener") {
        const mkt = qget("market", "all").toUpperCase();
        const preset = qget("preset", "all");
        const extra = qget("symbols", "").split(",").map((x) => normalizeSymbol(x)).filter(Boolean);
        let universe = [...new Set([...extra, ...SCREENER_UNIVERSE])];
        if (mkt === "TW" || mkt === "US") {
          universe = universe.filter((s) => inferMarket(s) === mkt);
        }
        universe = universe.slice(0, 28);
        const needTwChips = mkt !== "US" && universe.some((s) => s.endsWith(".TW"));
        const [charts, chips] = await Promise.all([
          fetchBatchCharts(universe, "1y", "1d", force),
          needTwChips ? fetchTwChips(false, force) : Promise.resolve({ stock_map: {} }),
        ]);
        let list = universe
          .map((s) => {
            const norm = normalizeSymbol(s);
            const ch = charts[norm];
            if (!ch) return null;
            const twChip = chips.stock_map[norm] || null;
            if (!KNOWN_SYMBOLS[norm] && twChip?.name) ch.name = twChip.name;
            return analyzeSymbol(ch, twChip, false);
          })
          .filter(Boolean);
        if (mkt === "TW" || mkt === "US") list = list.filter((x) => x.market === mkt);

        let filtered = list;
        if (preset === "reversal") {
          filtered = list
            .filter((x) => {
              const rsi = x.indicators.rsi14 ?? 50;
              const pb = x.indicators.bb_pct_b ?? 50;
              const k = x.indicators.kd_k ?? 50;
              const hasBullRev = x.reversals.some((r) => r.type === "bullish");
              const isLowZone = pb <= 48 || rsi <= 48 || k <= 40 || x.ai.score < 58;
              return isLowZone && (hasBullRev || rsi <= 38 || pb <= 22 || k <= 28);
            })
            .sort((a, b) => {
              const ab = a.reversals.filter((r) => r.type === "bullish").length;
              const bb = b.reversals.filter((r) => r.type === "bullish").length;
              return bb - ab || b.ai.score - a.ai.score;
            });
        } else if (preset === "squeeze") {
          filtered = list.filter((x) => (x.indicators.bb_bandwidth ?? 99) < 14.5).sort((a, b) => (a.indicators.bb_bandwidth ?? 99) - (b.indicators.bb_bandwidth ?? 99));
        } else if (preset === "chips") {
          filtered = list
            .filter((x) => (x.chips?.total_lots ?? 0) > 100 || (x.market === "US" && x.indicators.obv_trend === "up" && (x.indicators.vol_ratio ?? 0) >= 1.1))
            .sort((a, b) => b.ai.factors.volume_chips - a.ai.factors.volume_chips);
        } else if (preset === "bear_alert") {
          filtered = list
            .filter((x) => {
              const hasTrueBear = x.reversals.some((r) => r.type === "bearish" && !r.name.includes("布林上軌"));
              return x.ai.score < 48 || (x.ai.score < 58 && hasTrueBear);
            })
            .sort((a, b) => a.ai.score - b.ai.score);
        } else {
          filtered = [...list].sort((a, b) => b.ai.score - a.ai.score);
        }
        return respond({ market: mkt === "ALL" ? "all" : mkt, preset, total_scanned: list.length, items: filtered.slice(0, 25) }, 200, force ? 0 : 30);
      }

      if (path === "/api/news") {
        const res = await fetchNews(qget("topic", "all"), qget("q", ""), 20, force);
        return respond(res, 200, force ? 0 : 60);
      }

      if (path === "/api/search") {
        return respond({ results: await searchSymbols(qget("q", "")) }, 200, 60);
      }

      return respond({ error: "Endpoint not found" }, 404);
    } catch (err) {
      console.error("[Worker Error]", path, err?.stack || err?.message || err);
      return respond({ error: "伺服器暫時無法處理請求，請稍後再試" }, 500);
    }
  },
};
