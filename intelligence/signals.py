"""Point-in-time cross-sectional research. Missing factors never receive a zero."""

import math
import re
from datetime import date, timedelta
import market_clock
from collections import defaultdict
from contextlib import closing
from statistics import median

WINDOWS = (1, 3, 5, 7, 20, 60)
SECTOR = dict(资金=20, 相对强度=15, 事件=20, 海外=10, 扩散=10, 技术=10, 位置=10, 景气=5)
STOCK = dict(板块=15, 资金=20, 技术=15, 量能=10, 事件=15, 海外=10, 基本面=10, 位置=5)
VERSION = "radar-2"


def mid(values):
    a = [x for x in values if x is not None]
    return round(median(a), 2) if a else None


def clip(x):
    return round(max(0, min(100, x)), 1)


def score(weights, **factors):
    parts = {k: clip(v) for k, v in factors.items() if v is not None}
    coverage = sum(weights[k] for k in parts)
    total = sum(weights[k] * v for k, v in parts.items())
    return dict(score=round(total / coverage, 1) if coverage else None, coverage=coverage, factors=parts)


def board(code):
    return {"92": "北交所", "68": "科创板", "30": "创业板"}.get(code[:2], "主板")


def limit(code):
    return {"北交所": 30, "主板": 10}.get(board(code), 20)


def history(lab, days, extra):
    # The index session list, not the last N available quotes, defines every window.
    bars = defaultdict(dict)
    if days:
        with closing(lab.connect()) as db:
            for d, c, p, v, a in db.execute(
                "SELECT day,code,prev,close,amount FROM prices WHERE day BETWEEN ?1 AND ?2 UNION ALL SELECT day,code,prev,close,amount FROM bj_prices WHERE day BETWEEN ?1 AND ?2",
                (days[0], days[-1]),
            ):
                if p and p > 0 and v > 0:
                    bars[c][d] = (v / p, a)
        for d, c, p, v, a in extra:
            if p > 0 and v > 0:
                bars[c].setdefault(d, (v / p, a))
    return bars


def features(s, days, bars):
    from .research import patterns

    code, pct = s["code"], s["pct"]
    ratio_today = s["price"] / s["previous"] if s.get("previous") else 1 + pct / 100
    seq = [(ratio_today, s["amount"])]
    for d in reversed(days):
        if d not in bars:
            break
        seq.append(bars[d])
    returns = {
        str(n): round((math.prod(v for v, _ in seq[:n]) - 1) * 100, 2) if len(seq) >= n else None
        for n in WINDOWS
    }
    trailing = mid(a for _, a in seq[1:6]) if len(seq) >= 6 else None
    ratio = s.get("volumeMultiple") or None
    dark, amount = s.get("dark"), s["amount"]
    flow = clip(50 + 500 * dark / amount) if dark is not None else None
    if flow is not None:
        flow = clip(
            flow + {"G": 6, "S": -6}.get(s.get("gs"), 0) + (3 if (s.get("activity") or 0) >= 6 else 0)
        )
    streak = 0
    for v, _ in seq:
        if (v - 1) * 100 < limit(code) - 0.2:
            break
        streak += 1
    trend = mid(50 + 8 * returns[str(n)] / math.sqrt(n) for n in (3, 5, 7) if returns[str(n)] is not None)
    pos = clip(90 - abs(returns["20"] - 3) * 3) if returns["20"] is not None else None
    return dict(
        code=code,
        name=s["name"],
        sector=s.get("sector") or "未分类",
        board=board(code),
        pct=pct,
        price=s["price"],
        cap=round(s["floatCap"] / 1e8, 2) if s.get("floatCap") else None,
        amount=amount,
        returns=returns,
        streak=streak,
        patterns=patterns(seq),
        flowDays=s.get("streak") if dark is not None else None,
        days=len(seq),
        flow=flow,
        trend=trend,
        position=pos,
        multiple=ratio,
        turnoverRatio=round(amount / trailing, 2) if trailing else None,
        dark=dark,
        dark3=s.get("dark3") if len(seq) >= 3 else None,
        dark5=s.get("dark5") if len(seq) >= 5 else None,
        gs=s.get("gs"),
        activity=s.get("activity"),
        source=s.get("dark_source") or s.get("source"),
        gsSource=s.get("gs_source"),
        established=len(days) >= 59 and days[-59] in bars,
    )


def summary(rows):
    result = []
    for n in WINDOWS:
        values = [r["returns"][str(n)] for r in rows if r["returns"][str(n)] is not None]
        result.append(
            dict(
                n=n,
                count=len(values),
                change=mid(values),
                breadth=round(100 * sum(v > 0 for v in values) / len(values), 1) if values else None,
            )
        )
    return result


def regime(stats):
    today, three, five = (s["breadth"] for s in stats[:3])
    if today is None:
        return "暂无行情"
    if today < 16:
        return "恐慌"
    if three is None or five is None:
        return "等待历史"
    if today > 60 and five < 40:
        return "修复"
    if min(today, three, five) > 60:
        return "强势"
    if max(today, three) < 38:
        return "弱势"
    if abs(today - three) > 25:
        return "分歧"
    return "存量轮动" if 40 <= today <= 60 else "震荡"


def sector_signal(name, group, stats, event, overseas, prosperity):
    local = summary(group)
    relative = mid(
        a["change"] - b["change"] for a, b in zip(local[1:4], stats[1:4]) if a["count"] and b["count"]
    )
    breadth = local[0]["breadth"]
    r3 = local[1]["change"]
    stage = (
        "待观察"
        if r3 is None
        else (
            "退潮"
            if breadth < 30 and r3 < 0
            else (
                "分歧"
                if breadth < 45
                else "加速" if r3 > 6 else "主升" if r3 > 3 else "启动" if breadth > 60 else "潜伏"
            )
        )
    )
    metrics = score(
        SECTOR,
        资金=mid(s["flow"] for s in group),
        相对强度=50 + relative * 10 if relative is not None else None,
        事件=event,
        海外=overseas,
        扩散=breadth,
        技术=mid(s["trend"] for s in group),
        位置=mid(s["position"] for s in group),
        景气=prosperity,
    )
    return dict(name=name, count=len(group), stats=local, relative=relative, stage=stage, **metrics)


def assess(s, sector, event, fundamental, state):
    r = s["returns"]
    mult = s["multiple"]
    s.update(
        score(
            STOCK,
            板块=sector["score"],
            资金=s["flow"],
            技术=s["trend"],
            量能=100 - abs(mult - 1.6) * 50 if mult is not None else None,
            事件=event,
            海外=sector["factors"].get("海外"),
            基本面=fundamental,
            位置=s["position"],
        )
    )
    risks, modes = [], []
    if re.search(r"ST|退|^[NC]", s["name"], re.I):
        risks.append("风险标记或新股")
    if not s["established"]:
        risks.append("未核实满60交易日")
    if r["7"] is None:
        risks.append("七日行情不连续")
    if s["amount"] < 3e7:
        risks.append("成交不足3000万")
    if abs(s["pct"]) >= limit(s["code"]) - 0.3 or (r["7"] is not None and abs(r["7"]) > 25):
        risks.append("极端波动")
    if event is not None and event < 40:
        risks.append("负面事件待核实")
    if sector["stage"] == "退潮" or sector["name"] in ("未分类", "--", "未知") or sector["count"] < 3:
        risks.append("板块退潮或样本不足")
    if state in ("恐慌", "等待历史"):
        risks.append("市场风险门控")
    if r["7"] is not None:
        if abs(r["5"]) <= 3 and (s["flow"] or 0) > 55:
            modes.append("低位潜伏")
        if r["3"] > 0 and r["5"] > 0 and s["pct"] > 0 and (mult or 0) >= 1:
            modes.append("趋势启动")
        if r["7"] > 3 and -4 < s["pct"] < 0:
            modes.append("强势回调")
        if event is not None and event > 60:
            modes.append("事件驱动")
    risk = (
        "高"
        if risks
        else "中" if abs(s["pct"]) > 4 or abs(r["7"]) > 10 or sector["stage"] == "分歧" else "低"
    )
    counter = (
        "资金信号偏弱"
        if s["flow"] is not None and s["flow"] < 50
        else (
            "缺少板块相对强度"
            if sector["relative"] is None
            else "板块涨幅未跑赢市场" if sector["relative"] <= 0 else "短线走强后可能回撤"
        )
    )
    s.update(
        risks=risks,
        risk=risk,
        modes=modes,
        counter=counter,
        eligible=not risks
        and bool(modes)
        and s["coverage"] >= 50
        and s["score"] >= (68 if state == "弱势" else 58),
    )


def analyze(view, lab, extra, events, links, fundamentals, prosperity):
    day = view["asof"][:10]
    sessions = view["indices"][0].get("sessions", []) if view["indices"] else []
    days = []
    cursor = date.fromisoformat(day)
    # A stale index calendar must not splice two non-consecutive sessions.
    while len(days) < 59:
        cursor -= timedelta(days=1)
        if cursor.weekday() >= 5 or market_clock.holiday(cursor):
            continue
        if str(cursor) not in sessions:
            break
        days.append(str(cursor))
    days.reverse()
    bars = history(lab, days, extra)
    groups = defaultdict(list)
    rows = []
    for s in view["stocks"] + view.get("listingExtra", []):
        if (
            not (s.get("asof") or "").startswith(day)
            or not s.get("price")
            or not s.get("amount")
            or s.get("pct") is None
        ):
            continue
        if (s.get("dark_time") or "") > view["asof"][11:]:
            s = dict(s, dark=None, dark3=None, dark5=None)
        if (s.get("gs_time") or "") > view["asof"][11:]:
            s = dict(s, gs=None, activity=None)
        item = features(s, days, bars.get(s["code"], {}))
        rows.append(item)
        groups[item["sector"]].append(item)
    stats = summary(rows)
    state = regime(stats)
    sectors = []
    for name, group in groups.items():
        # A company announcement is not an industry-wide catalyst.
        related = [e for e in events if not e.get("code") and name in e["sectors"]]
        impact = min((e["impact"] for e in related if e["impact"] is not None), default=None)
        earnings = [
            fundamentals[s["code"]]["revenue"] for s in group if "revenue" in fundamentals.get(s["code"], {})
        ]
        growth = clip(50 + mid(earnings)) if len(earnings) >= max(3, len(group) / 2) else None
        sector = sector_signal(name, group, stats, impact, links.get(name), prosperity.get(name, growth))
        sectors.append(sector)
        for s in group:
            direct = [
                e["impact"]
                for e in events
                if e["impact"] is not None
                and (e.get("code") == s["code"] if e.get("code") else s["name"] in e["title"])
            ]
            s["finance"] = fundamentals.get(s["code"])
            assess(
                s,
                sector,
                min(direct + ([impact] if impact is not None else []), default=None),
                (s["finance"] or {}).get("score"),
                state,
            )
    from .research import metrics

    mood = metrics(rows, sectors, stats)
    rows.sort(key=lambda s: (-s["score"], s["code"]))
    sectors.sort(key=lambda s: -s["score"])
    return dict(
        version=VERSION,
        mood=mood,
        asof=view["asof"],
        stats=stats,
        state=state,
        sectors=sectors,
        rows=rows,
        amount=sum(s["amount"] for s in rows),
        up=sum(s["streak"] > 0 for s in rows),
        down=sum(s["pct"] <= -limit(s["code"]) + 0.2 for s in rows),
        streak=max((s["streak"] for s in rows), default=0),
    )
