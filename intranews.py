"""Current-session breadth, morning index ranges and dated news."""

import re
from concurrent.futures import ThreadPoolExecutor
from statistics import median

import recap
import research


def market(snap):
    stamp = snap["asof"]
    day = stamp[:10]
    rows = [s for s in snap["stocks"] if s.get("asof", "")[:10] == day and s["amount"] > 0]
    if not rows or stamp[11:16] < "09:30":
        return None
    # Rank large moves by turnover, not by price change alone.
    active = sorted(rows, key=lambda s: s["amount"], reverse=True)
    movers = {}
    for key, sign in (("up", 1), ("down", -1)):
        movers[key] = [
            {k: s.get(k) for k in ("code", "name", "sector", "pct", "amount")}
            for s in active if sign * s["pct"] >= 5
        ][:6]
    flow = snap.get("marketTurnover") or {}
    if not flow.get("amount") or flow.get("clock", "") > stamp[11:16]:
        flow = dict(scope="沪深样本", clock=stamp[11:16], amount=sum(s["amount"] for s in rows))
    sectors = recap.sector_stats(rows)
    return dict(asof=stamp, up=sum(s["pct"] > 0 for s in rows), down=sum(s["pct"] < 0 for s in rows),
                flat=sum(s["pct"] == 0 for s in rows), median=median(s["pct"] for s in rows),
                movers=movers, flow=flow, strong=[s for s in sectors if s["pct"] > 0][:3],
                weak=[s for s in reversed(sectors) if s["pct"] < 0][:3])


def morning_indices(snap):
    day = snap["asof"][:10]
    cutoff = min("11:30", snap["asof"][11:16])
    result = []
    for idx in snap["indices"]:
        if idx.get("sparkDate") != day or not (idx.get("previous") or 0) > 0:
            continue
        points = [(t, p) for t, p in zip(idx["sparkTimes"], idx["spark"])
                  if "09:30" <= t <= cutoff and p and p > 0]
        if not points:
            continue
        clock, price = points[-1]
        prices = [p for _, p in points]
        result.append(dict(code=idx["code"], name=idx["name"], clock=clock, price=price,
                           pct=(price / idx["previous"] - 1) * 100, high=max(prices), low=min(prices),
                           first=prices[0], start=points[0][0], count=len(points)))
    return result


def outlook(indices, session):
    # Only use morning observations; never score a morning forecast with afternoon prices.
    base = next((i for i in indices if i["code"] == "sh000001"), None)
    if not base or base["count"] < 15 or base["high"] == base["low"]:
        return None
    aligned = [i for i in indices if i["clock"] == base["clock"]]
    if len(aligned) < 2:
        return None
    rising = sum(i["pct"] > 0 for i in aligned)
    falling = sum(i["pct"] < 0 for i in aligned)
    position = (base["price"] - base["low"]) / (base["high"] - base["low"])
    bias = "震荡分化"
    if rising > len(aligned) / 2 and position >= 0.65:
        bias = "震荡偏强"
    elif falling > len(aligned) / 2 and position <= 0.35:
        bias = "震荡偏弱"
    if session and ((bias == "震荡偏强" and session["down"] > session["up"]) or
                    (bias == "震荡偏弱" and session["up"] > session["down"])):
        bias = "指数与个股分化"
    return dict(bias=bias, rising=rising, falling=falling, count=len(aligned), position=round(position * 100),
                clock=base["clock"], high=base["high"], low=base["low"])


TOPICS = recap.TOPICS[:3] + [
    ("市场", "A股", r"A股|沪指|创业板|两市|三大指数"),
    ("市场", "午评", r"午评|午盘|早盘|午间收盘"),
    ("产业", "板块", r"板块|概念|产业链"),
    ("公司", "公告", r"公告|增持|减持|回购|重组|中标|停牌|复牌"),
]


def headlines(cutoff, cached):
    day = cutoff[:10]
    events = {}
    failed = set()
    with ThreadPoolExecutor(len(TOPICS)) as pool:
        jobs = [(topic, pattern, pool.submit(research.news, "", key)) for topic, key, pattern in TOPICS]
        for topic, pattern, job in jobs:
            try:
                for item in job.result():
                    if re.search(pattern, item["title"]):
                        events.setdefault(item["title"], dict(item, topic=topic))
            except Exception:
                failed.add(topic)
    for item in cached:
        events.setdefault(item["title"], item)
    current = [e for e in events.values() if e["time"][:10] == day and e["time"] <= cutoff]
    return dict(updated=cutoff, items=sorted(current, key=lambda e: e["time"], reverse=True)[:180],
                failed=sorted(failed))
