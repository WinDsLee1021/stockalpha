/* StockAlpha — Interactive Frontend Logic (Local Python + Cloud Cloudflare Worker Hybrid) */

const IS_LOCAL_HOST = ["127.0.0.1", "localhost", ""].includes(window.location.hostname);
// Set your deployed Cloudflare Worker URL here once deployed, or enter it via UI / ?api=https://...
const DEFAULT_CLOUD_API_BASE = "https://stockalpha-api.iamlee1021.workers.dev";

const DEFAULT_CLOUD_WATCHLIST = [
  "2330.TW", "2317.TW", "2454.TW", "2382.TW", "2308.TW", "2603.TW", "0050.TW", "2881.TW",
  "NVDA", "TSM", "AAPL", "MSFT", "TSLA", "AVGO", "AMD", "META",
];

let pendingUntrustedApiUrl = "";

function isTrustedApiHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host.endsWith(".workers.dev");
  } catch (_) {
    return false;
  }
}

function resolveApiBase() {
  if (IS_LOCAL_HOST) return "";
  const urlApi = new URLSearchParams(window.location.search).get("api");
  if (urlApi && /^https?:\/\//i.test(urlApi)) {
    const clean = urlApi.replace(/\/+$/, "");
    if (isTrustedApiHost(clean)) {
      localStorage.setItem("sa_api_base", clean);
      return clean;
    }
    pendingUntrustedApiUrl = clean;
  }
  const saved = localStorage.getItem("sa_api_base") || DEFAULT_CLOUD_API_BASE;
  return saved.replace(/\/+$/, "");
}

function getCloudWatchlistSymbols() {
  try {
    const stored = localStorage.getItem("sa_watchlist_syms");
    if (stored === null) return [...DEFAULT_CLOUD_WATCHLIST];
    const raw = JSON.parse(stored);
    if (Array.isArray(raw)) return raw;
  } catch (_) {}
  return [...DEFAULT_CLOUD_WATCHLIST];
}

function saveCloudWatchlistSymbols(syms) {
  localStorage.setItem("sa_watchlist_syms", JSON.stringify(syms));
}

const state = {
  apiBase: resolveApiBase(),
  isCloudMode: !IS_LOCAL_HOST,
  colorMode: localStorage.getItem("pa_color_mode") || "tw", // 'tw' (紅漲綠跌) or 'us' (綠漲紅跌)
  activeTab: "overview",
  refreshIntervalSec: 5,
  countdown: 5,
  timerId: null,
  lastFullSyncAt: 0,
  refreshInFlight: false,
  liveTickInFlight: false,
  lastPrices: {},
  overview: null,
  watchlist: [],
  watchlistFilter: "all",
  currentSymbol: "2330.TW",
  currentRange: "6mo",
  currentInterval: "1d",
  currentSubIndicator: "macd",
  currentStockData: null,
  stockReqId: 0,
  stockAbort: null,
  screenerMarket: "all",
  screenerPreset: "all",
  screenerLoaded: false,
  screenerItems: [],
  screenerReqId: 0,
  screenerAbort: null,
  chipRankKey: "foreign_buy",
  newsTopic: "all",
  newsLoaded: false,
  lastNewsData: null,
  newsReqId: 0,
  newsAbort: null,
  searchReqId: 0,
  searchAbort: null,
  mainChart: null,
  candleSeries: null,
  subChart: null,
  resizeObserver: null,
};

// ---------------------------------------------------------------------------
// Helpers & Theme Colors
// ---------------------------------------------------------------------------

function getColors() {
  const isTw = state.colorMode === "tw";
  return {
    up: isTw ? "#f43f5e" : "#10b981",
    down: isTw ? "#10b981" : "#f43f5e",
    upSoft: isTw ? "rgba(244,63,94,0.38)" : "rgba(16,185,129,0.38)",
    downSoft: isTw ? "rgba(16,185,129,0.38)" : "rgba(244,63,94,0.38)",
    upLine: isTw ? "rgba(244,63,94,0.45)" : "rgba(16,185,129,0.45)",
    downLine: isTw ? "rgba(16,185,129,0.45)" : "rgba(244,63,94,0.45)",
    bg: "#0e1525",
    grid: "rgba(148,163,184,0.09)",
    text: "#94a3b8",
  };
}

function fmtNum(v, digits = 2) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return "--";
  const n = Number(v);
  if (Math.abs(n) >= 10000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtPrice(v) {
  if (v === null || v === undefined) return "--";
  const n = Number(v);
  if (n >= 1000) return n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPct(v) {
  if (v === null || v === undefined) return "--";
  const n = Number(v);
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function chgClass(v) {
  if (v === null || v === undefined) return "";
  return Number(v) >= 0 ? "up" : "down";
}

function stanceBadgeClass(code) {
  if (code === "strong_bull" || code === "bull" || code === "bullish") return "badge-bull";
  if (code === "strong_bear" || code === "bear" || code === "bearish") return "badge-bear";
  return "badge-neut";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(u) {
  const s = String(u ?? "").trim();
  return /^https?:\/\//i.test(s) ? s : "#";
}

function showToast(msg, duration = 2600) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._tid);
  el._tid = setTimeout(() => el.classList.add("hidden"), duration);
}

function renderSparklineSVG(values, isPositive, width = 88, height = 28) {
  if (!values || values.length < 2) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - 3 - ((v - min) / span) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const col = isPositive ? getColors().up : getColors().down;
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
    <polyline fill="none" stroke="${col}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />
  </svg>`;
}

function apiUrl(path) {
  return `${state.apiBase}${path}`;
}

async function apiGet(url, options = {}) {
  if (state.isCloudMode && !state.apiBase) {
    throw new Error("尚未設定 Cloudflare Worker API 網址");
  }
  const fetchOpts = options.signal ? { signal: options.signal } : undefined;
  const resp = await fetch(apiUrl(url), fetchOpts);
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

async function apiPost(url, body = {}) {
  if (state.isCloudMode && !state.apiBase) {
    throw new Error("尚未設定 Cloudflare Worker API 網址");
  }
  const resp = await fetch(apiUrl(url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// Color Mode & Navigation
// ---------------------------------------------------------------------------

function applyColorMode() {
  document.documentElement.setAttribute("data-color-mode", state.colorMode);
  const lbl = document.getElementById("colorModeLabel");
  if (lbl) lbl.textContent = state.colorMode === "tw" ? "紅漲" : "綠漲";
  localStorage.setItem("pa_color_mode", state.colorMode);
  if (state.overview) {
    renderOverview(state.overview);
    renderChipsTab(state.overview);
  }
  if (state.currentStockData) {
    renderStockCharts(state.currentStockData);
    renderStockReversalAndFactors(state.currentStockData);
  }
  if (state.screenerLoaded) {
    renderScreenerTable();
  }
  if (state.lastNewsData) {
    renderNewsSentimentBar(state.lastNewsData);
  }
}

function findCachedStockPreview(symbol) {
  const fromWl = (state.watchlist || []).find((x) => x.symbol === symbol && !x.error);
  if (fromWl) return fromWl;
  const fromScr = (state.screenerItems || []).find((x) => x.symbol === symbol);
  if (fromScr) return fromScr;
  const fromIdx = ((state.overview && state.overview.indices) || []).find((x) => x.symbol === symbol);
  if (fromIdx) return fromIdx;
  const fromMacro = ((state.overview && state.overview.macro) || []).find((x) => x.symbol === symbol);
  if (fromMacro) return fromMacro;
  return null;
}

function renderInstantStockHeaderPreview(symbol) {
  const hdr = document.getElementById("stockHeaderCard");
  if (!hdr) return;
  const cached = findCachedStockPreview(symbol);
  if (!cached) {
    hdr.innerHTML = `<div class="stock-header-inner"><div class="stock-title-block"><h2>${escapeHtml(symbol)} <span class="muted" style="font-size:13px;font-weight:500">載入詳細技術與策略中...</span></h2></div></div>`;
    return;
  }
  const cls = chgClass(cached.change_pct);
  const aiBadge = cached.ai
    ? `<span class="pill-badge ${stanceBadgeClass(cached.ai.stance_code)}">AI ${cached.ai.score} 分 · ${escapeHtml(cached.ai.stance)}</span>`
    : "";
  hdr.innerHTML = `
    <div class="stock-header-inner">
      <div class="stock-title-block">
        <h2>
          ${escapeHtml(cached.name || symbol)}
          <span class="muted" style="font-size:15px;font-weight:600">${escapeHtml(cached.symbol)}</span>
          ${aiBadge}
        </h2>
        <div class="muted" style="font-size:12px;margin-top:3px">正在同步最新 K 線、布林通道與多空策略...</div>
      </div>
      <div style="text-align:right">
        <div class="stock-price-big ${cls}">${fmtPrice(cached.price)}</div>
        <div class="${cls}" style="font-weight:700;font-size:13.5px">${fmtPct(cached.change_pct)}</div>
      </div>
    </div>
  `;
}

function scrollToStockHeader() {
  requestAnimationFrame(() => {
    // Scroll ONLY the internal watchlist container (never use scrollIntoView, which yanks window scroll back up on mobile!)
    const wlBox = document.getElementById("watchlistItems");
    const activeWl = wlBox && wlBox.querySelector(".wl-card.active");
    if (wlBox && activeWl) {
      const targetWlTop = activeWl.offsetTop - wlBox.offsetTop - wlBox.clientHeight / 3;
      wlBox.scrollTop = Math.max(0, targetWlTop);
    }

    const hdr = document.getElementById("stockHeaderCard");
    if (!hdr) return;
    const shell = document.querySelector(".app-header-shell");
    const isSticky = shell && getComputedStyle(shell).position === "sticky";
    const offset = isSticky ? shell.getBoundingClientRect().height + 12 : 10;
    const targetTop = Math.max(0, window.scrollY + hdr.getBoundingClientRect().top - offset);
    window.scrollTo({ top: targetTop, behavior: "smooth" });
  });
}

function switchTab(tabName, skipTopScroll = false, skipAutoLoad = false) {
  state.activeTab = tabName;
  document.querySelectorAll(".nav-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabName}`);
  });

  if (!skipTopScroll && window.scrollY > 120) {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (tabName === "charts") {
    if (!state.watchlist.length) loadWatchlist(false);
    if (!skipAutoLoad) {
      if (!state.currentStockData) {
        loadStockDetail(state.currentSymbol);
      } else {
        requestAnimationFrame(() => resizeCharts());
      }
    }
  } else if (tabName === "screener" && !state.screenerLoaded) {
    loadScreener(false);
  } else if (tabName === "news" && !state.newsLoaded) {
    loadNews(false);
  }
}
window.switchTab = switchTab;

function inspectSymbol(symbol) {
  state.currentSymbol = symbol;
  switchTab("charts", true, true);
  renderWatchlist();
  renderInstantStockHeaderPreview(symbol);
  scrollToStockHeader();
  loadStockDetail(symbol);
}
window.inspectSymbol = inspectSymbol;

// ---------------------------------------------------------------------------
// Top Bar & Ticker Strip
// ---------------------------------------------------------------------------

function renderMarketStatus(ms) {
  if (!ms) return;
  const pills = document.getElementById("marketStatusPills");
  const twShort = ms.tw.open ? "盤中" : "休市";
  const usShort = ms.us.open ? "盤中" : ms.us.extended ? (ms.us.label.includes("盤前") ? "盤前" : "盤後") : "休市";
  pills.innerHTML = `
    <span class="status-pill ${ms.tw.open ? "open" : ""}" title="台股：${escapeHtml(ms.tw.label)}">
      <span class="dot"></span>台股 ${twShort}
    </span>
    <span class="status-pill ${ms.us.open ? "open" : ""}" title="美股：${escapeHtml(ms.us.label)}">
      <span class="dot"></span>美股 ${usShort}
    </span>
  `;
  document.getElementById("lastUpdatedText").textContent = ms.updated_at.slice(11);
}

function updateTickerRailArrows() {
  const strip = document.getElementById("tickerStrip");
  const prevBtn = document.getElementById("tickerPrevBtn");
  const nextBtn = document.getElementById("tickerNextBtn");
  if (!strip || !prevBtn || !nextBtn) return;
  const maxScroll = strip.scrollWidth - strip.clientWidth;
  prevBtn.classList.toggle("hidden", strip.scrollLeft <= 4);
  nextBtn.classList.toggle("hidden", maxScroll <= 4 || strip.scrollLeft >= maxScroll - 4);
}

function renderTickerStrip(ov) {
  const strip = document.getElementById("tickerStrip");
  const idxWanted = ["^TWII", "0050.TW", "^GSPC", "^IXIC", "^DJI", "^SOX"];
  const chips = [];
  for (const sym of idxWanted) {
    const it = (ov.indices || []).find((x) => x.symbol === sym);
    if (!it) continue;
    const cls = chgClass(it.change_pct);
    chips.push(`
      <div class="ticker-chip" data-inspect-symbol="${escapeHtml(it.symbol)}">
        <div class="ticker-chip-left">
          <span class="ticker-name">${escapeHtml(it.name)}</span>
          <span class="ticker-price" data-live-price="${escapeHtml(it.symbol)}">${fmtPrice(it.price)}</span>
        </div>
        <span class="ticker-chg ${cls}" data-live-chg="${escapeHtml(it.symbol)}">${fmtPct(it.change_pct)}</span>
      </div>
    `);
  }
  if (ov.vix) {
    chips.push(`
      <div class="ticker-chip" data-inspect-symbol="^VIX">
        <div class="ticker-chip-left">
          <span class="ticker-name">VIX 恐慌</span>
          <span class="ticker-price" data-live-price="^VIX">${fmtNum(ov.vix.price, 2)}</span>
        </div>
        <span class="ticker-chg ${ov.vix.price >= 22 ? "down" : "up"}" data-live-chg="^VIX">${fmtPct(ov.vix.change_pct)}</span>
      </div>
    `);
  }
  if (ov.sentiment && ov.sentiment.cnn) {
    const fg = ov.sentiment.cnn;
    chips.push(`
      <div class="ticker-chip" data-switch-tab="overview">
        <div class="ticker-chip-left">
          <span class="ticker-name">CNN 情緒</span>
          <span class="ticker-price">${fg.score}</span>
        </div>
        <span class="ticker-chg">${escapeHtml(fg.rating_zh)}</span>
      </div>
    `);
  }
  strip.innerHTML = chips.join("");
  setTimeout(updateTickerRailArrows, 40);
}

// ---------------------------------------------------------------------------
// TAB 1: Overview
// ---------------------------------------------------------------------------

function renderOverview(ov) {
  renderMarketStatus(ov.market_status);
  renderTickerStrip(ov);

  // 1. Verdict Hero
  const v = ov.verdict;
  const cols = getColors();
  const ringColor =
    v.score >= 58 ? cols.up : v.score < 44 ? cols.down : "#f59e0b";
  const circ = 2 * Math.PI * 58;
  const offset = circ * (1 - Math.max(0, Math.min(100, v.score)) / 100);

  const pillarHtml = [
    { label: "大盤技術結構 (40%)", val: v.pillars.technical },
    { label: "市場情緒 & VIX (20%)", val: v.pillars.sentiment },
    { label: "台股法人籌碼 (20%)", val: v.pillars.chips },
    { label: "全球板塊資金 (20%)", val: v.pillars.fund_flow },
  ]
    .map((p) => {
      const c = p.val >= 58 ? cols.up : p.val < 44 ? cols.down : "#f59e0b";
      return `
        <div class="pillar-row">
          <div class="pillar-head">
            <span class="muted">${p.label}</span>
            <strong class="num" style="color:${c}">${p.val} 分</strong>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${p.val}%;background:${c}"></div></div>
        </div>
      `;
    })
    .join("");

  const bullPct = v.bull_pct ?? Math.round(v.score);
  const bearPct = v.bear_pct ?? (100 - bullPct);
  const twAdv = v.tw_advice || { signal: "◆ 震盪", code: "neutral", score: v.tw_score, summary: "" };
  const usAdv = v.us_advice || { signal: "◆ 震盪", code: "neutral", score: v.us_score, summary: "" };
  const twCls = twAdv.code.includes("bull") ? "bull" : twAdv.code.includes("bear") ? "bear" : "";
  const usCls = usAdv.code.includes("bull") ? "bull" : usAdv.code.includes("bear") ? "bear" : "";

  const factorTags = [
    ...(v.bull_factors || []).map((t) => `<span class="tag-chip bull">✓ ${escapeHtml(t)}</span>`),
    ...(v.bear_factors || []).map((t) => `<span class="tag-chip bear">! ${escapeHtml(t)}</span>`),
  ].join("");

  document.getElementById("verdictHero").innerHTML = `
    <div class="verdict-grid">
      <div class="score-ring-wrap">
        <svg width="148" height="148" viewBox="0 0 148 148">
          <circle cx="74" cy="74" r="58" fill="none" stroke="rgba(148,163,184,0.14)" stroke-width="12" />
          <circle cx="74" cy="74" r="58" fill="none" stroke="${ringColor}" stroke-width="12"
            stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
            transform="rotate(-90 74 74)" />
        </svg>
        <div class="score-ring-center">
          <span class="score-big" style="color:${ringColor}">${v.score}</span>
          <span class="score-sub">大盤多空總評</span>
        </div>
      </div>

      <div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
          <div class="sv-big-badge ${stanceBadgeClass(v.regime_code)}">${escapeHtml(v.action_badge || v.regime)}</div>
          <span class="pill-badge">建議持股：${escapeHtml(v.recommended_exposure)}</span>
          <span class="muted" style="font-size:12.5px">${escapeHtml(v.regime)}</span>
        </div>

        <div class="tug-meter">
          <div class="tug-labels">
            <span class="up">▲ 多方動能 ${bullPct}%</span>
            <span class="down">空方壓力 ${bearPct}% ▼</span>
          </div>
          <div class="tug-bar">
            <div class="tug-bull" style="width:${bullPct}%"></div>
            <div class="tug-bear" style="width:${bearPct}%"></div>
          </div>
        </div>

        <div class="verdict-headline" style="margin-bottom:10px">${escapeHtml(v.headline)}</div>

        <div class="dual-market-row">
          <div class="mkt-signal-card ${twCls}">
            <div class="mkt-signal-top">
              <span style="font-size:12px;font-weight:700">🇹🇼 台股大盤建議</span>
              <span class="mkt-signal-action ${twCls === "bull" ? "up" : twCls === "bear" ? "down" : "neutral-c"}">${escapeHtml(twAdv.signal)} (${twAdv.score}分)</span>
            </div>
            <div class="muted" style="font-size:11.5px">${escapeHtml(twAdv.summary)}</div>
          </div>
          <div class="mkt-signal-card ${usCls}">
            <div class="mkt-signal-top">
              <span style="font-size:12px;font-weight:700">🇺🇸 美股大盤建議</span>
              <span class="mkt-signal-action ${usCls === "bull" ? "up" : usCls === "bear" ? "down" : "neutral-c"}">${escapeHtml(usAdv.signal)} (${usAdv.score}分)</span>
            </div>
            <div class="muted" style="font-size:11.5px">${escapeHtml(usAdv.summary)}</div>
          </div>
        </div>

        <div class="factor-pills-row">${factorTags}</div>
      </div>

      <div class="pillars-box">${pillarHtml}</div>
    </div>
  `;

  // 2. Market-wide 3-Horizon Playbook
  const ms = v.strategies;
  document.getElementById("marketStrategiesGrid").innerHTML = ["short", "swing", "long"]
    .map((k) => {
      const s = ms[k];
      const bCls = s.bias === "bullish" ? "bias-bull" : s.bias === "bearish" ? "bias-bear" : "bias-neut";
      const pillCls = s.bias === "bullish" ? "badge-bull" : s.bias === "bearish" ? "badge-bear" : "badge-neut";
      return `
        <div class="card strategy-card ${bCls}">
          <div class="strategy-top">
            <span class="strategy-horizon">${escapeHtml(s.title)}</span>
            <span class="pill-badge ${pillCls}">${escapeHtml(s.stance)}</span>
          </div>
          <p class="strategy-note">${escapeHtml(s.detail)}</p>
        </div>
      `;
    })
    .join("");

  // 3. Sentiment (CNN Fear & Greed + Crypto)
  const cnn = ov.sentiment.cnn;
  const cry = ov.sentiment.crypto;
  document.getElementById("cryptoFgBadge").textContent = cry.available
    ? `Crypto 情緒：${cry.score} (${cry.rating_zh})`
    : "Crypto F&G --";

  const cnnSubs = (cnn.indicators || [])
    .map((sub) => {
      const cls =
        sub.rating.includes("greed") ? "up" : sub.rating.includes("fear") ? "down" : "neutral-c";
      return `
        <div class="cnn-sub-item">
          <span class="muted">${escapeHtml(sub.label)}</span>
          <strong class="${cls}">${sub.score} · ${escapeHtml(sub.rating_zh)}</strong>
        </div>
      `;
    })
    .join("");

  document.getElementById("sentimentBody").innerHTML = `
    <div class="fg-meter-wrap">
      <div class="fg-score-box">
        <div class="fg-score-num">${cnn.score}</div>
        <div style="font-weight:700;margin-top:2px;color:var(--accent)">${escapeHtml(cnn.rating_zh)}</div>
      </div>
      <div class="fg-gradient-bar">
        <div style="font-size:12px;color:var(--text-muted)">0 極度恐慌（常為長線機會） ↔ 100 極度貪婪（留意過熱）</div>
        <div class="fg-bar-bg">
          <div class="fg-pointer" style="left:${Math.max(2, Math.min(98, cnn.score))}%"></div>
        </div>
        <div class="fg-labels">
          <span>極恐 0</span><span>恐慌 25</span><span>中性 50</span><span>貪婪 75</span><span>極貪 100</span>
        </div>
      </div>
    </div>
    <div class="fg-history-row">
      <div class="fg-hist-item"><small>前收</small><strong>${cnn.previous_close ?? "--"}</strong></div>
      <div class="fg-hist-item"><small>1 週前</small><strong>${cnn.previous_1_week ?? "--"}</strong></div>
      <div class="fg-hist-item"><small>1 月前</small><strong>${cnn.previous_1_month ?? "--"}</strong></div>
      <div class="fg-hist-item"><small>1 年前</small><strong>${cnn.previous_1_year ?? "--"}</strong></div>
    </div>
    <div class="cnn-subs">${cnnSubs || '<span class="muted">暫無細項資料</span>'}</div>
  `;

  // 4. VIX & Macro
  const vx = ov.vix;
  const macroTiles = (ov.macro || [])
    .filter((m) => m.symbol !== "^VIX")
    .map((m) => {
      const cls = chgClass(m.change_pct);
      const valStr =
        m.symbol === "^TNX"
          ? `${fmtNum(m.price, 2)}%`
          : ["GC=F", "CL=F", "BTC-USD"].includes(m.symbol)
          ? `$${fmtPrice(m.price)}`
          : fmtPrice(m.price);
      return `
        <div class="macro-tile" style="cursor:pointer" data-inspect-symbol="${escapeHtml(m.symbol)}">
          <div class="macro-tile-name">${escapeHtml(m.name)}</div>
          <div class="macro-tile-row">
            <span class="macro-tile-price">${valStr}</span>
            <span class="macro-tile-chg ${cls}">${fmtPct(m.change_pct)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  document.getElementById("vixMacroBody").innerHTML = `
    <div class="vix-hero">
      <div>
        <div class="muted" style="font-size:12px">CBOE VIX 恐慌指數 (MA20: ${vx.ma20})</div>
        <div style="display:flex;align-items:baseline;gap:10px">
          <span class="vix-val">${fmtNum(vx.price, 2)}</span>
          <span class="${vx.change_pct >= 0 ? "down" : "up"}" style="font-weight:700">${fmtPct(vx.change_pct)}</span>
        </div>
        <span class="tag-chip ${vx.price >= 24 ? "bear" : vx.price < 18 ? "bull" : "neut"}">${escapeHtml(vx.level_zh)}</span>
      </div>
      <div>${renderSparklineSVG(vx.sparkline, vx.change_pct < 0, 100, 38)}</div>
    </div>
    <div class="vix-advice">${escapeHtml(vx.advice)}</div>
    <div class="macro-mini-grid">${macroTiles}</div>
  `;

  // 5. Global Indices Grid
  document.getElementById("indicesGrid").innerHTML = (ov.indices || [])
    .map((idx) => {
      const cls = chgClass(idx.change_pct);
      const bp = idx.ai.bull_pct ?? Math.round(idx.ai.score);
      const rp = idx.ai.bear_pct ?? (100 - bp);
      const topReason = (idx.ai.score >= 50 ? idx.ai.bull_reasons?.[0] : idx.ai.bear_reasons?.[0]) || "";
      return `
        <div class="index-card" data-inspect-symbol="${escapeHtml(idx.symbol)}">
          <div class="idx-top">
            <div>
              <div class="idx-name">${escapeHtml(idx.name)}</div>
              <div class="idx-sym">${escapeHtml(idx.symbol)}</div>
            </div>
            <span class="qa-action-pill ${stanceBadgeClass(idx.ai.stance_code)}">
              ${escapeHtml(idx.ai.action_short || idx.ai.stance)}
            </span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
            <div>
              <div class="idx-price" data-live-price="${escapeHtml(idx.symbol)}">${fmtPrice(idx.price)}</div>
              <div class="${cls}" style="font-size:12.5px;font-weight:700" data-live-chg="${escapeHtml(idx.symbol)}">${fmtPct(idx.change_pct)}</div>
            </div>
            ${renderSparklineSVG(idx.sparkline, idx.change_pct >= 0)}
          </div>
          <div class="tug-bar" style="height:5px;margin:8px 0 4px">
            <div class="tug-bull" style="width:${bp}%"></div>
            <div class="tug-bear" style="width:${rp}%"></div>
          </div>
          <div class="qa-reason" title="${escapeHtml(topReason)}">${escapeHtml(topReason)}</div>
          <div class="idx-meta">
            <span>多 ${bp}% / 空 ${rp}%</span>
            <span>RSI ${idx.indicators.rsi14 ?? "--"}</span>
            <span>KD ${idx.indicators.kd_k ?? "--"}</span>
          </div>
        </div>
      `;
    })
    .join("");

  // 6. Reversal Radar (merges Overview indices + Watchlist stocks!)
  renderReversalRadar();
}

function renderReversalRadar() {
  const el = document.getElementById("reversalRadarGrid");
  if (!el) return;
  const base = (state.overview && state.overview.reversals_radar) || [];
  const combined = [...base];
  const seen = new Set(base.map((r) => `${r.symbol}|${r.signal_name}`));

  for (const w of state.watchlist || []) {
    if (w.error || !w.reversals?.length) continue;
    for (const sig of w.reversals) {
      const key = `${w.symbol}|${sig.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push({
        symbol: w.symbol,
        name: w.name,
        market: w.market,
        price: w.price,
        change_pct: w.change_pct,
        ai_score: w.ai?.score ?? 50,
        type: sig.type,
        strength: sig.strength,
        signal_name: sig.name,
        detail: sig.detail,
      });
    }
  }

  combined.sort((a, b) => (a.strength === "strong" ? 0 : 1) - (b.strength === "strong" ? 0 : 1) || Math.abs(b.change_pct || 0) - Math.abs(a.change_pct || 0));

  el.innerHTML = combined.length
    ? combined
        .slice(0, 18)
        .map((r) => {
          const rCls = r.type === "bullish" ? "bull" : r.type === "bearish" ? "bear" : "neut";
          const icon = r.type === "bullish" ? "▲ 多頭訊號" : r.type === "bearish" ? "▼ 空頭警戒" : "◆ 變盤警戒";
          return `
            <div class="radar-item ${rCls}" data-inspect-symbol="${escapeHtml(r.symbol)}">
              <div class="radar-head">
                <span class="radar-title">${escapeHtml(r.name)} <span class="muted" style="font-weight:500;font-size:11.5px">${escapeHtml(r.symbol)}</span></span>
                <span class="tag-chip ${rCls}">${icon}</span>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:12px">
                <strong>${escapeHtml(r.signal_name)}</strong>
                <span class="${chgClass(r.change_pct)} num">${fmtPrice(r.price)} (${fmtPct(r.change_pct)})</span>
              </div>
              <div class="radar-desc">${escapeHtml(r.detail)}</div>
            </div>
          `;
        })
        .join("")
    : '<div class="empty-hint">目前追蹤標的暫無極端多空反轉訊號，盤勢延續原有趨勢。</div>';
}

// ---------------------------------------------------------------------------
// TAB 2: Watchlist & Interactive Stock Technical Charts
// ---------------------------------------------------------------------------

async function loadWatchlist(force = false) {
  try {
    if (state.isCloudMode) {
      const syms = getCloudWatchlistSymbols();
      if (!syms.length) {
        state.watchlist = [];
        renderWatchlist();
        renderOverviewWatchlistBoard();
        renderReversalRadar();
        return;
      }
      const data = await apiGet(`/api/watchlist?force=${force ? 1 : 0}&symbols=${encodeURIComponent(syms.join(","))}`);
      state.watchlist = data.items || [];
    } else {
      const data = await apiGet(`/api/watchlist?force=${force ? 1 : 0}`);
      state.watchlist = data.items || [];
    }
    renderWatchlist();
    renderOverviewWatchlistBoard();
    renderReversalRadar();
  } catch (err) {
    if (!state.isCloudMode || state.apiBase) showToast(`自選股載入失敗：${err.message}`);
  }
}

function renderOverviewWatchlistBoard() {
  const board = document.getElementById("overviewWatchlistBoard");
  if (!board) return;
  const valid = (state.watchlist || []).filter((x) => !x.error && x.ai);
  const cntBadge = document.getElementById("overviewWlCount");
  if (!valid.length) {
    if (cntBadge) cntBadge.textContent = "共 0 檔";
    board.innerHTML = '<div class="empty-hint">尚無自選股，請至「個股技術與策略」新增追蹤標的。</div>';
    return;
  }
  const sorted = [...valid].sort((a, b) => (b.ai.score || 0) - (a.ai.score || 0));
  const shown = sorted.slice(0, 12);
  if (cntBadge) cntBadge.textContent = valid.length > 12 ? `前 12 / 共 ${valid.length} 檔` : `共 ${valid.length} 檔`;
  board.innerHTML = shown
    .map((item) => {
      const cls = chgClass(item.change_pct);
      const bp = item.ai.bull_pct ?? Math.round(item.ai.score);
      const rp = item.ai.bear_pct ?? (100 - bp);
      const cardTone = item.ai.score >= 58 ? "bull" : item.ai.score < 44 ? "bear" : "neut";
      const mainReason = (item.ai.score >= 50 ? item.ai.bull_reasons?.[0] : item.ai.bear_reasons?.[0]) || item.ai.stance;
      return `
        <div class="qa-card ${cardTone}" data-inspect-symbol="${escapeHtml(item.symbol)}">
          <div class="qa-top">
            <div style="min-width:0">
              <div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(item.name)}</div>
              <div class="muted" style="font-size:11px">${escapeHtml(item.symbol)} · ${item.market === "TW" ? "台股" : "美股"}</div>
            </div>
            <span class="qa-action-pill ${stanceBadgeClass(item.ai.stance_code)}">${escapeHtml(item.ai.action_short || item.ai.stance)}</span>
          </div>
          <div class="qa-price-row">
            <strong style="font-size:15px" data-live-price="${escapeHtml(item.symbol)}">${fmtPrice(item.price)}</strong>
            <span class="${cls}" style="font-size:12px;font-weight:700" data-live-chg="${escapeHtml(item.symbol)}">${fmtPct(item.change_pct)}</span>
          </div>
          <div class="tug-bar" style="height:5px">
            <div class="tug-bull" style="width:${bp}%"></div>
            <div class="tug-bear" style="width:${rp}%"></div>
          </div>
          <div class="qa-reason" title="${escapeHtml(mainReason)}">${escapeHtml(mainReason)}</div>
          <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-dim)">
            <span>支撐 ${fmtPrice(item.levels?.support_1)}</span>
            <span>目標 ${fmtPrice(item.strategies?.swing?.target)}</span>
            <span>停損 ${fmtPrice(item.strategies?.swing?.stop_loss)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderWatchlist() {
  const box = document.getElementById("watchlistItems");
  const filtered = state.watchlist.filter((x) =>
    state.watchlistFilter === "all" ? true : x.market === state.watchlistFilter
  );
  if (!filtered.length) {
    box.innerHTML = '<div class="empty-hint">此分類尚無追蹤個股，請於上方搜尋加入。</div>';
    return;
  }
  box.innerHTML = filtered
    .map((item) => {
      const active = item.symbol === state.currentSymbol ? "active" : "";
      const cls = chgClass(item.change_pct);
      const sCls = item.ai ? (item.ai.score >= 58 ? "bull" : item.ai.score < 44 ? "bear" : "neut") : "neut";
      const actionTxt = item.ai ? (item.ai.action_short || item.ai.stance) : "";
      return `
        <div class="wl-card wl-${sCls} ${active}" data-select-wl="${escapeHtml(item.symbol)}">
          <div class="wl-left">
            <div class="wl-name">${escapeHtml(item.name)}</div>
            <div class="wl-sub">
              <span>${escapeHtml(item.symbol)}</span>
              ${item.ai ? `<span class="tag-chip ${sCls}" style="margin:0;padding:0 6px">${escapeHtml(actionTxt)}</span>` : ""}
            </div>
          </div>
          <div class="wl-right">
            <div>
              <div class="wl-price" data-live-price="${escapeHtml(item.symbol)}">${item.error ? "無報價" : fmtPrice(item.price)}</div>
              <div class="wl-chg ${cls}" data-live-chg="${escapeHtml(item.symbol)}">${item.error ? "--" : fmtPct(item.change_pct)}</div>
            </div>
            <button class="wl-remove" title="從自選股移除" data-remove-wl="${escapeHtml(item.symbol)}">×</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function selectWatchlistSymbol(sym) {
  state.currentSymbol = sym;
  renderWatchlist();
  renderInstantStockHeaderPreview(sym);
  if (window.innerWidth <= 1120) scrollToStockHeader();
  loadStockDetail(sym);
}
window.selectWatchlistSymbol = selectWatchlistSymbol;

async function addWatchlistSymbol(sym, name = "") {
  try {
    showToast(`正在驗證並加入 ${sym}...`);
    if (state.isCloudMode) {
      const val = await apiPost("/api/watchlist/validate", { symbol: sym, name });
      const syms = getCloudWatchlistSymbols();
      if (!syms.includes(val.symbol)) {
        syms.unshift(val.symbol);
        saveCloudWatchlistSymbols(syms);
      }
      state.currentSymbol = val.symbol;
      if (state.currentStockData && state.currentStockData.symbol === val.symbol) {
        state.currentStockData.in_watchlist = true;
        renderStockHeader(state.currentStockData);
      }
      await loadWatchlist(false);
      loadStockDetail(val.symbol);
      showToast(`已成功加入 ${val.symbol} 至本機自選清單！`);
      return;
    }
    const res = await apiPost("/api/watchlist/add", { symbol: sym, name });
    state.watchlist = res.watchlist.items || [];
    state.currentSymbol = res.symbol;
    if (state.currentStockData && state.currentStockData.symbol === res.symbol) {
      state.currentStockData.in_watchlist = true;
      renderStockHeader(state.currentStockData);
    }
    renderWatchlist();
    renderOverviewWatchlistBoard();
    renderReversalRadar();
    loadStockDetail(res.symbol);
    showToast(`已成功加入 ${res.symbol} 至追蹤清單！`);
  } catch (err) {
    showToast(`加入失敗：${err.message}`, 3600);
  }
}

async function removeWatchlistSymbol(sym) {
  try {
    if (state.isCloudMode) {
      const syms = getCloudWatchlistSymbols().filter((s) => s !== sym);
      saveCloudWatchlistSymbols(syms);
      state.watchlist = state.watchlist.filter((x) => x.symbol !== sym);
      renderWatchlist();
      renderOverviewWatchlistBoard();
      renderReversalRadar();
      if (state.currentStockData && state.currentStockData.symbol === sym) {
        state.currentStockData.in_watchlist = false;
        renderStockHeader(state.currentStockData);
      }
      showToast(`已從自選股移除 ${sym}`);
      return;
    }
    const res = await apiPost("/api/watchlist/remove", { symbol: sym });
    state.watchlist = res.watchlist.items || [];
    renderWatchlist();
    renderOverviewWatchlistBoard();
    renderReversalRadar();
    if (state.currentStockData && state.currentStockData.symbol === sym) {
      state.currentStockData.in_watchlist = false;
      renderStockHeader(state.currentStockData);
    }
    showToast(`已從自選股移除 ${sym}`);
  } catch (err) {
    showToast(`移除失敗：${err.message}`);
  }
}
window.removeWatchlistSymbol = removeWatchlistSymbol;

async function loadStockDetail(symbol, force = false, silent = false) {
  const reqId = ++state.stockReqId;
  if (state.stockAbort) state.stockAbort.abort();
  const controller = new AbortController();
  state.stockAbort = controller;

  const hdr = document.getElementById("stockHeaderCard");
  const stage = document.getElementById("chartStage");
  const isSameSymbol = state.currentStockData && state.currentStockData.symbol === symbol;
  if (!silent && !isSameSymbol) {
    if (stage) stage.classList.add("stage-loading");
    renderInstantStockHeaderPreview(symbol);
  }
  try {
    const url = `/api/stock?symbol=${encodeURIComponent(symbol)}&range=${state.currentRange}&interval=${state.currentInterval}&force=${force ? 1 : 0}`;
    const data = await apiGet(url, { signal: controller.signal });
    if (reqId !== state.stockReqId) return;
    if (state.isCloudMode) {
      data.in_watchlist = getCloudWatchlistSymbols().includes(data.symbol);
    }
    state.currentStockData = data;
    state.currentSymbol = data.symbol;
    renderWatchlist();
    renderStockDetail(data, silent && isSameSymbol);
  } catch (err) {
    if (err.name === "AbortError" || reqId !== state.stockReqId) return;
    if (!silent) hdr.innerHTML = `<div class="skeleton-box" style="color:#f43f5e">${escapeHtml(err.message)}</div>`;
  } finally {
    if (reqId === state.stockReqId && stage) {
      stage.classList.remove("stage-loading");
    }
  }
}

function renderOrderBookHtml(ob, quoteTime = "") {
  if (!ob || (!ob.bids?.length && !ob.asks?.length)) return "";
  const bids = (ob.bids || [])
    .map(
      (lv, idx) => `
      <div class="ob-row bid">
        <span class="muted">買${idx + 1}</span>
        <strong class="up">${fmtPrice(lv.price)}</strong>
        <span>${Number(lv.vol || 0).toLocaleString()} 張</span>
      </div>`
    )
    .join("");
  const asks = (ob.asks || [])
    .map(
      (lv, idx) => `
      <div class="ob-row ask">
        <span class="muted">賣${idx + 1}</span>
        <strong class="down">${fmtPrice(lv.price)}</strong>
        <span>${Number(lv.vol || 0).toLocaleString()} 張</span>
      </div>`
    )
    .join("");
  return `
    <div class="orderbook-box" id="liveOrderBook">
      <div class="orderbook-title">
        <span>📋 台股證交所官方最佳五檔委買／委賣</span>
        <span>撮合時間 ${escapeHtml(quoteTime || "--")}</span>
      </div>
      <div class="orderbook-grid">
        <div class="ob-col">${bids}</div>
        <div class="ob-col">${asks}</div>
      </div>
    </div>
  `;
}

function renderStockHeader(d) {
  const cls = chgClass(d.change_pct);
  const wlBtn = d.in_watchlist
    ? `<button class="btn-ghost btn-sm" data-remove-wl="${escapeHtml(d.symbol)}">★ 已追蹤 (移除)</button>`
    : `<button class="btn-primary btn-sm" data-add-wl-sym="${escapeHtml(d.symbol)}" data-add-wl-name="${escapeHtml(d.name)}">☆ 加入自選股</button>`;

  const liveMeta = d.live || {};
  const sessionTag = liveMeta.session
    ? `<span class="live-session-tag" id="activeLiveSession">● ${escapeHtml(liveMeta.session)} ${escapeHtml(liveMeta.quote_time || "")}</span>`
    : "";

  document.getElementById("stockHeaderCard").innerHTML = `
    <div class="stock-header-inner">
      <div class="stock-title-block">
        <h2>
          ${escapeHtml(d.name)}
          <span class="muted" style="font-size:15px;font-weight:600">${escapeHtml(d.symbol)}</span>
          <span class="pill-badge ${stanceBadgeClass(d.ai.stance_code)}">AI ${d.ai.score} 分 · ${escapeHtml(d.ai.stance)}</span>
          ${sessionTag}
        </h2>
        <div class="muted" style="font-size:12px;margin-top:3px">
          市場：${d.market === "TW" ? "🇹🇼 台股" : d.market === "US" ? "🇺🇸 美股" : "🌐 全球指數/宏觀"} · 產業：${escapeHtml(d.sector)} ·
          5日 ${fmtPct(d.returns.d5)} · 20日 ${fmtPct(d.returns.d20)} · 60日 ${fmtPct(d.returns.d60)}
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
        <div style="text-align:right">
          <div class="stock-price-big ${cls}" id="activeStockPrice" data-live-price="${escapeHtml(d.symbol)}">${fmtPrice(d.price)} <span style="font-size:13px;font-weight:500">${escapeHtml(d.currency)}</span></div>
          <div class="${cls}" id="activeStockChange" style="font-weight:700;font-size:13.5px" data-live-chg-detail="${escapeHtml(d.symbol)}">
            ${d.change >= 0 ? "+" : ""}${fmtNum(d.change, 2)} (${fmtPct(d.change_pct)})
          </div>
        </div>
        ${wlBtn}
      </div>
    </div>
    <div id="orderBookMount">${renderOrderBookHtml(liveMeta.orderbook, liveMeta.quote_time)}</div>
  `;
}

function renderStockVerdictBanner(d) {
  const el = document.getElementById("stockVerdictBanner");
  if (!el) return;
  const ai = d.ai || {};
  const bp = ai.bull_pct ?? Math.round(ai.score || 50);
  const rp = ai.bear_pct ?? (100 - bp);
  const tone = ai.score >= 58 ? "bull" : ai.score < 44 ? "bear" : "";
  el.className = `card stock-verdict-banner ${tone}`;

  const bullLis = (ai.bull_reasons || ["等待多方表態"])
    .map((x) => `<li>${escapeHtml(x)}</li>`)
    .join("");
  const bearLis = (ai.bear_reasons || ["留意上方壓力"])
    .map((x) => `<li>${escapeHtml(x)}</li>`)
    .join("");

  const st = d.strategies || {};
  const lv = d.levels || {};

  el.innerHTML = `
    <div class="sv-grid">
      <div class="sv-main">
        <div>
          <div class="muted" style="font-size:11.5px;margin-bottom:5px">🎯 個股多空即時操作結論</div>
          <div class="sv-signal-row">
            <span class="sv-big-badge ${stanceBadgeClass(ai.stance_code)}">${escapeHtml(ai.action_short || ai.stance)}</span>
            <span class="pill-badge">AI ${ai.score} 分 · ${escapeHtml(ai.stance)}</span>
          </div>
        </div>
        <div class="tug-meter" style="margin:8px 0">
          <div class="tug-labels">
            <span class="up">▲ 多方力道 ${bp}%</span>
            <span class="down">空方壓力 ${rp}% ▼</span>
          </div>
          <div class="tug-bar">
            <div class="tug-bull" style="width:${bp}%"></div>
            <div class="tug-bear" style="width:${rp}%"></div>
          </div>
        </div>
        <div class="sv-summary">${escapeHtml(ai.action_detail || "")}</div>
      </div>

      <div class="sv-reasons">
        <div class="sv-reason-col">
          <h4 class="up">✅ 看多支撐理由</h4>
          <ul class="sv-reason-list bull">${bullLis}</ul>
        </div>
        <div class="sv-reason-col">
          <h4 class="down">⚠️ 偏空風險提醒</h4>
          <ul class="sv-reason-list bear">${bearLis}</ul>
        </div>
      </div>

      <div class="sv-levels-panel">
        <div class="sv-key-prices">
          <div class="sv-kp"><small>參考支撐</small><strong>${lv.support_1 ?? "--"}</strong></div>
          <div class="sv-kp"><small>波段目標</small><strong class="up">${st.swing?.target ?? "--"}</strong></div>
          <div class="sv-kp"><small>防守停損</small><strong class="down">${st.swing?.stop_loss ?? "--"}</strong></div>
        </div>
        <div class="sv-horizons">
          <div class="sv-h-row"><span class="muted">短線</span><strong>${escapeHtml(st.short?.action || "--")}</strong></div>
          <div class="sv-h-row"><span class="muted">波段</span><strong>${escapeHtml(st.swing?.action || "--")}</strong></div>
          <div class="sv-h-row"><span class="muted">長線</span><strong>${escapeHtml(st.long?.action || "--")}</strong></div>
        </div>
      </div>
    </div>
  `;
}

function renderStockReversalAndFactors(d) {
  const mount = document.getElementById("stockReversalAndFactors");
  if (!mount || !d || !d.ai) return;
  const f = d.ai.factors;
  const cols = getColors();
  const factorsHtml = [
    ["趨勢排列 (25%)", f.trend],
    ["動能擺盪 MACD/KD/RSI (25%)", f.momentum],
    ["布林通道與反轉型態 (15%)", f.bollinger],
    ["成交量與法人籌碼 (20%)", f.volume_chips],
    ["風險報酬結構 (15%)", f.risk_reward],
  ]
    .map(([lbl, val]) => {
      const c = val >= 60 ? cols.up : val < 44 ? cols.down : "#f59e0b";
      return `
        <div class="pillar-row" style="margin-bottom:7px">
          <div class="pillar-head"><span class="muted">${lbl}</span><strong style="color:${c}">${val}</strong></div>
          <div class="bar-track"><div class="bar-fill" style="width:${val}%;background:${c}"></div></div>
        </div>
      `;
    })
    .join("");

  const revHtml = (d.reversals || []).length
    ? d.reversals
        .map((r) => {
          const cls = r.type === "bullish" ? "bull" : r.type === "bearish" ? "bear" : "neut";
          return `
            <div class="radar-item ${cls}" style="margin-bottom:7px;cursor:default">
              <div style="display:flex;justify-content:space-between">
                <strong>${escapeHtml(r.name)}</strong>
                <span class="tag-chip ${cls}" style="margin:0">${r.type === "bullish" ? "偏多反轉" : r.type === "bearish" ? "偏空警戒" : "變盤提醒"}</span>
              </div>
              <div class="radar-desc">${escapeHtml(r.detail)}</div>
            </div>
          `;
        })
        .join("")
    : '<div class="muted" style="font-size:12.5px;margin-bottom:10px">目前無極端反轉訊號，以既有均線與布林趨勢為主。</div>';

  mount.innerHTML = `
    <div style="margin-bottom:12px">${revHtml}</div>
    ${factorsHtml}
  `;
}

function renderStockDetail(d, keepExistingCharts = false) {
  renderStockHeader(d);
  renderStockVerdictBanner(d);
  if (!keepExistingCharts || !state.mainChart) {
    renderStockCharts(d);
  }

  // Metrics & Chips snapshot
  const ind = d.indicators;
  const lv = d.levels;
  const chips = d.chips;

  const chipTile = chips
    ? `
      <div class="metric-tile">
        <div class="metric-label">外資當日買賣超</div>
        <div class="metric-val ${chgClass(chips.foreign_lots)}">${chips.foreign_lots >= 0 ? "+" : ""}${fmtNum(chips.foreign_lots, 0)} 張</div>
        <div class="metric-sub">投信 ${chips.trust_lots >= 0 ? "+" : ""}${fmtNum(chips.trust_lots, 0)} 張</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">三大法人合計</div>
        <div class="metric-val ${chgClass(chips.total_lots)}">${chips.total_lots >= 0 ? "+" : ""}${fmtNum(chips.total_lots, 0)} 張</div>
        <div class="metric-sub">自營商 ${chips.dealer_lots >= 0 ? "+" : ""}${fmtNum(chips.dealer_lots, 0)} 張</div>
      </div>
    `
    : `
      <div class="metric-tile">
        <div class="metric-label">OBV 能量潮方向</div>
        <div class="metric-val ${ind.obv_trend === "up" ? "up" : ind.obv_trend === "down" ? "down" : ""}">
          ${ind.obv_trend === "up" ? "↗ 資金累積" : ind.obv_trend === "down" ? "↘ 資金流出" : "→ 橫盤整理"}
        </div>
        <div class="metric-sub">美股主力籌碼代理</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">52週高 / 低</div>
        <div class="metric-val" style="font-size:13px">${fmtPrice(d.fifty_two_week_high)} / ${fmtPrice(d.fifty_two_week_low)}</div>
        <div class="metric-sub">ATR波動度 ${ind.atr_pct ?? "--"}%</div>
      </div>
    `;

  document.getElementById("stockMetricsGrid").innerHTML = `
    <div class="metric-tile">
      <div class="metric-label">布林通道 %B / 帶寬</div>
      <div class="metric-val">${ind.bb_pct_b ?? "--"}%</div>
      <div class="metric-sub">上 ${ind.bb_upper ?? "-"} / 下 ${ind.bb_lower ?? "-"} (寬 ${ind.bb_bandwidth ?? "-"}%)</div>
    </div>
    <div class="metric-tile">
      <div class="metric-label">MACD (DIF / DEA)</div>
      <div class="metric-val ${(ind.macd_hist || 0) >= 0 ? "up" : "down"}">${ind.macd_dif ?? "--"} / ${ind.macd_dea ?? "--"}</div>
      <div class="metric-sub">柱狀體 ${ind.macd_hist ?? "--"}</div>
    </div>
    <div class="metric-tile">
      <div class="metric-label">KD (9,3,3) / RSI (14)</div>
      <div class="metric-val">K${ind.kd_k ?? "-"} D${ind.kd_d ?? "-"}</div>
      <div class="metric-sub">RSI14：${ind.rsi14 ?? "--"}</div>
    </div>
    <div class="metric-tile">
      <div class="metric-label">成交量比 (vs 20日均量)</div>
      <div class="metric-val ${(ind.vol_ratio || 1) >= 1.3 ? "up" : ""}">${ind.vol_ratio ?? "--"}x</div>
      <div class="metric-sub">今日量 ${Number(d.volume || 0).toLocaleString()}</div>
    </div>
    <div class="metric-tile">
      <div class="metric-label">支撐 / 壓力價位</div>
      <div class="metric-val" style="font-size:13.5px">${lv.support_1} / ${lv.resistance_1}</div>
      <div class="metric-sub">強支撐 ${lv.support_2} · 強壓 ${lv.resistance_2}</div>
    </div>
    <div class="metric-tile">
      <div class="metric-label">均線 MA20 / MA60</div>
      <div class="metric-val" style="font-size:13.5px">${ind.ma20 ?? "-"} / ${ind.ma60 ?? "-"}</div>
      <div class="metric-sub">MA5：${ind.ma5 ?? "-"}</div>
    </div>
    ${chipTile}
    <div class="metric-tile">
      <div class="metric-label">波段報酬 (20日 / 60日)</div>
      <div class="metric-val ${chgClass(d.returns?.d20)}" style="font-size:13.5px">${fmtPct(d.returns?.d20)} / ${fmtPct(d.returns?.d60)}</div>
      <div class="metric-sub">近 5 日 ${fmtPct(d.returns?.d5)} · ATR ${ind.atr_pct ?? "--"}%</div>
    </div>
  `;

  // Reversals & 5-Factor Breakdown
  renderStockReversalAndFactors(d);

  // 3-Horizon Strategies
  const st = d.strategies;
  document.getElementById("stockStrategiesGrid").innerHTML = ["short", "swing", "long"]
    .map((k) => {
      const s = st[k];
      return `
        <div class="strategy-card">
          <div class="strategy-top">
            <span class="strategy-horizon">${escapeHtml(s.horizon)}</span>
            <span class="tag-chip ${s.bias === "bullish" ? "bull" : s.bias === "bearish" ? "bear" : "neut"}">${escapeHtml(s.action)}</span>
          </div>
          <div class="strategy-levels">
            <div><span>參考進場區</span><strong>${escapeHtml(s.entry_zone)}</strong></div>
            <div><span>目標價位</span><strong class="up">${escapeHtml(s.target)}</strong></div>
            <div><span>防守停損價</span><strong class="down">${escapeHtml(s.stop_loss)}</strong></div>
            <div><span>預期風報比</span><strong>${escapeHtml(s.rr)}</strong></div>
          </div>
          <div class="strategy-note">${escapeHtml(s.note)}</div>
        </div>
      `;
    })
    .join("");

  // Stock News (Full-width responsive grid)
  const nItems = (d.news && d.news.items) || [];
  document.getElementById("stockNewsList").innerHTML = nItems.length
    ? nItems
        .map((n) => {
          const sLbl = n.sentiment === "bullish" ? "偏多訊號" : n.sentiment === "bearish" ? "偏空警戒" : "中性資訊";
          const sCls = n.sentiment === "bullish" ? "bull" : n.sentiment === "bearish" ? "bear" : "neut";
          return `
            <a class="news-card" href="${escapeHtml(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">
              <div class="news-title">${escapeHtml(n.title)}</div>
              <div class="news-meta">
                <span>${escapeHtml(n.source)} · ${escapeHtml(n.published_rel)}</span>
                <span class="tag-chip ${sCls}" style="margin:0">${sLbl}</span>
              </div>
            </a>
          `;
        })
        .join("")
    : '<div class="empty-hint">近期暫無此標的相關新聞。</div>';
}

// ---------------------------------------------------------------------------
// TradingView Lightweight Charts (Candlestick + BB + MA + Reversal Markers + Subchart)
// ---------------------------------------------------------------------------

function destroyCharts() {
  if (state.resizeObserver) {
    state.resizeObserver.disconnect();
    state.resizeObserver = null;
  }
  if (state.mainChart) {
    state.mainChart.remove();
    state.mainChart = null;
    state.candleSeries = null;
  }
  if (state.subChart) {
    state.subChart.remove();
    state.subChart = null;
  }
}

function resizeCharts() {
  const mc = document.getElementById("mainChartContainer");
  const sc = document.getElementById("subChartContainer");
  if (state.mainChart && mc && mc.clientWidth > 0) {
    const opts = { width: mc.clientWidth };
    if (mc.clientHeight > 0) opts.height = mc.clientHeight;
    state.mainChart.applyOptions(opts);
  }
  if (state.subChart && sc && sc.clientWidth > 0) {
    const opts = { width: sc.clientWidth };
    if (sc.clientHeight > 0) opts.height = sc.clientHeight;
    state.subChart.applyOptions(opts);
  }
}

function renderStockCharts(d) {
  destroyCharts();
  const series = d.series || [];
  if (!series.length || typeof LightweightCharts === "undefined") return;

  const mainEl = document.getElementById("mainChartContainer");
  const subEl = document.getElementById("subChartContainer");
  mainEl.innerHTML = "";
  subEl.innerHTML = "";

  const cols = getColors();
  const baseOpts = {
    layout: { background: { color: cols.bg }, textColor: cols.text, fontFamily: "Inter, Noto Sans TC, sans-serif" },
    grid: { vertLines: { color: cols.grid }, horzLines: { color: cols.grid } },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: { borderColor: "rgba(148,163,184,0.18)" },
    timeScale: { borderColor: "rgba(148,163,184,0.18)", timeVisible: false, rightOffset: 7, fixLeftEdge: true },
  };

  // Main chart
  const mainChart = LightweightCharts.createChart(mainEl, {
    ...baseOpts,
    width: mainEl.clientWidth || 800,
    height: mainEl.clientHeight || 390,
  });

  const candleSeries = mainChart.addCandlestickSeries({
    upColor: cols.up,
    downColor: cols.down,
    borderUpColor: cols.up,
    borderDownColor: cols.down,
    wickUpColor: cols.up,
    wickDownColor: cols.down,
  });

  candleSeries.setData(
    series.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }))
  );

  // Volume histogram overlay at bottom 18%
  const volSeries = mainChart.addHistogramSeries({
    priceFormat: { type: "volume" },
    priceScaleId: "vol",
  });
  mainChart.priceScale("vol").applyOptions({
    scaleMargins: { top: 0.82, bottom: 0 },
  });
  volSeries.setData(
    series.map((b) => ({
      time: b.time,
      value: b.volume,
      color: b.close >= b.open ? cols.upSoft : cols.downSoft,
    }))
  );

  const showBB = document.getElementById("chkBB").checked;
  const showMA = document.getElementById("chkMA").checked;
  const showLevels = document.getElementById("chkLevels").checked;
  const showMarkers = document.getElementById("chkMarkers").checked;

  // Bollinger Bands
  if (showBB) {
    const bbU = mainChart.addLineSeries({ color: "rgba(148,163,184,0.65)", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    const bbL = mainChart.addLineSeries({ color: "rgba(148,163,184,0.65)", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
    bbU.setData(series.filter((b) => b.bb_upper != null).map((b) => ({ time: b.time, value: b.bb_upper })));
    bbL.setData(series.filter((b) => b.bb_lower != null).map((b) => ({ time: b.time, value: b.bb_lower })));
  }

  // Moving Averages
  if (showMA) {
    const sMa5 = mainChart.addLineSeries({ color: "#f59e0b", lineWidth: 1.4, priceLineVisible: false, lastValueVisible: false });
    const sMa20 = mainChart.addLineSeries({ color: "#38bdf8", lineWidth: 1.8, priceLineVisible: false, lastValueVisible: false });
    const sMa60 = mainChart.addLineSeries({ color: "#a78bfa", lineWidth: 1.6, priceLineVisible: false, lastValueVisible: false });
    sMa5.setData(series.filter((b) => b.ma5 != null).map((b) => ({ time: b.time, value: b.ma5 })));
    sMa20.setData(series.filter((b) => b.ma20 != null).map((b) => ({ time: b.time, value: b.ma20 })));
    sMa60.setData(series.filter((b) => b.ma60 != null).map((b) => ({ time: b.time, value: b.ma60 })));
  }

  // Support / Resistance horizontal price lines
  if (showLevels && d.levels) {
    candleSeries.createPriceLine({
      price: d.levels.resistance_1,
      color: cols.up,
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: "壓力",
    });
    candleSeries.createPriceLine({
      price: d.levels.support_1,
      color: cols.down,
      lineWidth: 1,
      lineStyle: 2,
      axisLabelVisible: true,
      title: "支撐",
    });
  }

  // Bull/Bear Reversal Markers
  if (showMarkers && (d.markers || []).length) {
    candleSeries.setMarkers(
      d.markers.map((m) => ({
        time: m.time,
        position: m.type === "bullish" ? "belowBar" : "aboveBar",
        color: m.type === "bullish" ? cols.up : cols.down,
        shape: m.type === "bullish" ? "arrowUp" : "arrowDown",
        text: m.text,
      }))
    );
  }

  // Sub-chart (MACD / KD / RSI)
  const subChart = LightweightCharts.createChart(subEl, {
    ...baseOpts,
    width: subEl.clientWidth || 800,
    height: subEl.clientHeight || 170,
  });

  const subMode = state.currentSubIndicator;
  const subInfo = document.getElementById("subChartInfo");

  if (subMode === "macd") {
    subInfo.textContent = "DIF (藍) / DEA (橘) / 柱狀動能";
    const histSeries = subChart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
    histSeries.setData(
      series
        .filter((b) => b.hist != null)
        .map((b) => ({ time: b.time, value: b.hist, color: b.hist >= 0 ? cols.upSoft : cols.downSoft }))
    );
    const difSeries = subChart.addLineSeries({ color: "#38bdf8", lineWidth: 1.6, priceLineVisible: false });
    const deaSeries = subChart.addLineSeries({ color: "#f59e0b", lineWidth: 1.5, priceLineVisible: false });
    difSeries.setData(series.filter((b) => b.dif != null).map((b) => ({ time: b.time, value: b.dif })));
    deaSeries.setData(series.filter((b) => b.dea != null).map((b) => ({ time: b.time, value: b.dea })));
  } else if (subMode === "kd") {
    subInfo.textContent = "K值 (藍) / D值 (橘)｜超買 80 / 超賣 20";
    const kSeries = subChart.addLineSeries({ color: "#38bdf8", lineWidth: 1.8, priceLineVisible: false });
    const dSeries = subChart.addLineSeries({ color: "#f59e0b", lineWidth: 1.6, priceLineVisible: false });
    kSeries.setData(series.filter((b) => b.k != null).map((b) => ({ time: b.time, value: b.k })));
    dSeries.setData(series.filter((b) => b.d != null).map((b) => ({ time: b.time, value: b.d })));
    kSeries.createPriceLine({ price: 80, color: cols.upLine, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "80" });
    kSeries.createPriceLine({ price: 20, color: cols.downLine, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "20" });
  } else {
    subInfo.textContent = "RSI(14) (紫)｜過熱 70 / 超賣 30";
    const rSeries = subChart.addLineSeries({ color: "#a78bfa", lineWidth: 1.8, priceLineVisible: false });
    rSeries.setData(series.filter((b) => b.rsi != null).map((b) => ({ time: b.time, value: b.rsi })));
    rSeries.createPriceLine({ price: 70, color: cols.upLine, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "70" });
    rSeries.createPriceLine({ price: 30, color: cols.downLine, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "30" });
  }

  // Sync visible logical range between main & sub chart
  let syncing = false;
  mainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (syncing || !range) return;
    syncing = true;
    try { subChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
    syncing = false;
  });
  subChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
    if (syncing || !range) return;
    syncing = true;
    try { mainChart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
    syncing = false;
  });

  mainChart.timeScale().fitContent();
  subChart.timeScale().fitContent();

  state.mainChart = mainChart;
  state.candleSeries = candleSeries;
  state.subChart = subChart;

  let lastObservedW = mainEl.clientWidth;
  let lastObservedH = mainEl.clientHeight;
  state.resizeObserver = new ResizeObserver(() => {
    const w = mainEl.clientWidth;
    const h = mainEl.clientHeight;
    if (w > 0 && (Math.abs(w - lastObservedW) >= 4 || Math.abs(h - lastObservedH) >= 4)) {
      lastObservedW = w;
      lastObservedH = h;
      resizeCharts();
    }
  });
  state.resizeObserver.observe(mainEl);
}

// ---------------------------------------------------------------------------
// TAB 3: AI Screener
// ---------------------------------------------------------------------------

function renderScreenerTable() {
  const tbody = document.getElementById("screenerTbody");
  if (!tbody) return;
  const items = state.screenerItems || [];
  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-hint">目前此濾網條件無符合標的，請切換其他策略濾網。</td></tr>`;
    return;
  }

  const cols = getColors();
  const factorNames = ["趨勢", "動能", "布林", "籌碼", "風報"];
  tbody.innerHTML = items
    .map((it) => {
      const cls = chgClass(it.change_pct);
      const f = it.ai.factors;
      const bars = [f.trend, f.momentum, f.bollinger, f.volume_chips, f.risk_reward]
        .map((val, idx) => {
          const h = Math.max(4, Math.round((val / 100) * 24));
          const c = val >= 60 ? cols.up : val < 44 ? cols.down : "#f59e0b";
          return `<div class="mf-bar" style="height:${h}px;background:${c}" title="${factorNames[idx]}：${val}分"></div>`;
        })
        .join("");

      const tagsHtml = (it.ai.tags || [])
        .map((t) => {
          const isBear = t.includes("空") || t.includes("死") || t.includes("調節") || t.includes("頂");
          const isBull = t.includes("多") || t.includes("金") || t.includes("大買") || t.includes("反彈") || t.includes("底");
          return `<span class="tag-chip ${isBear ? "bear" : isBull ? "bull" : "neut"}">${escapeHtml(t)}</span>`;
        })
        .join("");

      return `
        <tr class="clickable-row" data-inspect-symbol="${escapeHtml(it.symbol)}" title="點擊檢視 ${escapeHtml(it.name)} 技術與策略">
          <td class="stock-link-cell">
            <div class="stock-link-title">${escapeHtml(it.name)} <span class="link-arrow">↗</span></div>
            <div class="muted" style="font-size:11.5px">${escapeHtml(it.symbol)} · ${escapeHtml(it.sector)}</div>
          </td>
          <td class="num">
            <div style="font-weight:700">${fmtPrice(it.price)}</div>
            <div class="${cls}" style="font-size:12px;font-weight:600">${fmtPct(it.change_pct)}</div>
          </td>
          <td>
            <span class="pill-badge ${stanceBadgeClass(it.ai.stance_code)}">${it.ai.score}</span>
            <div class="muted" style="font-size:11px;margin-top:2px">${escapeHtml(it.ai.stance)}</div>
          </td>
          <td><div class="mini-factors">${bars}</div></td>
          <td class="num" style="font-size:12px">
            <div>RSI ${it.indicators.rsi14 ?? "--"} · %B ${it.indicators.bb_pct_b ?? "--"}%</div>
            <div class="muted">K${it.indicators.kd_k ?? "-"} / D${it.indicators.kd_d ?? "-"} · 量比 ${it.indicators.vol_ratio ?? "-"}x</div>
          </td>
          <td style="max-width:230px">${tagsHtml || '<span class="muted">-</span>'}</td>
          <td style="font-size:12px;max-width:170px">
            <div style="font-weight:600">${escapeHtml(it.strategies.swing.action)}</div>
            <div class="muted">目標 ${it.strategies.swing.target} / 停損 ${it.strategies.swing.stop_loss}</div>
          </td>
          <td>
            <button class="btn-ghost btn-sm" data-inspect-symbol="${escapeHtml(it.symbol)}">圖表策略 →</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function loadScreener(force = false) {
  const reqId = ++state.screenerReqId;
  if (state.screenerAbort) state.screenerAbort.abort();
  const controller = new AbortController();
  state.screenerAbort = controller;

  const tbody = document.getElementById("screenerTbody");
  tbody.innerHTML = `<tr><td colspan="8" class="empty-hint">AI 多因子模型正在即時掃描台美股標的...</td></tr>`;
  try {
    const extraSyms = state.isCloudMode ? `&symbols=${encodeURIComponent(getCloudWatchlistSymbols().join(","))}` : "";
    const data = await apiGet(
      `/api/screener?market=${state.screenerMarket}&preset=${state.screenerPreset}&force=${force ? 1 : 0}${extraSyms}`,
      { signal: controller.signal }
    );
    if (reqId !== state.screenerReqId) return;
    state.screenerLoaded = true;
    state.screenerItems = data.items || [];
    document.getElementById("screenerStatus").textContent =
      `共即時掃描 ${data.total_scanned} 檔台美股主流與自選標的，符合條件 ${data.items.length} 檔（點擊任一標的名稱或列即可跳轉至個股技術與策略）`;
    renderScreenerTable();
  } catch (err) {
    if (err.name === "AbortError" || reqId !== state.screenerReqId) return;
    tbody.innerHTML = `<tr><td colspan="8" class="empty-hint" style="color:#f43f5e">${escapeHtml(err.message)}</td></tr>`;
  }
}

// ---------------------------------------------------------------------------
// TAB 4: Chips & Sector Fund Flows
// ---------------------------------------------------------------------------

function renderChipsTab(ov) {
  const chips = ov.chips || {};
  const inst = chips.institutional || {};
  const marg = chips.margin || {};
  const cols = getColors();

  document.getElementById("twInstDate").textContent = inst.date
    ? `TWSE 官方統計日期：${inst.date.slice(0, 4)}-${inst.date.slice(4, 6)}-${inst.date.slice(6, 8)}（單位：新台幣億元）`
    : "TWSE 籌碼統計";

  const barItems = [
    ["外資及陸資", inst.foreign_bn || 0],
    ["投信", inst.trust_bn || 0],
    ["自營商(自行)", inst.dealer_self_bn || 0],
    ["自營商(避險)", inst.dealer_hedge_bn || 0],
    ["三大法人合計", inst.total_bn || 0],
  ];
  const maxAbs = Math.max(10, ...barItems.map((x) => Math.abs(x[1])));

  document.getElementById("twInstBody").innerHTML = `
    ${barItems
      .map(([lbl, val]) => {
        const pct = Math.min(100, (Math.abs(val) / maxAbs) * 100);
        const c = val >= 0 ? cols.up : cols.down;
        return `
          <div class="inst-bar-row">
            <span style="font-weight:${lbl.includes("合計") ? "700" : "500"}">${lbl}</span>
            <div class="inst-track"><div class="inst-fill" style="width:${pct}%;background:${c}"></div></div>
            <strong class="num" style="text-align:right;color:${c}">${val >= 0 ? "+" : ""}${fmtNum(val, 2)} 億</strong>
          </div>
        `;
      })
      .join("")}
    <div class="callout-box">💡 <strong>籌碼判讀：</strong>${escapeHtml(inst.interpretation || "暫無資料")}</div>
  `;

  document.getElementById("twMarginBody").innerHTML = `
    <div class="metrics-grid" style="grid-template-columns:repeat(2,1fr)">
      <div class="metric-tile">
        <div class="metric-label">大盤融資餘額</div>
        <div class="metric-val">${fmtNum(marg.margin_balance_bn, 2)} 億</div>
        <div class="metric-sub ${chgClass(marg.margin_change_bn)}">日增減 ${marg.margin_change_bn >= 0 ? "+" : ""}${fmtNum(marg.margin_change_bn, 2)} 億</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">融資張數日變動</div>
        <div class="metric-val ${chgClass(marg.margin_lots_change)}">${marg.margin_lots_change >= 0 ? "+" : ""}${Number(marg.margin_lots_change || 0).toLocaleString()} 張</div>
        <div class="metric-sub">總餘額 ${Number(marg.margin_lots || 0).toLocaleString()} 張</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">融券張數餘額</div>
        <div class="metric-val">${Number(marg.short_lots || 0).toLocaleString()} 張</div>
        <div class="metric-sub">日增減 ${marg.short_lots_change >= 0 ? "+" : ""}${Number(marg.short_lots_change || 0).toLocaleString()} 張</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">整體券資比</div>
        <div class="metric-val">${fmtNum(marg.short_to_margin_pct, 2)}%</div>
        <div class="metric-sub">軋空力道參考</div>
      </div>
    </div>
    <div class="callout-box">⚖️ <strong>融資診斷：</strong>${escapeHtml(marg.interpretation || "暫無資料")}</div>
  `;

  renderChipRankingTable(chips.rankings || {});

  // Fund Flows Heatmap
  const ff = ov.fund_flows || {};
  document.getElementById("flowSummaryText").textContent = ff.summary || "";
  const badge = document.getElementById("flowRegimeBadge");
  badge.textContent = `${ff.regime || "--"}（5日差 ${ff.risk_spread >= 0 ? "+" : ""}${ff.risk_spread ?? 0}%）`;
  badge.className = `pill-badge ${ff.regime_code === "risk_on" ? "badge-bull" : ff.regime_code === "risk_off" ? "badge-bear" : "badge-neut"}`;

  document.getElementById("flowHeatmapGrid").innerHTML = (ff.sectors || [])
    .map((s) => {
      const intensity = Math.min(0.42, 0.08 + Math.abs(s.ret_5d) * 0.055);
      const isUp = s.ret_5d >= 0;
      const bgRgb = isUp
        ? state.colorMode === "tw" ? "244,63,94" : "16,185,129"
        : state.colorMode === "tw" ? "16,185,129" : "244,63,94";
      return `
        <div class="heat-tile" style="background:rgba(${bgRgb},${intensity.toFixed(2)});border-color:rgba(${bgRgb},0.35)"
             data-inspect-symbol="${escapeHtml(s.symbol)}">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <span class="heat-sym">${escapeHtml(s.symbol)}</span>
            <span class="tag-chip" style="margin:0;background:rgba(11,15,25,0.5)">${escapeHtml(s.group)}</span>
          </div>
          <div class="heat-name">${escapeHtml(s.name)}</div>
          <div class="heat-ret ${chgClass(s.ret_5d)}">5日 ${fmtPct(s.ret_5d)}</div>
          <div class="heat-sub">
            <span class="${chgClass(s.change_pct)}">今日 ${fmtPct(s.change_pct)}</span>
            <span>20日 ${fmtPct(s.ret_20d)}</span>
            <span>量 ${s.vol_ratio}x</span>
          </div>
        </div>
      `;
    })
    .join("");
}

function fmtSignedLots(v) {
  const n = Math.round(Number(v || 0));
  if (n === 0) return "0";
  return `${n > 0 ? "+" : ""}${n.toLocaleString("en-US")}`;
}

function renderChipRankingTable(rankings) {
  const rows = rankings[state.chipRankKey] || [];
  const tbody = document.getElementById("chipRankTbody");
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-hint">暫無排行資料</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map(
      (r, idx) => `
      <tr class="clickable-row" data-inspect-symbol="${escapeHtml(r.symbol)}" title="點擊檢視 ${escapeHtml(r.name)} 技術與策略">
        <td class="muted num">${idx + 1}</td>
        <td class="stock-link-cell">
          <strong class="stock-link-title">${escapeHtml(r.name)} <span class="link-arrow">↗</span></strong>
          <span class="muted">${escapeHtml(r.code)}</span>
        </td>
        <td class="num ${Math.round(r.foreign_lots) === 0 ? "muted" : chgClass(r.foreign_lots)}" style="font-weight:700">${fmtSignedLots(r.foreign_lots)}</td>
        <td class="num ${Math.round(r.trust_lots) === 0 ? "muted" : chgClass(r.trust_lots)}">${fmtSignedLots(r.trust_lots)}</td>
        <td class="num ${Math.round(r.dealer_lots) === 0 ? "muted" : chgClass(r.dealer_lots)}">${fmtSignedLots(r.dealer_lots)}</td>
        <td class="num ${Math.round(r.total_lots) === 0 ? "muted" : chgClass(r.total_lots)}" style="font-weight:700">${fmtSignedLots(r.total_lots)}</td>
        <td><button class="btn-ghost btn-xs" data-inspect-symbol="${escapeHtml(r.symbol)}">看圖表 →</button></td>
      </tr>
    `
    )
    .join("");
}

// ---------------------------------------------------------------------------
// TAB 5: News
// ---------------------------------------------------------------------------

function renderNewsSentimentBar(data) {
  const bar = document.getElementById("newsSentimentBar");
  if (!bar || !data) return;
  const s = data.summary || { total: 0, bullish: 0, bearish: 0, neutral: 0 };
  const tot = Math.max(1, s.total);
  const cols = getColors();
  bar.innerHTML = `
    <strong>新聞情緒脈動：</strong>
    <span class="up">偏多 ${s.bullish} 則</span>
    <span class="muted">中性 ${s.neutral} 則</span>
    <span class="down">偏空 ${s.bearish} 則</span>
    <div class="sent-progress">
      <div style="width:${(s.bullish / tot) * 100}%;background:${cols.up}"></div>
      <div style="width:${(s.neutral / tot) * 100}%;background:#64748b"></div>
      <div style="width:${(s.bearish / tot) * 100}%;background:${cols.down}"></div>
    </div>
  `;
}

async function loadNews(force = false, customQuery = "") {
  const reqId = ++state.newsReqId;
  if (state.newsAbort) state.newsAbort.abort();
  const controller = new AbortController();
  state.newsAbort = controller;

  const grid = document.getElementById("newsCardsGrid");
  grid.innerHTML = '<div class="empty-hint">正在彙整即時台美股財經新聞...</div>';
  try {
    const qParam = customQuery ? `&q=${encodeURIComponent(customQuery)}` : "";
    const data = await apiGet(
      `/api/news?topic=${state.newsTopic}${qParam}&force=${force ? 1 : 0}`,
      { signal: controller.signal }
    );
    if (reqId !== state.newsReqId) return;
    state.newsLoaded = true;
    state.lastNewsData = data;
    renderNewsSentimentBar(data);

    grid.innerHTML = (data.items || []).length
      ? data.items
          .map((n) => {
            const sLbl = n.sentiment === "bullish" ? "偏多訊號" : n.sentiment === "bearish" ? "偏空警戒" : "中性資訊";
            const sCls = n.sentiment === "bullish" ? "bull" : n.sentiment === "bearish" ? "bear" : "neut";
            return `
              <a class="news-card" href="${escapeHtml(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">
                <div class="news-title">${escapeHtml(n.title)}</div>
                <div class="news-meta">
                  <span>${escapeHtml(n.source)} · ${escapeHtml(n.published_rel)}</span>
                  <span class="tag-chip ${sCls}" style="margin:0">${sLbl}</span>
                </div>
              </a>
            `;
          })
          .join("")
      : '<div class="empty-hint">找不到符合條件的新聞。</div>';
  } catch (err) {
    if (err.name === "AbortError" || reqId !== state.newsReqId) return;
    grid.innerHTML = `<div class="empty-hint" style="color:#f43f5e">${escapeHtml(err.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------
// Fast 5-Second Real-Time Tick Engine + Full Background Sync
// ---------------------------------------------------------------------------

function flashElement(el, dir) {
  if (!el || !dir) return;
  el.classList.remove("tick-flash-up", "tick-flash-down");
  void el.offsetWidth; // trigger reflow
  el.classList.add(dir > 0 ? "tick-flash-up" : "tick-flash-down");
}

function collectLiveSymbols() {
  const syms = new Set(["^TWII", "0050.TW", "^GSPC", "^IXIC", "^DJI", "^SOX", "^RUT", "^VIX"]);
  if (state.currentSymbol) syms.add(state.currentSymbol);
  if (state.activeTab === "charts" || state.activeTab === "overview") {
    for (const w of state.watchlist.slice(0, 18)) {
      if (w.symbol) syms.add(w.symbol);
    }
  }
  return Array.from(syms);
}

async function tickLiveQuotes() {
  if (state.liveTickInFlight || state.refreshInFlight) return;
  state.liveTickInFlight = true;
  try {
    const syms = collectLiveSymbols();
    const active = state.activeTab === "charts" ? state.currentSymbol : "";
    const activeQ = active ? `&active=${encodeURIComponent(active)}` : "";
    const url = `/api/live_quotes?symbols=${encodeURIComponent(syms.join(","))}${activeQ}`;
    const data = await apiGet(url);
    if (data.market_status) renderMarketStatus(data.market_status);

    const quotes = data.quotes || {};
    for (const [sym, q] of Object.entries(quotes)) {
      const prev = state.lastPrices[sym];
      const dir = prev !== undefined && q.price !== prev ? (q.price > prev ? 1 : -1) : 0;
      state.lastPrices[sym] = q.price;

      const isVix = sym === "^VIX";
      const cls = isVix ? (q.price >= 22 ? "down" : "up") : chgClass(q.change_pct);

      // Update all price nodes matching this symbol
      document.querySelectorAll(`[data-live-price="${CSS.escape(sym)}"]`).forEach((el) => {
        if (el.id === "activeStockPrice") {
          const cur = (state.currentStockData && state.currentStockData.currency) || "";
          el.className = `stock-price-big ${cls}`;
          el.innerHTML = `${fmtPrice(q.price)} <span style="font-size:13px;font-weight:500">${escapeHtml(cur)}</span>`;
        } else {
          el.textContent = isVix ? fmtNum(q.price, 2) : fmtPrice(q.price);
        }
        if (dir !== 0) flashElement(el, dir);
      });

      // Update compact change% pills
      document.querySelectorAll(`[data-live-chg="${CSS.escape(sym)}"]`).forEach((el) => {
        el.textContent = fmtPct(q.change_pct);
        el.classList.remove("up", "down");
        el.classList.add(cls);
      });

      // Update detailed change line on active stock header
      document.querySelectorAll(`[data-live-chg-detail="${CSS.escape(sym)}"]`).forEach((el) => {
        el.textContent = `${q.change >= 0 ? "+" : ""}${fmtNum(q.change, 2)} (${fmtPct(q.change_pct)})`;
        el.classList.remove("up", "down");
        el.classList.add(cls);
      });

      // Update active stock session tag, orderbook, and live candlestick bar in-place!
      if (state.currentStockData && state.currentStockData.symbol === sym) {
        state.currentStockData.price = q.price;
        state.currentStockData.change = q.change;
        state.currentStockData.change_pct = q.change_pct;

        const sessEl = document.getElementById("activeLiveSession");
        if (sessEl && q.session) {
          sessEl.textContent = `● ${q.session} ${q.quote_time || ""}`;
        }
        const obMount = document.getElementById("orderBookMount");
        if (obMount && q.orderbook) {
          obMount.innerHTML = renderOrderBookHtml(q.orderbook, q.quote_time);
        }

        // Live update the latest candle bar without resetting zoom/pan
        if (state.candleSeries && state.currentStockData.series?.length) {
          const lastBar = state.currentStockData.series[state.currentStockData.series.length - 1];
          const updatedBar = {
            time: lastBar.time,
            open: lastBar.open,
            high: Math.max(lastBar.high, q.price),
            low: Math.min(lastBar.low, q.price),
            close: q.price,
          };
          lastBar.high = updatedBar.high;
          lastBar.low = updatedBar.low;
          lastBar.close = updatedBar.close;
          try {
            state.candleSeries.update(updatedBar);
          } catch (_) {}
        }
      }
    }
  } catch (_) {
    // Silent retry on next tick so transient network hiccups never spam toasts
  } finally {
    state.liveTickInFlight = false;
  }
}

async function refreshAll(force = false, silent = false) {
  if (state.refreshInFlight) return;
  state.refreshInFlight = true;
  const icon = document.getElementById("refreshIcon");
  if (!silent) icon.classList.add("spinning");
  try {
    const ov = await apiGet(`/api/overview?force=${force ? 1 : 0}`);
    state.overview = ov;
    state.lastFullSyncAt = Date.now();
    renderOverview(ov);
    renderChipsTab(ov);

    if (state.activeTab === "charts") {
      await Promise.all([loadWatchlist(force), loadStockDetail(state.currentSymbol, force, silent)]);
    } else if (state.activeTab === "screener" && !silent) {
      await loadScreener(force);
    } else if (state.activeTab === "news" && !silent) {
      await loadNews(force);
    }

    // Seed baseline prices
    (ov.indices || []).forEach((it) => { state.lastPrices[it.symbol] = it.price; });
    if (ov.vix) state.lastPrices["^VIX"] = ov.vix.price;

    if (force) showToast("已即時同步最新台美股大盤、籌碼與指標資料！");
  } catch (err) {
    if (!silent) showToast(`資料更新發生錯誤：${err.message}`, 3500);
  } finally {
    state.refreshInFlight = false;
    icon.classList.remove("spinning");
    state.countdown = getEffectiveIntervalSec();
    updateCountdownBadge();
  }
}

function isAnyMarketActive() {
  const ms = state.overview && state.overview.market_status;
  if (!ms) return true;
  return Boolean(ms.tw?.open || ms.us?.open || ms.us?.extended);
}

function getEffectiveIntervalSec() {
  if (state.refreshIntervalSec <= 0) return 0;
  return !isAnyMarketActive() && state.refreshIntervalSec < 60
    ? 60
    : state.refreshIntervalSec;
}

function updateCountdownBadge() {
  const badge = document.getElementById("refreshCountdown");
  const dot = document.getElementById("livePulseDot");
  if (!badge) return;
  if (state.refreshIntervalSec <= 0) {
    badge.textContent = "已暫停";
    if (dot) dot.classList.add("paused");
    return;
  }
  const marketActive = isAnyMarketActive();
  if (dot) dot.classList.toggle("paused", !marketActive);
  badge.textContent = marketActive ? `${state.countdown}s` : `休市 ${state.countdown}s`;
}

function startAutoRefreshLoop() {
  if (state.timerId) clearInterval(state.timerId);
  state.countdown = getEffectiveIntervalSec();
  updateCountdownBadge();
  state.timerId = setInterval(() => {
    if (document.hidden) return;
    if (state.refreshIntervalSec <= 0) {
      updateCountdownBadge();
      return;
    }
    const effInterval = getEffectiveIntervalSec();
    if (state.countdown > effInterval) state.countdown = effInterval;
    state.countdown -= 1;
    updateCountdownBadge();
    if (state.countdown <= 0) {
      state.countdown = effInterval;
      const elapsedFull = (Date.now() - state.lastFullSyncAt) / 1000;
      if (effInterval <= 10 && elapsedFull < 90) {
        tickLiveQuotes();
      } else {
        refreshAll(false, true);
      }
    }
  }, 1000);
}

// ---------------------------------------------------------------------------
// Event Wiring & Bootstrap
// ---------------------------------------------------------------------------

function bindEvents() {
  // Single delegated click listener for all dynamic data-* actions (prevents inline onclick XSS & apostrophe crashes)
  document.addEventListener("click", (e) => {
    const removeBtn = e.target.closest("[data-remove-wl]");
    if (removeBtn) {
      e.stopPropagation();
      removeWatchlistSymbol(removeBtn.dataset.removeWl);
      return;
    }
    const addBtn = e.target.closest("[data-add-wl-sym]");
    if (addBtn) {
      e.stopPropagation();
      addWatchlistSymbol(addBtn.dataset.addWlSym, addBtn.dataset.addWlName || "");
      return;
    }
    const selectWl = e.target.closest("[data-select-wl]");
    if (selectWl) {
      selectWatchlistSymbol(selectWl.dataset.selectWl);
      return;
    }
    const inspectEl = e.target.closest("[data-inspect-symbol]");
    if (inspectEl) {
      inspectSymbol(inspectEl.dataset.inspectSymbol);
      return;
    }
    const switchEl = e.target.closest("[data-switch-tab]");
    if (switchEl) {
      switchTab(switchEl.dataset.switchTab);
    }
  });

  // Tabs
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // Color mode switch
  document.getElementById("btnColorMode").addEventListener("click", () => {
    state.colorMode = state.colorMode === "tw" ? "us" : "tw";
    applyColorMode();
    showToast(state.colorMode === "tw" ? "已切換為台股習慣：紅漲綠跌" : "已切換為美股習慣：綠漲紅跌");
  });

  // Manual refresh & interval
  document.getElementById("btnRefreshNow").addEventListener("click", () => refreshAll(true));
  document.getElementById("autoRefreshSelect").addEventListener("change", (e) => {
    state.refreshIntervalSec = Number(e.target.value);
    state.countdown = getEffectiveIntervalSec();
    updateCountdownBadge();
  });

  // Watchlist search & add
  const searchInput = document.getElementById("stockSearchInput");
  const dropdown = document.getElementById("searchDropdown");
  let searchTimer = null;

  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (!q) {
      ++state.searchReqId;
      if (state.searchAbort) state.searchAbort.abort();
      dropdown.classList.add("hidden");
      return;
    }
    searchTimer = setTimeout(async () => {
      const reqId = ++state.searchReqId;
      if (state.searchAbort) state.searchAbort.abort();
      const controller = new AbortController();
      state.searchAbort = controller;
      try {
        const res = await apiGet(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
        if (reqId !== state.searchReqId || !searchInput.value.trim()) return;
        const items = res.results || [];
        if (!items.length) {
          dropdown.classList.add("hidden");
          return;
        }
        dropdown.innerHTML = items
          .map(
            (it) => `
            <div class="search-item" data-sym="${escapeHtml(it.symbol)}" data-name="${escapeHtml(it.name)}">
              <div>
                <strong>${escapeHtml(it.name)}</strong>
                <span class="muted" style="margin-left:5px">${escapeHtml(it.symbol)}</span>
              </div>
              <span class="tag-chip" style="margin:0">+ 加入</span>
            </div>
          `
          )
          .join("");
        dropdown.classList.remove("hidden");
        dropdown.querySelectorAll(".search-item").forEach((el) => {
          el.addEventListener("click", () => {
            ++state.searchReqId;
            if (state.searchAbort) state.searchAbort.abort();
            dropdown.classList.add("hidden");
            searchInput.value = "";
            addWatchlistSymbol(el.dataset.sym, el.dataset.name);
          });
        });
      } catch (_) {}
    }, 240);
  });

  document.getElementById("btnQuickAdd").addEventListener("click", () => {
    const q = searchInput.value.trim();
    if (!q) return;
    ++state.searchReqId;
    if (state.searchAbort) state.searchAbort.abort();
    dropdown.classList.add("hidden");
    searchInput.value = "";
    addWatchlistSymbol(q);
  });

  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("btnQuickAdd").click();
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".search-box-wrap")) dropdown.classList.add("hidden");
  });

  document.getElementById("btnResetWatchlist").addEventListener("click", async () => {
    try {
      if (state.isCloudMode) {
        saveCloudWatchlistSymbols([...DEFAULT_CLOUD_WATCHLIST]);
        await loadWatchlist(false);
        if (state.currentStockData) {
          state.currentStockData.in_watchlist = getCloudWatchlistSymbols().includes(state.currentStockData.symbol);
          renderStockHeader(state.currentStockData);
        }
        showToast("已還原預設台美股熱門自選清單");
        return;
      }
      const res = await apiPost("/api/watchlist/reset");
      state.watchlist = res.watchlist.items || [];
      renderWatchlist();
      renderOverviewWatchlistBoard();
      renderReversalRadar();
      if (state.currentStockData) {
        state.currentStockData.in_watchlist = state.watchlist.some((x) => x.symbol === state.currentStockData.symbol);
        renderStockHeader(state.currentStockData);
      }
      showToast("已還原預設台美股熱門自選清單");
    } catch (err) {
      showToast(`還原自選股失敗：${err.message}`, 3500);
    }
  });

  // Watchlist filter
  document.querySelectorAll("#watchlistMarketFilter .filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#watchlistMarketFilter .filter-pill").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.watchlistFilter = b.dataset.mkt;
      renderWatchlist();
    });
  });

  // Chart range & overlays & sub-indicator
  document.querySelectorAll("#rangeButtons .tool-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#rangeButtons .tool-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.currentRange = b.dataset.range;
      state.currentInterval = b.dataset.interval;
      loadStockDetail(state.currentSymbol);
    });
  });

  ["chkBB", "chkMA", "chkLevels", "chkMarkers"].forEach((id) => {
    document.getElementById(id).addEventListener("change", () => {
      if (state.currentStockData) renderStockCharts(state.currentStockData);
    });
  });

  document.querySelectorAll("#subIndicatorButtons .tool-btn").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#subIndicatorButtons .tool-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.currentSubIndicator = b.dataset.sub;
      if (state.currentStockData) renderStockCharts(state.currentStockData);
    });
  });

  // Sliding ticker rail arrows & horizontal mouse-wheel scrolling
  const strip = document.getElementById("tickerStrip");
  document.getElementById("tickerPrevBtn").addEventListener("click", () => {
    strip.scrollBy({ left: -320, behavior: "smooth" });
  });
  document.getElementById("tickerNextBtn").addEventListener("click", () => {
    strip.scrollBy({ left: 320, behavior: "smooth" });
  });
  strip.addEventListener("scroll", updateTickerRailArrows);
  strip.addEventListener(
    "wheel",
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && strip.scrollWidth > strip.clientWidth) {
        e.preventDefault();
        strip.scrollLeft += e.deltaY;
      }
    },
    { passive: false }
  );
  window.addEventListener("resize", updateTickerRailArrows);

  // Screener filters
  document.querySelectorAll("#screenerMarketPills .filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#screenerMarketPills .filter-pill").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.screenerMarket = b.dataset.mkt;
      loadScreener(false);
    });
  });
  document.querySelectorAll("#screenerPresetPills .filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#screenerPresetPills .filter-pill").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.screenerPreset = b.dataset.preset;
      loadScreener(false);
    });
  });

  // Chip rankings
  document.querySelectorAll("#chipRankPills .filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#chipRankPills .filter-pill").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.chipRankKey = b.dataset.rank;
      if (state.overview && state.overview.chips) {
        renderChipRankingTable(state.overview.chips.rankings || {});
      }
    });
  });

  // News controls
  document.querySelectorAll("#newsTopicPills .filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#newsTopicPills .filter-pill").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.newsTopic = b.dataset.topic;
      document.getElementById("newsSearchInput").value = "";
      loadNews(false);
    });
  });
  document.getElementById("btnNewsSearch").addEventListener("click", () => {
    const q = document.getElementById("newsSearchInput").value.trim();
    loadNews(false, q);
  });
  document.getElementById("newsSearchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("btnNewsSearch").click();
  });
  // Mobile wake-up / tab return: immediately refresh live quotes (only if not paused)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.refreshIntervalSec > 0 && (!state.isCloudMode || state.apiBase)) {
      if ((Date.now() - state.lastFullSyncAt) / 1000 > 90) {
        refreshAll(false, true);
      } else {
        tickLiveQuotes();
      }
    }
  });

  // Cloud API configuration UI (shown on GitHub Pages)
  const cloudBtn = document.getElementById("btnCloudApiConfig");
  const cloudBanner = document.getElementById("cloudApiBanner");
  const cloudInput = document.getElementById("cloudApiInput");
  if (state.isCloudMode) {
    cloudBtn.classList.remove("hidden");
    cloudInput.value = pendingUntrustedApiUrl || state.apiBase || "";
    if (!state.apiBase || pendingUntrustedApiUrl) {
      cloudBanner.classList.remove("hidden");
      if (pendingUntrustedApiUrl) {
        showToast("偵測到自訂 API 網址，請確認無誤後點擊「儲存並連線」", 4200);
      }
    }
  }
  cloudBtn.addEventListener("click", () => {
    cloudBanner.classList.remove("hidden");
    cloudInput.value = pendingUntrustedApiUrl || state.apiBase || "";
  });
  const closeCloudBtn = document.getElementById("btnCloseCloudApi");
  if (closeCloudBtn) {
    closeCloudBtn.addEventListener("click", () => {
      pendingUntrustedApiUrl = "";
      cloudBanner.classList.add("hidden");
    });
  }
  cloudBanner.addEventListener("click", (e) => {
    if (e.target === cloudBanner) {
      pendingUntrustedApiUrl = "";
      cloudBanner.classList.add("hidden");
    }
  });
  document.getElementById("btnSaveCloudApi").addEventListener("click", () => {
    const raw = cloudInput.value.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(raw)) {
      showToast("請輸入完整網址（例如 https://stockalpha-api.xxx.workers.dev）", 3200);
      return;
    }
    pendingUntrustedApiUrl = "";
    state.apiBase = raw;
    localStorage.setItem("sa_api_base", raw);
    cloudBanner.classList.add("hidden");
    showToast("已儲存 Cloudflare API 網址，正在連線同步即時報價...");
    refreshAll(true);
    if (state.activeTab !== "charts") {
      loadWatchlist(true);
    }
  });
}

// Launch Splash Controller
function initLaunchSplash(dataReadyPromise) {
  const splash = document.getElementById("appSplash");
  if (!splash) return;
  const bar = document.getElementById("splashProgressBar");
  const statusEl = document.getElementById("splashStatusText");
  let dismissed = false;

  const dismissSplash = () => {
    if (dismissed) return;
    dismissed = true;
    if (bar) bar.style.width = "100%";
    if (statusEl) statusEl.textContent = "即時行情已就緒";
    setTimeout(() => {
      splash.classList.add("splash-leave");
      document.body.classList.remove("splash-active");
      setTimeout(() => splash.classList.add("splash-gone"), 500);
    }, 160);
  };

  // Allow tap/click anywhere to skip immediately
  splash.addEventListener("click", dismissSplash, { once: true });

  // Animate progress smoothly while data loads
  requestAnimationFrame(() => {
    if (bar) bar.style.width = "52%";
  });
  setTimeout(() => {
    if (!dismissed && bar) bar.style.width = "82%";
  }, 550);

  const minDelay = new Promise((r) => setTimeout(r, 1250));
  const maxTimeout = new Promise((r) => setTimeout(r, 2300));

  Promise.race([Promise.all([minDelay, dataReadyPromise]), maxTimeout]).then(dismissSplash);
}

// Initialize
document.addEventListener("DOMContentLoaded", () => {
  applyColorMode();
  bindEvents();
  startAutoRefreshLoop();
  const initialLoad = !state.isCloudMode || state.apiBase
    ? Promise.allSettled([refreshAll(false), loadWatchlist(false)])
    : Promise.resolve();
  initLaunchSplash(initialLoad);
});
