"""Quantitative technical indicators, reversal radar, AI stock scoring, and strategy engine."""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple


# ---------------------------------------------------------------------------
# Core Indicator Math (Pure Python)
# ---------------------------------------------------------------------------

def _sma(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    window_sum = sum(values[:period])
    out[period - 1] = window_sum / period
    for i in range(period, n):
        window_sum += values[i] - values[i - period]
        out[i] = window_sum / period
    return out


def _ema(values: List[float], period: int) -> List[Optional[float]]:
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    k = 2.0 / (period + 1.0)
    ema_val = sum(values[:period]) / period
    out[period - 1] = ema_val
    for i in range(period, n):
        ema_val = values[i] * k + ema_val * (1.0 - k)
        out[i] = ema_val
    return out


def _bollinger(closes: List[float], period: int = 20, mult: float = 2.0) -> Dict[str, List[Optional[float]]]:
    n = len(closes)
    mid = _sma(closes, period)
    upper: List[Optional[float]] = [None] * n
    lower: List[Optional[float]] = [None] * n
    pct_b: List[Optional[float]] = [None] * n
    bandwidth: List[Optional[float]] = [None] * n

    for i in range(period - 1, n):
        m = mid[i]
        if m is None:
            continue
        window = closes[i - period + 1 : i + 1]
        var = sum((x - m) ** 2 for x in window) / period
        std = math.sqrt(var)
        u = m + mult * std
        l = m - mult * std
        upper[i] = u
        lower[i] = l
        span = u - l
        pct_b[i] = ((closes[i] - l) / span) if span > 1e-9 else 0.5
        bandwidth[i] = (span / m * 100.0) if m > 1e-9 else 0.0

    return {"upper": upper, "middle": mid, "lower": lower, "pct_b": pct_b, "bandwidth": bandwidth}


def _macd(closes: List[float], fast: int = 12, slow: int = 26, signal: int = 9) -> Dict[str, List[Optional[float]]]:
    n = len(closes)
    ema_fast = _ema(closes, fast)
    ema_slow = _ema(closes, slow)
    dif: List[Optional[float]] = [None] * n
    valid_dif: List[float] = []
    valid_indices: List[int] = []
    for i in range(n):
        if ema_fast[i] is not None and ema_slow[i] is not None:
            v = ema_fast[i] - ema_slow[i]
            dif[i] = v
            valid_dif.append(v)
            valid_indices.append(i)

    dea: List[Optional[float]] = [None] * n
    hist: List[Optional[float]] = [None] * n
    if len(valid_dif) >= signal:
        dea_raw = _ema(valid_dif, signal)
        for idx_pos, orig_i in enumerate(valid_indices):
            if dea_raw[idx_pos] is not None and dif[orig_i] is not None:
                dea[orig_i] = dea_raw[idx_pos]
                hist[orig_i] = dif[orig_i] - dea_raw[idx_pos]

    return {"dif": dif, "dea": dea, "hist": hist}


def _rsi(closes: List[float], period: int = 14) -> List[Optional[float]]:
    n = len(closes)
    out: List[Optional[float]] = [None] * n
    if n <= period:
        return out
    gains = []
    losses = []
    for i in range(1, n):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))

    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period
    if avg_gain == 0 and avg_loss == 0:
        out[period] = 50.0
    elif avg_loss == 0:
        out[period] = 100.0
    else:
        out[period] = 100.0 - (100.0 / (1.0 + avg_gain / avg_loss))
    for i in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + gains[i]) / period
        avg_loss = (avg_loss * (period - 1) + losses[i]) / period
        if avg_gain == 0 and avg_loss == 0:
            out[i + 1] = 50.0
        elif avg_loss == 0:
            out[i + 1] = 100.0
        else:
            out[i + 1] = 100.0 - (100.0 / (1.0 + avg_gain / avg_loss))
    return out


def _kd(highs: List[float], lows: List[float], closes: List[float], period: int = 9) -> Dict[str, List[Optional[float]]]:
    """Taiwan standard Stochastic KD (9,3,3): K = 2/3*prevK + 1/3*RSV, D = 2/3*prevD + 1/3*K."""
    n = len(closes)
    k_list: List[Optional[float]] = [None] * n
    d_list: List[Optional[float]] = [None] * n
    if n < period:
        return {"k": k_list, "d": d_list}
    k_val = 50.0
    d_val = 50.0
    for i in range(period - 1, n):
        hh = max(highs[i - period + 1 : i + 1])
        ll = min(lows[i - period + 1 : i + 1])
        rsv = ((closes[i] - ll) / (hh - ll) * 100.0) if (hh - ll) > 1e-9 else 50.0
        k_val = (2.0 / 3.0) * k_val + (1.0 / 3.0) * rsv
        d_val = (2.0 / 3.0) * d_val + (1.0 / 3.0) * k_val
        k_list[i] = k_val
        d_list[i] = d_val
    return {"k": k_list, "d": d_list}


def _atr(highs: List[float], lows: List[float], closes: List[float], period: int = 14) -> List[Optional[float]]:
    n = len(closes)
    out: List[Optional[float]] = [None] * n
    if n <= period:
        return out
    trs: List[float] = [highs[0] - lows[0]]
    for i in range(1, n):
        tr = max(
            highs[i] - lows[i],
            abs(highs[i] - closes[i - 1]),
            abs(lows[i] - closes[i - 1]),
        )
        trs.append(tr)
    atr_val = sum(trs[1 : period + 1]) / period
    out[period] = atr_val
    for i in range(period + 1, n):
        atr_val = (atr_val * (period - 1) + trs[i]) / period
        out[i] = atr_val
    return out


def _obv(closes: List[float], volumes: List[int]) -> List[float]:
    if not closes:
        return []
    out = [0.0]
    for i in range(1, len(closes)):
        if closes[i] > closes[i - 1]:
            out.append(out[-1] + volumes[i])
        elif closes[i] < closes[i - 1]:
            out.append(out[-1] - volumes[i])
        else:
            out.append(out[-1])
    return out


def _r(val: Optional[float], digits: int = 2) -> Optional[float]:
    return round(val, digits) if val is not None else None


# ---------------------------------------------------------------------------
# Reversal & Pattern Detection
# ---------------------------------------------------------------------------

def _detect_reversals_and_markers(
    candles: List[Dict[str, Any]],
    ma5: List[Optional[float]],
    ma20: List[Optional[float]],
    ma60: List[Optional[float]],
    bb: Dict[str, List[Optional[float]]],
    macd: Dict[str, List[Optional[float]]],
    kd: Dict[str, List[Optional[float]]],
    rsi: List[Optional[float]],
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Return (current_signals, chart_markers)."""
    n = len(candles)
    signals: List[Dict[str, Any]] = []
    markers: List[Dict[str, Any]] = []
    if n < 25:
        return signals, markers

    # 1. Historical markers across the last ~90 bars for chart visualization
    start_i = max(26, n - 90)
    last_marker_i = -10
    for i in range(start_i, n):
        dif0, dea0 = macd["dif"][i], macd["dea"][i]
        dif1, dea1 = macd["dif"][i - 1], macd["dea"][i - 1]
        k0, d0 = kd["k"][i], kd["d"][i]
        k1, d1 = kd["k"][i - 1], kd["d"][i - 1]
        pb0 = bb["pct_b"][i]
        pb1 = bb["pct_b"][i - 1]

        bull_hit = None
        bear_hit = None

        if dif0 is not None and dea0 is not None and dif1 is not None and dea1 is not None:
            if dif1 <= dea1 and dif0 > dea0:
                bull_hit = "MACD金叉"
            elif dif1 >= dea1 and dif0 < dea0:
                bear_hit = "MACD死叉"

        if not bull_hit and k0 is not None and d0 is not None and k1 is not None and d1 is not None:
            if k1 <= d1 and k0 > d0 and k0 < 32:
                bull_hit = "KD低檔金叉"
            elif k1 >= d1 and k0 < d0 and k0 > 72:
                bear_hit = "KD高檔死叉"

        if not bull_hit and pb0 is not None and pb1 is not None:
            if pb1 < 0.02 and pb0 > 0.08 and candles[i]["close"] > candles[i]["open"]:
                bull_hit = "布林下軌反彈"
            elif pb1 > 0.98 and pb0 < 0.92 and candles[i]["close"] < candles[i]["open"]:
                bear_hit = "布林上軌回落"

        if (bull_hit or bear_hit) and (i - last_marker_i >= 14 or i == n - 1):
            last_marker_i = i
            if bull_hit:
                markers.append({
                    "time": candles[i]["time"],
                    "type": "bullish",
                    "text": bull_hit,
                })
            elif bear_hit:
                markers.append({
                    "time": candles[i]["time"],
                    "type": "bearish",
                    "text": bear_hit,
                })

    # 2. Current-bar (last 3 bars) high-value reversal signals
    i = n - 1
    c0 = candles[i]
    c1 = candles[i - 1]

    # MACD Cross (within last 2 bars)
    for lag in (0, 1):
        idx = i - lag
        if idx >= 1 and None not in (macd["dif"][idx], macd["dea"][idx], macd["dif"][idx - 1], macd["dea"][idx - 1]):
            if macd["dif"][idx - 1] <= macd["dea"][idx - 1] and macd["dif"][idx] > macd["dea"][idx]:
                signals.append({
                    "type": "bullish",
                    "strength": "strong" if macd["dif"][idx] < 0 else "medium",
                    "name": "MACD 黃金交叉",
                    "detail": "DIF 向上突破 DEA，短中期動能由空翻多" + ("（零軸下方反轉更具潛力）" if macd["dif"][idx] < 0 else "（多頭續強訊號）"),
                })
                break
            elif macd["dif"][idx - 1] >= macd["dea"][idx - 1] and macd["dif"][idx] < macd["dea"][idx]:
                signals.append({
                    "type": "bearish",
                    "strength": "strong" if macd["dif"][idx] > 0 else "medium",
                    "name": "MACD 死亡交叉",
                    "detail": "DIF 跌破 DEA，上漲動能轉弱，須防波段拉回",
                })
                break

    # MACD Divergence (compare recent 10 bars vs prior 15 bars)
    if n >= 35 and all(macd["dif"][j] is not None for j in range(n - 28, n)):
        recent_slice = range(n - 10, n)
        prior_slice = range(n - 28, n - 10)
        rec_low_i = min(recent_slice, key=lambda j: candles[j]["low"])
        pri_low_i = min(prior_slice, key=lambda j: candles[j]["low"])
        if candles[rec_low_i]["low"] < candles[pri_low_i]["low"] * 0.995 and macd["dif"][rec_low_i] > macd["dif"][pri_low_i] * 0.85 and macd["dif"][pri_low_i] < 0:
            signals.append({
                "type": "bullish",
                "strength": "strong",
                "name": "MACD 底背離反轉",
                "detail": "股價創新低但 MACD 動能未破前低，空方力竭，具強烈多頭反轉訊號",
            })

        rec_high_i = max(recent_slice, key=lambda j: candles[j]["high"])
        pri_high_i = max(prior_slice, key=lambda j: candles[j]["high"])
        if candles[rec_high_i]["high"] > candles[pri_high_i]["high"] * 1.005 and macd["dif"][rec_high_i] < macd["dif"][pri_high_i] * 0.90 and macd["dif"][pri_high_i] > 0:
            signals.append({
                "type": "bearish",
                "strength": "strong",
                "name": "MACD 頂背離警戒",
                "detail": "股價創波段高但 MACD 動能走低，追價力道不足，慎防高檔反轉",
            })

    # KD Reversal
    if None not in (kd["k"][i], kd["d"][i], kd["k"][i - 1], kd["d"][i - 1]):
        k0, d0, k1, d1 = kd["k"][i], kd["d"][i], kd["k"][i - 1], kd["d"][i - 1]
        if k1 <= d1 and k0 > d0 and k0 < 35:
            signals.append({
                "type": "bullish",
                "strength": "strong",
                "name": "KD 低檔黃金交叉",
                "detail": f"K({k0:.1f}) 於超賣區上穿 D({d0:.1f})，短線止跌反彈訊號浮現",
            })
        elif k1 >= d1 and k0 < d0 and k0 > 70:
            signals.append({
                "type": "bearish",
                "strength": "strong",
                "name": "KD 高檔死亡交叉",
                "detail": f"K({k0:.1f}) 於超買區下穿 D({d0:.1f})，短線過熱留意獲利了結賣壓",
            })
        elif k0 > 80 and d0 > 80:
            signals.append({
                "type": "bullish",
                "strength": "medium",
                "name": "KD 高檔鈍化強勢",
                "detail": f"K({k0:.1f})/D({d0:.1f}) 維持 80 以上強勢軋空區，未破 5 日線前不預設立場",
            })

    # Bollinger Band Extremes & Squeeze
    pb0 = bb["pct_b"][i]
    bw0 = bb["bandwidth"][i]
    if pb0 is not None:
        if pb0 <= 0.05:
            signals.append({
                "type": "bullish",
                "strength": "medium",
                "name": "觸及布林下軌超賣",
                "detail": f"布林 %B = {pb0*100:.0f}%，股價靠近 2 倍標準差下緣，留意均值回歸反彈",
            })
        elif pb0 >= 0.98:
            signals.append({
                "type": "bearish",
                "strength": "medium",
                "name": "突破布林上軌乖離",
                "detail": f"布林 %B = {pb0*100:.0f}%，短線正乖離偏大，忌過度追高，可沿上軌移動停利",
            })

    valid_bws = [x for x in bb["bandwidth"][max(0, n - 60) : n] if x is not None]
    if bw0 is not None and len(valid_bws) >= 20:
        min_bw = min(valid_bws)
        if bw0 <= min_bw * 1.15 and bw0 < 12.0:
            signals.append({
                "type": "neutral",
                "strength": "strong",
                "name": "布林通道極致壓縮 (Squeeze)",
                "detail": f"布林帶寬收斂至 {bw0:.1f}%（近60日低檔），變盤在即，關注帶量突破方向",
            })

    # MA20 / MA60 Cross & Reclaim
    if None not in (ma20[i], ma60[i], ma20[i - 1], ma60[i - 1]):
        if ma20[i - 1] <= ma60[i - 1] and ma20[i] > ma60[i]:
            signals.append({
                "type": "bullish",
                "strength": "strong",
                "name": "月線季線黃金交叉",
                "detail": "MA20 向上穿越 MA60，波段結構正式轉強",
            })
        elif ma20[i - 1] >= ma60[i - 1] and ma20[i] < ma60[i]:
            signals.append({
                "type": "bearish",
                "strength": "strong",
                "name": "月線季線死亡交叉",
                "detail": "MA20 跌破 MA60，中線趨勢轉弱，反彈以減碼為主",
            })

    # Candlestick Patterns on latest bar
    body = abs(c0["close"] - c0["open"])
    full_range = max(c0["high"] - c0["low"], 1e-9)
    upper_shadow = c0["high"] - max(c0["open"], c0["close"])
    lower_shadow = min(c0["open"], c0["close"]) - c0["low"]
    prev_body = abs(c1["close"] - c1["open"])

    if lower_shadow > body * 2.2 and upper_shadow < body * 0.6 and pb0 is not None and pb0 < 0.35:
        signals.append({
            "type": "bullish",
            "strength": "medium",
            "name": "低檔長下影線（錘子線）",
            "detail": "盤中下殺獲買盤強力承接，具短線止跌反轉契機",
        })
    elif upper_shadow > body * 2.2 and lower_shadow < body * 0.6 and pb0 is not None and pb0 > 0.72:
        signals.append({
            "type": "bearish",
            "strength": "medium",
            "name": "高檔長上影線（避雷針）",
            "detail": "高檔遇獲利了結賣壓壓回，短線須留意轉折",
        })

    if (
        c1["close"] < c1["open"]
        and c0["close"] > c0["open"]
        and c0["close"] > c1["open"]
        and c0["open"] <= c1["close"]
        and body > prev_body * 1.1
    ):
        signals.append({
            "type": "bullish",
            "strength": "strong",
            "name": "多頭吞噬型態",
            "detail": "今日長紅 K 完整包覆昨日黑 K，多方強勢表態反攻",
        })
    elif (
        c1["close"] > c1["open"]
        and c0["close"] < c0["open"]
        and c0["close"] < c1["open"]
        and c0["open"] >= c1["close"]
        and body > prev_body * 1.1
    ):
        signals.append({
            "type": "bearish",
            "strength": "strong",
            "name": "空頭吞噬型態",
            "detail": "今日長黑 K 完整吞噬昨日紅 K，空方反撲力道轉強",
        })

    # RSI Extreme
    r0 = rsi[i]
    if r0 is not None:
        if r0 <= 28:
            signals.append({
                "type": "bullish",
                "strength": "medium",
                "name": f"RSI 極度超賣 ({r0:.1f})",
                "detail": "14日 RSI 跌入超賣區，短線醞釀技術性反彈",
            })
        elif r0 >= 76:
            signals.append({
                "type": "bearish",
                "strength": "medium",
                "name": f"RSI 過熱超買 ({r0:.1f})",
                "detail": "14日 RSI 進入超買警戒區，勿盲目追高",
            })

    return signals, markers


# ---------------------------------------------------------------------------
# Single-Symbol Complete Analysis & 3-Horizon Strategy Generator
# ---------------------------------------------------------------------------

def analyze_symbol(
    chart_data: Dict[str, Any],
    tw_chip_info: Optional[Dict[str, Any]] = None,
    include_series: bool = True,
) -> Dict[str, Any]:
    """Compute indicators, AI multi-factor score, reversal signals, and 3-horizon strategies."""
    candles = chart_data.get("candles") or []
    n = len(candles)
    closes = [c["close"] for c in candles]
    highs = [c["high"] for c in candles]
    lows = [c["low"] for c in candles]
    volumes = [c["volume"] for c in candles]

    ma5 = _sma(closes, 5)
    ma10 = _sma(closes, 10)
    ma20 = _sma(closes, 20)
    ma60 = _sma(closes, 60)
    ma120 = _sma(closes, 120)
    bb = _bollinger(closes, 20, 2.0)
    macd = _macd(closes, 12, 26, 9)
    kd = _kd(highs, lows, closes, 9)
    rsi = _rsi(closes, 14)
    atr = _atr(highs, lows, closes, 14)
    obv = _obv(closes, volumes)

    price = float(chart_data["price"])
    i = n - 1
    m5 = ma5[i] if n > 0 else None
    m20 = ma20[i] if n > 0 else None
    m60 = ma60[i] if n > 0 else None
    m120 = ma120[i] if n > 0 else None
    bb_u = bb["upper"][i] if n > 0 else None
    bb_m = bb["middle"][i] if n > 0 else None
    bb_l = bb["lower"][i] if n > 0 else None
    bb_pb = bb["pct_b"][i] if n > 0 else None
    bb_bw = bb["bandwidth"][i] if n > 0 else None
    dif0 = macd["dif"][i] if n > 0 else None
    dea0 = macd["dea"][i] if n > 0 else None
    hist0 = macd["hist"][i] if n > 0 else None
    hist1 = macd["hist"][i - 1] if n > 1 else None
    k0 = kd["k"][i] if n > 0 else None
    d0 = kd["d"][i] if n > 0 else None
    r0 = rsi[i] if n > 0 else None
    atr0 = atr[i] if n > 0 else (price * 0.025)
    atr_pct = (atr0 / price * 100.0) if (atr0 and price > 0) else 2.0

    # Volume ratio (vs 20-day average)
    vol_window = [v for v in volumes[max(0, n - 21) : max(0, n - 1)] if v > 0]
    avg_vol20 = sum(vol_window) / len(vol_window) if vol_window else (volumes[i] if n > 0 else 1)
    vol_ratio = (volumes[i] / avg_vol20) if (n > 0 and avg_vol20 > 0) else 1.0

    # OBV 10-day slope direction
    obv_trend = "up" if (n >= 12 and obv[i] > obv[i - 10]) else ("down" if (n >= 12 and obv[i] < obv[i - 10]) else "flat")

    # Multi-period returns
    ret_5d = ((price / closes[max(0, n - 6)] - 1) * 100.0) if n >= 6 else 0.0
    ret_20d = ((price / closes[max(0, n - 21)] - 1) * 100.0) if n >= 21 else 0.0
    ret_60d = ((price / closes[max(0, n - 61)] - 1) * 100.0) if n >= 61 else 0.0

    # Support & Resistance levels
    recent20_low = min(lows[max(0, n - 20) : n]) if n > 0 else price * 0.95
    recent20_high = max(highs[max(0, n - 20) : n]) if n > 0 else price * 1.05
    recent60_low = min(lows[max(0, n - 60) : n]) if n > 0 else price * 0.90
    recent60_high = max(highs[max(0, n - 60) : n]) if n > 0 else price * 1.10

    support_candidates = [x for x in (recent20_low, bb_l, m20, m60) if x is not None and x < price * 0.995]
    resist_candidates = [x for x in (recent20_high, bb_u, m20, m60) if x is not None and x > price * 1.005]
    support_1 = max(support_candidates) if support_candidates else price * 0.95
    support_2 = min(recent60_low, support_1 * 0.96)
    resistance_1 = min(resist_candidates) if resist_candidates else price * 1.06
    resistance_2 = max(recent60_high, resistance_1 * 1.05)

    # Reversal detection
    reversals, markers = _detect_reversals_and_markers(candles, ma5, ma20, ma60, bb, macd, kd, rsi)

    # -----------------------------------------------------------------------
    # 5-Factor AI Quantitative Scoring (0 - 100)
    # -----------------------------------------------------------------------
    # 1) Trend (0-100)
    trend_score = 50.0
    if m5:
        trend_score += 8 if price > m5 else -8
    if m20:
        trend_score += 14 if price > m20 else -14
    if m60:
        trend_score += 14 if price > m60 else -14
    if m20 and m60:
        trend_score += 10 if m20 > m60 else -10
    if m120:
        trend_score += 6 if price > m120 else -6
    trend_score = max(5.0, min(98.0, trend_score))

    # 2) Momentum (MACD + RSI + KD) (0-100)
    mom_score = 50.0
    if dif0 is not None and dea0 is not None:
        mom_score += 14 if dif0 > dea0 else -14
        mom_score += 6 if dif0 > 0 else -6
    if hist0 is not None and hist1 is not None:
        mom_score += 8 if hist0 > hist1 else -8
    if r0 is not None:
        if 50 <= r0 <= 70:
            mom_score += 10
        elif 30 <= r0 < 50:
            mom_score -= 4
        elif r0 < 30:
            mom_score += 4  # Oversold bounce potential
        elif r0 > 75:
            mom_score -= 6  # Overheated penalty
    if k0 is not None and d0 is not None:
        mom_score += 8 if k0 > d0 else -8
    mom_score = max(5.0, min(98.0, mom_score))

    # 3) Bollinger & Pattern (0-100)
    bb_score = 50.0
    if bb_pb is not None:
        if 0.50 <= bb_pb <= 0.85:
            bb_score += 18  # Healthy upper-half trend
        elif bb_pb < 0.20:
            bb_score += 8   # Mean-reversion bounce zone (incl. < 0 below lower band)
        elif bb_pb > 0.95:
            bb_score -= 5   # Stretched
        elif 0.20 <= bb_pb < 0.45:
            bb_score -= 12
    for sig in reversals:
        if sig["type"] == "bullish":
            bb_score += 12 if sig["strength"] == "strong" else 7
        elif sig["type"] == "bearish":
            bb_score -= 12 if sig["strength"] == "strong" else 7
    bb_score = max(5.0, min(98.0, bb_score))

    # 4) Volume & Chips (0-100)
    vc_score = 50.0
    if obv_trend == "up":
        vc_score += 14
    elif obv_trend == "down":
        vc_score -= 12
    if chart_data["change_pct"] > 0 and vol_ratio >= 1.25:
        vc_score += 14  # Price up with volume expansion
    elif chart_data["change_pct"] < 0 and vol_ratio >= 1.35:
        vc_score -= 14  # Price down with heavy selling volume
    elif chart_data["change_pct"] < 0 and vol_ratio < 0.85:
        vc_score += 4   # Low-volume pullback (healthy)

    if tw_chip_info:
        tot_lots = tw_chip_info.get("total_lots", 0.0)
        for_lots = tw_chip_info.get("foreign_lots", 0.0)
        tru_lots = tw_chip_info.get("trust_lots", 0.0)
        if tot_lots > 1000:
            vc_score += 16
        elif tot_lots > 200:
            vc_score += 8
        elif tot_lots < -1000:
            vc_score -= 16
        elif tot_lots < -200:
            vc_score -= 8
        if tru_lots > 300:
            vc_score += 6
        if for_lots > 1500:
            vc_score += 6
    vc_score = max(5.0, min(98.0, vc_score))

    # 5) Risk / Reward (0-100)
    upside = max(resistance_2 - price, price * 0.02)
    downside = max(price - support_1, price * 0.015)
    rr_ratio = upside / downside
    rr_score = 50.0 + min(30.0, (rr_ratio - 1.2) * 18.0) - max(0.0, (atr_pct - 4.0) * 5.0)
    rr_score = max(10.0, min(95.0, rr_score))

    ai_score = round(
        trend_score * 0.25
        + mom_score * 0.25
        + bb_score * 0.15
        + vc_score * 0.20
        + rr_score * 0.15,
        1,
    )

    if ai_score >= 72:
        stance = "強勢偏多"
        stance_code = "strong_bull"
    elif ai_score >= 58:
        stance = "溫和偏多"
        stance_code = "bull"
    elif ai_score >= 44:
        stance = "區間震盪"
        stance_code = "neutral"
    elif ai_score >= 32:
        stance = "偏空警戒"
        stance_code = "bear"
    else:
        stance = "弱勢空頭"
        stance_code = "strong_bear"

    # -----------------------------------------------------------------------
    # 3-Horizon Trading Strategy Recommendations (短線 / 波段 / 長線)
    # -----------------------------------------------------------------------
    a = atr0 if (atr0 and atr0 > 0) else price * 0.022
    dec = 4 if price < 1 else (2 if price < 500 else 1)

    # Short-term (1-5 trading days) with strict stop < entry_lo <= price < tp guardrail
    short_stop = round(max(price * 0.90, min(price * 0.985, min(price - 1.25 * a, support_1 * 0.992))), dec)
    short_entry_lo = round(max(short_stop * 1.008, min(price * 0.995, (m5 or price) * 0.992)), dec)
    short_entry_hi = round(max(short_entry_lo, price * 1.004), dec)
    short_tp = round(max(price * 1.025, min(price * 1.15, max(price + 1.8 * a, resistance_1))), dec)
    short_rr = round((short_tp - price) / max(price - short_stop, 1e-6), 2)

    if (k0 is not None and k0 > 78) or (bb_pb is not None and bb_pb > 0.95):
        short_action = "勿追高・分批獲利"
        short_bias = "caution"
        short_note = f"短線指標偏熱（RSI {r0 or 50:.0f} / 布林%B {(bb_pb or 0.5)*100:.0f}%），建議等拉回 5 日線 ({_r(m5, dec)}) 附近再承接，持有者可設 {short_stop} 移動停利。"
    elif any(s["type"] == "bullish" for s in reversals) and ai_score >= 52 and short_rr >= 1.0:
        short_action = "順勢偏多操作"
        short_bias = "bullish"
        short_note = f"出現多頭反轉訊號，建議於 {short_entry_lo}–{short_entry_hi} 區間分批進場，短線目標看 {short_tp}，嚴守停損 {short_stop}（風報比 1:{short_rr}）。"
    elif ai_score < 42:
        short_action = "空手觀望 / 反彈減碼"
        short_bias = "bearish"
        short_note = f"短線均線與動能偏空，避免逆勢接刀；若反彈至壓力 {round(resistance_1, dec)} 附近無量突破宜逢高減碼。"
    else:
        short_action = "區間低買高賣"
        short_bias = "neutral"
        short_note = f"短線整理格局，可沿支撐 {round(support_1, dec)} 低接、壓力 {round(resistance_1, dec)} 減碼，跌破 {short_stop} 即刻停損。"

    # Swing (2-8 weeks) with realistic ATR target cap & stop < entry_lo guardrail
    swing_stop_cand = min(support_1, (m60 or support_1)) * 0.975
    swing_stop = round(max(price * 0.85, min(price * 0.965, (price - 2.2 * a) if swing_stop_cand >= price * 0.965 else swing_stop_cand)), dec)
    swing_entry_lo = round(max(swing_stop * 1.015, min(price * 0.99, (m20 or support_1) * 0.99)), dec)
    swing_entry_hi = round(max(swing_entry_lo, price * 1.008), dec)
    swing_tp_cap = min(price * 1.35, price + 5.5 * a)
    swing_tp = round(max(price * 1.06, min(swing_tp_cap, max(resistance_2, price + 3.2 * a))), dec)
    swing_rr = round((swing_tp - price) / max(price - swing_stop, 1e-6), 2)

    if trend_score >= 65 and mom_score >= 58:
        swing_action = "沿月線波段續抱 / 拉回加碼"
        swing_bias = "bullish"
        sw_m20_r = round(m20 or price, dec)
        sw_z_lo = min(swing_entry_lo, sw_m20_r)
        sw_z_hi = max(swing_entry_lo, sw_m20_r)
        swing_note = f"中線多頭排列完整（月線 {_r(m20, dec)} / 季線 {_r(m60, dec)}），建議拉回月線附近 ({sw_z_lo}–{sw_z_hi}) 分 2–3 批佈局，波段目標 {swing_tp}，跌破季線/防守點 {swing_stop} 退場。"
    elif trend_score <= 38:
        swing_action = "保守減碼・靜待打底"
        swing_bias = "bearish"
        swing_note = f"股價位於月季線之下且 MACD 偏弱，建議降低波段持股，待重新站穩月線 ({_r(m20, dec)}) 且 MACD 翻多再行進場。"
    else:
        swing_action = "箱型震盪・等待帶量突破"
        swing_bias = "neutral"
        swing_note = f"波段處於整理轉換期，重點觀察上方壓力 {round(resistance_1, dec)} 帶量突破或回測季線 ({_r(m60, dec)}) 支撐表現，建議先以 30%–50% 試單。"

    # Long-term (3-12 months)
    long_defense = round(max(price * 0.72, min(m120 or support_2, support_2) * 0.95), dec)
    dist_m60 = ((price / m60 - 1) * 100.0) if m60 else 0.0
    dist_52h = ((price / chart_data["fifty_two_week_high"] - 1) * 100.0) if chart_data.get("fifty_two_week_high") else 0.0

    if m60 and price > m60 and dist_m60 > 18:
        long_action = "定期定額續抱・勿單筆重壓"
        long_bias = "caution"
        long_note = f"長線趨勢強勁但距季線正乖離達 +{dist_m60:.1f}%，建議維持核心底倉並以定期定額參與，大筆加碼待回測季線 ({_r(m60, dec)})。"
    elif m60 and price > m60:
        long_action = "長多格局・逢回分批配置"
        long_bias = "bullish"
        long_note = f"站穩季線之上且乖離健康（{dist_m60:+.1f}%），距 52 週高點 {dist_52h:.1f}%，適合長線投資人分批配置核心部位，長線防守參考 {long_defense}。"
    elif dist_52h <= -20 and (r0 is not None and r0 < 45):
        long_action = "左側價值分批定投區"
        long_bias = "neutral"
        long_note = f"已自 52 週高點回檔 {abs(dist_52h):.1f}%，評價與乖離逐步修正，長線可採金字塔小額定投攤平，切忌融資槓桿。"
    else:
        long_action = "耐心觀察・等待季線翻揚"
        long_bias = "bearish"
        long_note = f"目前位於季線下方（乖離 {dist_m60:+.1f}%），長線配置不急於一次到位，以月度定期定額或等季線走平翻揚再加碼為宜。"

    # Build concise AI tags
    tags: List[str] = []
    if m20 and m60 and price > m20 > m60:
        tags.append("多頭排列")
    elif m20 and m60 and price < m20 < m60:
        tags.append("空頭排列")
    if dif0 is not None and dea0 is not None and dif0 > dea0:
        tags.append("MACD偏多")
    if bb_bw is not None and bb_bw < 10.5:
        tags.append("布林壓縮")
    if vol_ratio >= 1.5:
        tags.append(f"爆量{vol_ratio:.1f}x")
    if tw_chip_info and tw_chip_info.get("total_lots", 0) > 500:
        tags.append("法人大買")
    elif tw_chip_info and tw_chip_info.get("total_lots", 0) < -500:
        tags.append("法人調節")
    for s in reversals[:2]:
        tags.append(s["name"])

    # Build explicit Bull vs Bear reasons for crystal-clear visual display
    bull_reasons: List[str] = []
    bear_reasons: List[str] = []

    if m20 and price > m20:
        bull_reasons.append(f"站穩月線 MA20 ({_r(m20, dec)}) 之上")
    elif m20 and price < m20:
        bear_reasons.append(f"位於月線 MA20 ({_r(m20, dec)}) 下方")

    if m60 and price > m60:
        bull_reasons.append(f"中線站穩季線 MA60 ({_r(m60, dec)})")
    elif m60 and price < m60:
        bear_reasons.append(f"跌破季線 MA60 ({_r(m60, dec)}) 承壓")

    if dif0 is not None and dea0 is not None:
        if dif0 > dea0:
            bull_reasons.append("MACD 處於多方結構（DIF > DEA）")
        else:
            bear_reasons.append("MACD 動能偏弱（DIF < DEA）")

    if k0 is not None and d0 is not None:
        if k0 > d0 and k0 < 78:
            bull_reasons.append(f"KD 偏多向上（K{k0:.0f} > D{d0:.0f}）")
        elif k0 >= 80:
            bear_reasons.append(f"KD 進入高檔過熱區（K{k0:.0f}）")
        elif k0 < d0:
            bear_reasons.append(f"KD 向下走弱（K{k0:.0f} < D{d0:.0f}）")

    if r0 is not None:
        if r0 <= 32:
            bull_reasons.append(f"RSI ({r0:.0f}) 超賣區醞釀反彈")
        elif r0 >= 74:
            bear_reasons.append(f"RSI ({r0:.0f}) 偏熱忌追高")

    if bb_pb is not None:
        if 0.50 <= bb_pb <= 0.88:
            bull_reasons.append(f"沿布林中上軌健康走強（%B {bb_pb*100:.0f}%）")
        elif bb_pb > 0.95:
            bear_reasons.append(f"觸及布林上軌乖離偏大（%B {bb_pb*100:.0f}%）")
        elif bb_pb < 0.12:
            bull_reasons.append("貼近布林下軌具均值回歸機會")

    if tw_chip_info:
        tl = tw_chip_info.get("total_lots", 0)
        fl = tw_chip_info.get("foreign_lots", 0)
        if tl > 300:
            bull_reasons.append(f"三大法人買超 +{int(tl):,} 張（外資 {int(fl):+,}）")
        elif tl < -300:
            bear_reasons.append(f"三大法人賣超 {int(tl):,} 張（外資 {int(fl):+,}）")
    else:
        if obv_trend == "up":
            bull_reasons.append("OBV 能量潮走揚，主力資金累積")
        elif obv_trend == "down":
            bear_reasons.append("OBV 能量潮走低，量能偏流出")

    for s in reversals:
        if s["type"] == "bullish":
            bull_reasons.insert(0, f"反轉訊號：{s['name']}")
        elif s["type"] == "bearish":
            bear_reasons.insert(0, f"警戒訊號：{s['name']}")

    if not bull_reasons:
        bull_reasons.append("短線跌幅收斂，留意支撐區止穩")
    if not bear_reasons:
        bear_reasons.append("留意上方壓力區獲利了結賣壓")

    bull_pct = int(round(max(8, min(92, ai_score))))
    bear_pct = 100 - bull_pct

    if ai_score >= 72:
        action_short = "▲▲ 積極偏多"
        pb_lo = round(min(m5 or support_1, support_1), dec)
        pb_hi = round(max(m5 or support_1, support_1), dec)
        pb_zone = f"{pb_lo}" if pb_lo == pb_hi else f"{pb_lo}–{pb_hi}"
        action_detail = f"多方動能強勁（多方勝率 {bull_pct}%），建議順勢偏多操作，拉回 {pb_zone} 分批承接，波段目標看 {swing_tp}。"
    elif ai_score >= 58:
        action_short = "▲ 偏多佈局"
        action_detail = f"整體趨勢偏多（多方 {bull_pct}%），採買黑不買紅策略，沿支撐 {round(support_1, dec)} 附近佈局，嚴守防守點 {swing_stop}。"
    elif ai_score >= 44:
        action_short = "◆ 區間觀望"
        action_detail = f"多空力道接近（多 {bull_pct}% vs 空 {bear_pct}%），建議於支撐 {round(support_1, dec)} 與壓力 {round(resistance_1, dec)} 間高出低進，待帶量表態再加碼。"
    elif ai_score >= 32:
        action_short = "▼ 偏空減碼"
        action_detail = f"空方佔上風（空方 {bear_pct}%），建議反彈靠近壓力 {round(resistance_1, dec)} 逢高減碼，未站回月線 ({_r(m20, dec)}) 前勿急於抄底。"
    else:
        action_short = "▼▼ 空方避開"
        action_detail = f"弱勢空頭結構明確（空方 {bear_pct}%），建議空手觀望或嚴格停損避險，靜待底部反轉訊號出現。"

    result: Dict[str, Any] = {
        "symbol": chart_data["symbol"],
        "name": chart_data["name"],
        "market": chart_data["market"],
        "sector": chart_data["sector"],
        "currency": chart_data["currency"],
        "price": chart_data["price"],
        "prev_close": chart_data["prev_close"],
        "change": chart_data["change"],
        "change_pct": chart_data["change_pct"],
        "day_high": chart_data["day_high"],
        "day_low": chart_data["day_low"],
        "volume": chart_data["volume"],
        "fifty_two_week_high": chart_data["fifty_two_week_high"],
        "fifty_two_week_low": chart_data["fifty_two_week_low"],
        "returns": {
            "d5": round(ret_5d, 2),
            "d20": round(ret_20d, 2),
            "d60": round(ret_60d, 2),
        },
        "indicators": {
            "ma5": _r(m5, dec),
            "ma10": _r(ma10[i] if n > 0 else None, dec),
            "ma20": _r(m20, dec),
            "ma60": _r(m60, dec),
            "ma120": _r(m120, dec),
            "bb_upper": _r(bb_u, dec),
            "bb_middle": _r(bb_m, dec),
            "bb_lower": _r(bb_l, dec),
            "bb_pct_b": _r(bb_pb * 100.0 if bb_pb is not None else None, 1),
            "bb_bandwidth": _r(bb_bw, 2),
            "macd_dif": _r(dif0, 3),
            "macd_dea": _r(dea0, 3),
            "macd_hist": _r(hist0, 3),
            "kd_k": _r(k0, 1),
            "kd_d": _r(d0, 1),
            "rsi14": _r(r0, 1),
            "atr14": _r(atr0, dec),
            "atr_pct": _r(atr_pct, 2),
            "vol_ratio": _r(vol_ratio, 2),
            "obv_trend": obv_trend,
        },
        "levels": {
            "support_1": round(support_1, dec),
            "support_2": round(support_2, dec),
            "resistance_1": round(resistance_1, dec),
            "resistance_2": round(resistance_2, dec),
        },
        "chips": tw_chip_info,
        "ai": {
            "score": ai_score,
            "stance": stance,
            "stance_code": stance_code,
            "action_short": action_short,
            "action_detail": action_detail,
            "bull_pct": bull_pct,
            "bear_pct": bear_pct,
            "bull_reasons": list(dict.fromkeys(bull_reasons))[:4],
            "bear_reasons": list(dict.fromkeys(bear_reasons))[:4],
            "factors": {
                "trend": round(trend_score, 1),
                "momentum": round(mom_score, 1),
                "bollinger": round(bb_score, 1),
                "volume_chips": round(vc_score, 1),
                "risk_reward": round(rr_score, 1),
            },
            "tags": list(dict.fromkeys(tags))[:5],
        },
        "reversals": reversals,
        "strategies": {
            "short": {
                "horizon": "短線 (1–5日)",
                "action": short_action,
                "bias": short_bias,
                "entry_zone": f"{short_entry_lo} ~ {short_entry_hi}",
                "target": short_tp,
                "stop_loss": short_stop,
                "rr": f"1 : {short_rr}",
                "note": short_note,
            },
            "swing": {
                "horizon": "波段 (2–8週)",
                "action": swing_action,
                "bias": swing_bias,
                "entry_zone": f"{swing_entry_lo} ~ {swing_entry_hi}",
                "target": swing_tp,
                "stop_loss": swing_stop,
                "rr": f"1 : {swing_rr}",
                "note": swing_note,
            },
            "long": {
                "horizon": "長線 (3–12月)",
                "action": long_action,
                "bias": long_bias,
                "entry_zone": f"季線 {_r(m60, dec) or '-'} 附近分批",
                "target": round(max(chart_data["fifty_two_week_high"], price * 1.18), dec),
                "stop_loss": long_defense,
                "rr": "核心配置",
                "note": long_note,
            },
        },
        "sparkline": [round(c, dec) for c in closes[-24:]],
    }

    if include_series:
        series = []
        s_dec = max(3, dec)
        for idx, bar in enumerate(candles):
            series.append({
                "time": bar["time"],
                "open": bar["open"],
                "high": bar["high"],
                "low": bar["low"],
                "close": bar["close"],
                "volume": bar["volume"],
                "ma5": _r(ma5[idx], s_dec),
                "ma20": _r(ma20[idx], s_dec),
                "ma60": _r(ma60[idx], s_dec),
                "bb_upper": _r(bb["upper"][idx], s_dec),
                "bb_middle": _r(bb["middle"][idx], s_dec),
                "bb_lower": _r(bb["lower"][idx], s_dec),
                "dif": _r(macd["dif"][idx], 4),
                "dea": _r(macd["dea"][idx], 4),
                "hist": _r(macd["hist"][idx], 4),
                "k": _r(kd["k"][idx], 2),
                "d": _r(kd["d"][idx], 2),
                "rsi": _r(rsi[idx], 2),
            })
        result["series"] = series
        result["markers"] = markers

    return result


# ---------------------------------------------------------------------------
# Sector Fund Flow & Macro Market Synthesis
# ---------------------------------------------------------------------------

def analyze_fund_flows(sector_charts: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    """Compute US 11-sector + semiconductor + safe-haven fund flow rotation."""
    sectors_out = []
    offensive_syms = ["XLK", "SMH", "XLY", "XLC"]
    defensive_syms = ["XLU", "XLP", "XLV", "TLT", "GLD"]
    order = ["SMH", "XLK", "XLC", "XLY", "XLF", "XLI", "XLE", "XLV", "XLP", "XLU", "XLRE", "TLT", "GLD", "HYG"]

    for sym in order:
        ch = sector_charts.get(sym)
        if not ch or not ch.get("candles"):
            continue
        candles = ch["candles"]
        closes = [c["close"] for c in candles]
        vols = [c["volume"] for c in candles]
        n = len(closes)
        ret_5d = ((closes[-1] / closes[max(0, n - 6)] - 1) * 100.0) if n >= 6 else 0.0
        ret_20d = ((closes[-1] / closes[max(0, n - 21)] - 1) * 100.0) if n >= 21 else 0.0
        avg_vol = sum(vols[max(0, n - 21) : max(0, n - 1)]) / max(1, len(vols[max(0, n - 21) : max(0, n - 1)]))
        vol_ratio = (vols[-1] / avg_vol) if avg_vol > 0 else 1.0
        # Composite capital flow momentum score
        flow_score = round(ch["change_pct"] * 0.35 + ret_5d * 0.40 + ret_20d * 0.25, 2)
        sectors_out.append({
            "symbol": sym,
            "name": ch["name"],
            "group": ch["sector"],
            "price": ch["price"],
            "change_pct": ch["change_pct"],
            "ret_5d": round(ret_5d, 2),
            "ret_20d": round(ret_20d, 2),
            "vol_ratio": round(vol_ratio, 2),
            "flow_score": flow_score,
        })

    off_vals = [x["ret_5d"] for x in sectors_out if x["symbol"] in offensive_syms]
    def_vals = [x["ret_5d"] for x in sectors_out if x["symbol"] in defensive_syms]
    off_avg = sum(off_vals) / len(off_vals) if off_vals else 0.0
    def_avg = sum(def_vals) / len(def_vals) if def_vals else 0.0
    risk_spread = round(off_avg - def_avg, 2)

    if risk_spread > 1.2:
        regime = "Risk-On 積極攻擊"
        regime_code = "risk_on"
        summary = f"近 5 日攻擊型板塊（科技/半導體/消費）平均 {off_avg:+.2f}% 明顯領先防禦避險資產（{def_avg:+.2f}%），資金偏好風險資產。"
    elif risk_spread < -1.2:
        regime = "Risk-Off 避險輪動"
        regime_code = "risk_off"
        summary = f"近 5 日防禦與避險資產（公用事業/美債/黃金）平均 {def_avg:+.2f}% 跑贏攻擊成長股（{off_avg:+.2f}%），資金轉趨保守防禦。"
    else:
        regime = "板塊健康輪動"
        regime_code = "balanced"
        summary = f"攻擊型（{off_avg:+.2f}%）與防禦型板塊（{def_avg:+.2f}%）表現均衡，市場呈現族群輪動格局，宜精選強勢領漲產業。"

    ranked = sorted(sectors_out, key=lambda x: x["flow_score"], reverse=True)
    return {
        "regime": regime,
        "regime_code": regime_code,
        "risk_spread": risk_spread,
        "offensive_avg_5d": round(off_avg, 2),
        "defensive_avg_5d": round(def_avg, 2),
        "summary": summary,
        "top_inflow": ranked[:3],
        "top_outflow": ranked[-3:][::-1],
        "sectors": ranked,
    }


def analyze_vix_regime(vix_chart: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not vix_chart or not vix_chart.get("candles"):
        return {
            "price": 18.0,
            "change_pct": 0.0,
            "level_zh": "正常波動",
            "level_code": "normal",
            "advice": "VIX 處於常態區間。",
            "ma20": 18.0,
            "sparkline": [],
        }
    price = float(vix_chart["price"])
    closes = [c["close"] for c in vix_chart["candles"]]
    ma20 = sum(closes[-20:]) / min(20, len(closes))
    chg_pct = float(vix_chart["change_pct"])

    if price < 14:
        lvl, code = "極低波動（市場過度樂觀）", "complacent"
        advice = "VIX 低於 14 顯示市場極度安逸，雖利多頭續攻，但須防突發回檔，宜保留避險意識。"
    elif price < 20:
        lvl, code = "低波動健康多頭", "calm"
        advice = "VIX 處於 14–20 溫和區間，大盤系統性風險低，適合順勢波段操作。"
    elif price < 26:
        lvl, code = "波動升溫・謹慎警戒", "elevated"
        advice = "VIX 突破 20 警戒線，盤面震盪加劇，建議縮小單筆槓桿、採分批操作。"
    elif price < 35:
        lvl, code = "高度恐慌・留意反轉", "fear"
        advice = "VIX 飆升至 26–35 恐慌區，短線賣壓劇烈；若 VIX 出現急衝回落常伴隨波段低點。"
    else:
        lvl, code = "極端恐慌・左側機會醞釀", "panic"
        advice = "VIX 突破 35 屬極端系統性恐慌，切忌融資追殺，長線資金可準備分批左側撿便宜。"

    if price > 22 and chg_pct < -6:
        advice += "【快訊：今日 VIX 顯著回落，短線恐慌緩解有利反彈！】"

    return {
        "price": round(price, 2),
        "change": round(float(vix_chart["change"]), 2),
        "change_pct": round(chg_pct, 2),
        "ma20": round(ma20, 2),
        "vs_ma20_pct": round((price / ma20 - 1) * 100.0, 1) if ma20 else 0.0,
        "level_zh": lvl,
        "level_code": code,
        "advice": advice,
        "sparkline": [round(x, 2) for x in closes[-24:]],
    }


def build_market_verdict(
    indices_analyzed: Dict[str, Dict[str, Any]],
    vix_info: Dict[str, Any],
    sentiment: Dict[str, Any],
    tw_chips: Dict[str, Any],
    fund_flows: Dict[str, Any],
) -> Dict[str, Any]:
    """Synthesize overall TW & US bull/bear score, position sizing, and 3-horizon market strategy."""
    tw_idx = indices_analyzed.get("^TWII")
    sp_idx = indices_analyzed.get("^GSPC")
    ixic_idx = indices_analyzed.get("^IXIC")
    sox_idx = indices_analyzed.get("^SOX")

    # Component 1: Index technical health (40%)
    idx_scores = [x["ai"]["score"] for x in (tw_idx, sp_idx, ixic_idx, sox_idx) if x]
    tech_avg = sum(idx_scores) / len(idx_scores) if idx_scores else 50.0

    # Component 2: Sentiment & VIX (20%) — contrarian nuance + risk regime
    vix_p = vix_info.get("price", 18.0)
    if vix_p < 16:
        vix_score = 72.0
    elif vix_p < 20:
        vix_score = 64.0
    elif vix_p < 25:
        vix_score = 45.0
    elif vix_p < 32:
        vix_score = 32.0
    else:
        vix_score = 38.0  # Extreme panic starts creating bounce value

    cnn_score = float((sentiment.get("cnn") or {}).get("score", 50.0))
    # Sweet spot for trend continuation is 45-75; extreme greed (>82) slightly reduces upside score
    if cnn_score > 82:
        sent_score = 62.0
    elif cnn_score < 22:
        sent_score = 44.0
    else:
        sent_score = cnn_score
    mood_component = vix_score * 0.55 + sent_score * 0.45

    # Component 3: TW Chips (20%)
    inst = tw_chips.get("institutional") or {}
    tot_bn = float(inst.get("total_bn", 0.0))
    chip_score = 50.0 + max(-35.0, min(35.0, tot_bn * 0.25))

    # Component 4: Global Capital Flow (20%)
    spread = float(fund_flows.get("risk_spread", 0.0))
    flow_component = 50.0 + max(-30.0, min(30.0, spread * 10.0))

    overall = round(
        tech_avg * 0.40
        + mood_component * 0.20
        + chip_score * 0.20
        + flow_component * 0.20,
        1,
    )

    if overall >= 70:
        regime, code = "多頭主導・順勢偏多", "strong_bull"
        exposure = "70% – 85%"
        headline = "台美股技術結構、資金風險偏好與籌碼同步偏多，建議維持高持股並聚焦強勢主流領漲股。"
    elif overall >= 57:
        regime, code = "溫和偏多・震盪走堅", "bull"
        exposure = "55% – 70%"
        headline = "大盤多方佔優但局部指標分歧，採「買黑不買紅」拉回月線佈局強勢 AI/權值與法人鎖碼股。"
    elif overall >= 45:
        regime, code = "多空拉鋸・區間整理", "neutral"
        exposure = "40% – 55%"
        headline = "台美大盤與情緒面進入箱型拉鋸，建議控制半數資金保留彈性，精選個股強弱汰弱留強。"
    elif overall >= 34:
        regime, code = "偏空警戒・防禦優先", "bear"
        exposure = "20% – 35%"
        headline = "技術均線承壓或恐慌波動升高，建議降低高 Beta 成長股比重，拉高現金與防禦資產比例。"
    else:
        regime, code = "空頭防禦・嚴控風險", "strong_bear"
        exposure = "10% – 25%"
        headline = "大盤弱勢結構明顯，切忌槓桿融資攤平，保留充足現金靜待 VIX 急衝回落與 MACD 底背離訊號。"

    tw_score = tw_idx["ai"]["score"] if tw_idx else 50.0
    us_scores = [x["ai"]["score"] for x in (sp_idx, ixic_idx, sox_idx) if x]
    us_score = round(sum(us_scores) / len(us_scores), 1) if us_scores else 50.0

    def _market_signal(sc: float) -> Tuple[str, str]:
        if sc >= 70:
            return "▲▲ 積極偏多", "strong_bull"
        if sc >= 57:
            return "▲ 偏多佈局", "bull"
        if sc >= 45:
            return "◆ 區間震盪", "neutral"
        if sc >= 34:
            return "▼ 偏空警戒", "bear"
        return "▼▼ 防守避險", "strong_bear"

    overall_action, _ = _market_signal(overall)
    tw_sig, tw_code = _market_signal(tw_score)
    us_sig, us_code = _market_signal(us_score)

    tw_inst_txt = f"三大法人 {tot_bn:+.1f} 億" if inst.get("available") else "籌碼平穩"
    tw_summary = f"加權指數 {tw_idx['ai']['stance'] if tw_idx else '整理'}・{tw_inst_txt}"
    us_summary = f"美股主要指數均分 {us_score:.0f}・VIX {vix_p:.1f}・{fund_flows.get('regime', '輪動')}"

    mkt_bull_factors: List[str] = []
    mkt_bear_factors: List[str] = []
    if tech_avg >= 55:
        mkt_bull_factors.append(f"台美大盤技術結構偏多（{tech_avg:.0f} 分）")
    else:
        mkt_bear_factors.append(f"大盤技術均線承壓（{tech_avg:.0f} 分）")
    if tot_bn >= 20:
        mkt_bull_factors.append(f"台股三大法人大買 {tot_bn:+.1f} 億撐盤")
    elif tot_bn <= -20:
        mkt_bear_factors.append(f"台股三大法人賣超 {tot_bn:+.1f} 億提款")
    if spread > 0.8:
        mkt_bull_factors.append(f"全球資金 Risk-On 湧向科技／半導體（+{spread:.1f}%）")
    elif spread < -0.8:
        mkt_bear_factors.append(f"資金轉向避險防禦板塊（{spread:.1f}%）")
    if vix_p < 20:
        mkt_bull_factors.append(f"VIX 處於健康低波動（{vix_p:.1f}）")
    elif vix_p >= 22:
        mkt_bear_factors.append(f"VIX 偏高（{vix_p:.1f}）盤面波動擴大")
    if cnn_score < 42:
        mkt_bear_factors.append(f"CNN 市場情緒仍偏恐慌（{cnn_score:.0f}）")
    elif cnn_score > 75:
        mkt_bear_factors.append(f"CNN 市場情緒偏熱（{cnn_score:.0f}）須防乖離")

    bull_pct = int(round(max(10, min(90, overall))))
    bear_pct = 100 - bull_pct

    # Market-wide 3-horizon advice
    market_strategies = {
        "short": {
            "title": "短線交易建議 (1–5日)",
            "stance": "▲ 逢回低接" if overall >= 55 else ("◆ 區間快打" if overall >= 45 else "▼ 嚴控停損 / 反彈減碼"),
            "bias": "bullish" if overall >= 55 else ("neutral" if overall >= 45 else "bearish"),
            "detail": (
                f"當前 VIX {vix_p:.1f}、CNN 情緒 {cnn_score:.0f}（{sentiment.get('cnn', {}).get('rating_zh', '中性')}）。"
                + ("短線資金偏向攻擊板塊，可鎖定帶量突破或 KD 低檔金叉標的。" if overall >= 55 else "短線波動偏大，操作以支撐區快進快出為主，單筆停損嚴控 1.5% 帳戶資金內。")
            ),
        },
        "swing": {
            "title": "波段交易建議 (2–8週)",
            "stance": "▲ 順勢偏多抱股" if overall >= 58 else ("◆ 汰弱留強精選股" if overall >= 45 else "▼ 減碼避險待轉折"),
            "bias": "bullish" if overall >= 58 else ("neutral" if overall >= 45 else "bearish"),
            "detail": (
                f"台股多空評分 {tw_score:.0f}、美股評分 {us_score:.0f}；資金呈現「{fund_flows.get('regime', '輪動')}」。"
                + f"建議波段倉位維持 {exposure}，優先關注布林通道上軌強勢股與投信/外資同步買超族群。"
            ),
        },
        "long": {
            "title": "長線資產配置 (3–12月)",
            "stance": "▲ 逢恐慌分批加碼" if cnn_score < 45 else "▲ 定期定額續抱",
            "bias": "bullish",
            "detail": (
                f"當 CNN 恐慌指數低於 35 時往往對應中長線優質買點（目前 {cnn_score:.0f}）；"
                + "建議以 0050 / SPY / QQQ 等市值型 ETF 作為核心底倉，搭配績優半導體龍頭分批佈局。"
            ),
        },
    }

    return {
        "score": overall,
        "bull_pct": bull_pct,
        "bear_pct": bear_pct,
        "action_badge": overall_action,
        "tw_score": round(tw_score, 1),
        "us_score": us_score,
        "tw_advice": {"signal": tw_sig, "code": tw_code, "score": round(tw_score, 1), "summary": tw_summary},
        "us_advice": {"signal": us_sig, "code": us_code, "score": us_score, "summary": us_summary},
        "bull_factors": mkt_bull_factors[:3],
        "bear_factors": mkt_bear_factors[:3],
        "regime": regime,
        "regime_code": code,
        "recommended_exposure": exposure,
        "headline": headline,
        "pillars": {
            "technical": round(tech_avg, 1),
            "sentiment": round(mood_component, 1),
            "chips": round(chip_score, 1),
            "fund_flow": round(flow_component, 1),
        },
        "strategies": market_strategies,
    }
