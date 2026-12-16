"""Local daily-bar interpretation of the five supplied HXF indicators."""

from collections import defaultdict
from copy import copy
from contextlib import closing
from functools import lru_cache
from math import isfinite, sqrt
import sqlite3

SOURCE = "本地公式·待核验"


def positive(x):
    return isinstance(x, (int, float)) and isfinite(x) and x > 0


def valid(b):
    return all(positive(b.get(k)) for k in ("open", "high", "low", "close")) and (
        b["low"] <= min(b["open"], b["close"]) <= max(b["open"], b["close"]) <= b["high"]
    )


def hxf_dark(b):
    """Original HXF, retained only as a calibration baseline."""
    amount = b.get("amount")
    span = b["high"] - b["low"]
    body = b["close"] - b["open"]
    if not positive(amount) or span <= 0:
        return None
    return amount * body / (6 * span - abs(body)) if body else amount / 6


def estimate_dark(b, prev):
    """Daily price-pressure proxy, not observed order flow."""
    amount = b.get("amount")
    if not positive(amount) or not valid(b):
        return None
    o, h, low, c = (b[k] for k in ("open", "high", "low", "close"))
    span = h - low
    if not span:
        return None
    base = prev if positive(prev) else o
    move = max(-span, min(span, c - base))
    # Keep the candle body dominant and cap the overnight gap at one range.
    pressure = (6 * (c - o) + 3 * ((c - low) - (h - c)) + move) / 10
    # Retain weak-move damping and relax turnover compression for inflows.
    strength = min(1, abs(pressure) / (0.015 * base))
    turnover_threshold = 3_000_000_000 if pressure > 0 else 2_500_000_000
    effective = amount if amount <= turnover_threshold else sqrt(amount * turnover_threshold)
    return effective * strength * pressure / (6 * span - abs(pressure))


def point(b, prev):
    o, h, low, c = (b[k] for k in ("open", "high", "low", "close"))
    amount = b.get("amount")
    dark = estimate_dark(b, prev)
    power = activity = None
    if positive(amount) and positive(prev):
        power = ((c - o) + (c - prev)) * 999999995904 / amount / 100
    if positive(prev):
        up = (h - max(c, o)) / max(c, o) * 100
        down = (min(o, c) - low) / low * 100
        body = (c - o) / o * 100
        activity = 1.2 * max(
            up + down, (c - prev) / prev * 100, body + down, body + up, down, up, (o - prev) / prev * 100
        )
    return dict(dark=dark, activity=activity, power=power)


def cross(a, b, old_a, old_b):
    return None not in (a, b, old_a, old_b) and a > b and old_a <= old_b


def smooth(old, value, alpha):
    if value is None:
        return None
    return value if old is None else old + alpha * (value - old)


class GS:
    """Keep the previous bar for every correction stage, never future bars."""

    def __init__(self):
        self.closes = []
        self.prev = None
        self.base = self.ema = None
        self.stages = [None] * 11

    def step(self, b):
        o, h, low, c = (b[k] for k in ("open", "high", "low", "close"))
        self.closes = self.closes[-26:] + [c]
        self.ema = smooth(self.ema, c, 1 / 3)
        base = (
            sum(sum(self.closes[-n:]) / n for n in (3, 7, 13, 27)) / 4 if len(self.closes) == 27 else self.ema
        )
        stages = [(h + low + 2 * o + 6 * c) / 10]
        signal = None
        if self.prev:
            ratio = c / self.prev["close"]
            tk = (
                c < o
                or (c < self.prev["high"] and c > o)
                or (c >= o and h - c >= c - o and ratio < 1.02)
                or (c == o and h - c >= c - low and ratio < 1.05)
            )
            tp = (
                (c > o and ratio > 0.94)
                or (c > self.prev["low"] and c < o)
                or (c <= o and c - low >= o - c and ratio > 0.98)
                or (c == o and c - low >= h - c and ratio > 0.95)
            )
            for i in range(10):
                a = stages[i]
                if tk and cross(a, base, self.stages[i], self.base):
                    a = base * 0.98
                elif tp and cross(base, a, self.base, self.stages[i]):
                    a = base * 1.02
                stages.append(a)
            if len(self.closes) == 27:
                signal = (
                    "G"
                    if cross(stages[-1], base, self.stages[-1], self.base)
                    else "S"
                    if cross(base, stages[-1], self.base, self.stages[-1])
                    else ""
                )
        else:
            stages *= 11
        self.prev = b
        self.stages, self.base = stages, base
        return signal


def radar(bars, values):
    closes, volumes = [], []
    rsi_state = {}
    main = retail = cc = bb = None
    rising, hot, limits = [], [], []
    for i, (bar, row) in enumerate(zip(bars, values)):
        c = bar["close"]
        closes.append(c)
        volumes.append(bar.get("volume"))

        def ma(n):
            return sum(closes[-n:]) / n

        old_rsi = rsi_state.get(6, (None, None, None))[2]
        if i:
            change = c - closes[-2]
            for n in (6, 7, 13):
                gain, var, _ = rsi_state.get(n, (None, None, None))
                gain = smooth(gain, max(change, 0), 1 / n)
                var = smooth(var, abs(change), 1 / n)
                rsi_state[n] = gain, var, 100 * gain / var if var else None
        old_main, old_retail = main, retail
        if i >= 6:
            main = smooth(main, (c - ma(7)) / ma(7) * 2400, 2 / 3)
        if i >= 10:
            retail = smooth(retail, (c - ma(11)) / ma(11) * 2400, 1 / 4)
        marks = []
        if i:
            r6, r7, r13 = [rsi_state[n][2] for n in (6, 7, 13)]
            if cross(85, r6, 85, old_rsi):
                marks.append("顶")
            if cross(r6, 25, old_rsi, 25):
                marks.append("底")
            if cross(main, retail, old_main, old_retail):
                if main < -10:
                    marks.append("升")
                if retail < -35 or (main < -10 and retail > old_retail):
                    marks.append("突破")
            if i >= 50 and r7 is not None and r13 is not None and r7 < 20 and r13 < 25:
                block = bars[i - 25 : i + 1]
                den = sum(x["open"] - x["low"] for x in block)
                if (
                    den > 0
                    and sum(x["high"] - x["open"] for x in block) * 100 < 70 * den
                    and all(map(positive, volumes[-4:]))
                    and volumes[-1] < volumes[-2] < volumes[-3] < volumes[-4]
                ):
                    marks.append("买点")
                    if cross(r6, 20, old_rsi, 20) and retail < -20 and "底" not in marks:
                        marks.append("底")
        row.update(radar="·".join(marks), leader=main, retail=retail)
        trend = []
        if i >= 24:
            low = min(x["low"] for x in bars[i - 9 : i + 1])
            high = max(x["high"] for x in bars[i - 24 : i + 1])
            old = bb
            cc = smooth(cc, (c - low) / (high - low) * 4 if high > low else None, 0.4)
            bb = smooth(bb, cc, 0.5)
            rising.append(bb >= old if bb is not None and old is not None else None)
            if rising[-4:] == [False, False, False, True]:
                if bb < 0.5:
                    trend.append("底")
                prior = closes[-2]
                prior_above = all(prior > sum(closes[-n - 1 : -1]) / n for n in (20, 5))
                if (
                    c > ma(20)
                    and c > ma(5)
                    and not prior_above
                    and all(map(positive, volumes[-5:]))
                    and volumes[-1] > sum(volumes[-5:]) / 5
                ):
                    trend.append("升")
            if rising[-4:] == [True, True, True, False] and bb > 2:
                trend.append("顶")
        # The HXF "下" branch requires unavailable order-flow fields.
        row.update(trend="·".join(trend), bb=bb, cc=cc)
        limits.append(
            i > 0
            and c == bar["high"]
            and (c - closes[-2]) / closes[-2] * 100 >= 9.9
            and c > bar["low"] * 1.03
        )
        hot.append(
            i >= 5
            and (c >= closes[-6] * 1.25 or c >= closes[-5] * 1.23 or bar["high"] >= closes[-4] * 1.23)
            and sum(limits[-3:]) >= 2
            and all((x["activity"] or 0) >= 5 for x in values[i - 3 : i + 1])
        )
        row["monster"] = hot[-1] and sum(hot[-10:]) == 1


def record(code, bar, prev, gs):
    stamp = bar.get("time", "15:00:00")
    return dict(
        code=code,
        date=bar["date"],
        time=stamp,
        source=SOURCE,
        dark_source=SOURCE,
        gs_source=SOURCE,
        dark_time=stamp,
        gs_time=stamp,
        gs=gs,
        **point(bar, prev),
    )


def series(code, bars, extra=True):
    bars = [b for b in bars if valid(b) and positive(b.get("volume"))]
    state = GS()
    rows = []
    for i, b in enumerate(bars):
        prev = b.get("prev") or (bars[i - 1]["close"] if i else None)
        rows.append(record(code, b, prev, state.step(b)))
    if extra:
        radar(bars, rows)
    return rows


def merge(local, imported):
    """Preserve an entire imported group, including explicit missing values."""
    if not imported:
        return local
    rows = {(r["date"], r["code"]): r for r in local}
    for raw in imported:
        key = raw["date"], raw["code"]
        if key not in rows:
            rows[key] = raw
            continue
        r = rows[key].copy()
        for group, fields in (("dark", ("dark", "light")), ("gs", ("gs", "activity"))):
            if raw.get(group + "_time"):
                for k in (*fields, group + "_time", group + "_source"):
                    r[k] = raw.get(k)
        r["source"] = " / ".join(dict.fromkeys([r["dark_source"], r["gs_source"]]))
        r["time"] = max(r["dark_time"], r["gs_time"])
        rows[key] = r
    return list(rows.values())


@lru_cache(maxsize=1)
def archive_inputs(path, days):
    by_code = defaultdict(list)
    if days:
        with closing(sqlite3.connect(path)) as db:
            db.row_factory = sqlite3.Row
            for r in db.execute(
                "SELECT day AS date,code,prev,open,high,low,close,amount FROM prices "
                "WHERE day BETWEEN ? AND ? ORDER BY day",
                (days[0], days[-1]),
            ):
                if r["date"] in days:
                    by_code[r["code"]].append(r)
    states, prior = {}, []
    for code, bars in by_code.items():
        if len(bars) >= 37:
            state = GS()
            for b in bars:
                state.step(b)
            states[code] = state
        for b in bars[-4:]:
            if b["date"] in days[-4:]:
                prior.append(record(code, dict(b), b["prev"], None))
    return states, prior


def live_bar(s):
    return dict(s, close=s["price"], date=s["asof"][:10], time=s["asof"][11:19], prev=s.get("previous"))


def market(snapshot, archive):
    day = snapshot["asof"][:10]
    sessions = snapshot["indices"][0].get("sessions", []) if snapshot["indices"] else []
    with closing(archive.connect()) as db:
        ready = {r[0] for r in db.execute("SELECT day FROM sessions WHERE n>0 AND day<?", (day,))}
    days = []
    for d in sorted((d for d in sessions if d < day), reverse=True)[:45]:
        if d not in ready:
            break
        days.append(d)
    days.reverse()
    states, prior = archive_inputs(archive.path, tuple(days))
    rows = []
    for s in snapshot["stocks"]:
        if not s.get("asof") or s["asof"][:10] != day or not positive(s.get("amount")):
            continue
        b = live_bar(s)
        if not valid(b):
            continue
        code = s["code"]
        gs = copy(states[code]).step(b) if code in states else None
        rows.append(record(code, b, b["prev"], gs))
    return prior + rows, days, len(rows)
