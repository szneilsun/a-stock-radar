"""Closing-session statistics and dated public news for a local review."""

import re
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from statistics import median

import limits
import research


def sector_stats(stocks):
    groups = defaultdict(list)
    for stock in stocks:
        sector = stock.get("sector")
        if sector and sector not in ("未分类", "未知", "其他"):
            groups[sector].append(stock)
    sectors = []
    for name, rows in groups.items():
        if len(rows) < 5:
            continue
        leader = max(rows, key=lambda s: s["amount"])
        sectors.append(
            dict(
                name=name,
                count=len(rows),
                up=sum(s["pct"] > 0 for s in rows),
                pct=sum(s["pct"] for s in rows) / len(rows),
                leader={k: leader[k] for k in ("name", "code", "pct")},
            )
        )
    sectors.sort(key=lambda s: s["pct"], reverse=True)
    return sectors


def summarize(snap):
    day = snap["asof"][:10]
    if snap["asof"][11:16] < "15:00" or not snap["stocks"]:
        raise ValueError("尚未收盘")
    changes = [s["pct"] for s in snap["stocks"]]
    sectors = sector_stats(snap["stocks"])
    flow = snap.get("marketTurnover") or {}
    if flow.get("clock") != "15:00":
        flow = dict(scope="沪深成交样本", amount=sum(s["amount"] for s in snap["stocks"]))
    indices = [{k: i[k] for k in ("code", "name", "price", "pct")} for i in snap["indices"]]
    return dict(
        day=day,
        asof=snap["asof"],
        indices=indices,
        flow=flow,
        up=sum(p > 0 for p in changes),
        down=sum(p < 0 for p in changes),
        flat=changes.count(0),
        median=median(changes),
        sectors=sectors,
    )


TOPICS = [
    ("政策", "国务院", r"国务院|财政部|发改委|商务部|工信部|税务总局"),
    ("货币", "央行", r"中国人民银行|中国央行|^央行|逆回购操作|降准"),
    ("监管", "证监会", r"证监会|上交所|深交所|北交所"),
    ("市场", "A股收评", r"A股收评|每日收评|收盘综述|沪指收"),
]


def enrich(report, cached, cutoff):
    day = report["day"]
    pools = dict(report.get("pools", {}))
    if cached.get("day") == day and cached.get("at", "") >= day + " 15:00":
        for kind in ("ZT", "ZB", "DT"):
            if kind in cached:
                pools[kind] = cached[kind]
    events = {e["url"]: e for e in report.get("allEvents", report.get("events", []))}
    failed = []
    with ThreadPoolExecutor(7) as pool:
        jobs = {k: pool.submit(limits.fetch, day, k) for k in ("ZT", "ZB", "DT") if k not in pools}
        news = [(topic, pattern, pool.submit(research.news, "", key)) for topic, key, pattern in TOPICS]
        for k, job in jobs.items():
            try:
                pools[k] = job.result()
            except Exception:
                failed.append({"ZT": "涨停", "ZB": "炸板", "DT": "跌停"}[k])
        for topic, pattern, job in news:
            try:
                items = job.result()
            except Exception:
                failed.append(topic + "要闻")
                continue
            for item in items:
                if item["time"][:10] != day or item["time"] > cutoff or not re.search(pattern, item["title"]):
                    continue
                events.setdefault(item["url"], dict(item, topic=topic))
    selected = []
    for topic, _, _ in TOPICS:
        rows = [e for e in events.values() if e["topic"] == topic]
        selected.extend(sorted(rows, key=lambda e: e["time"], reverse=True)[:2])
    report.update(
        events=sorted(selected, key=lambda e: e["time"], reverse=True),
        allEvents=sorted(events.values(), key=lambda e: e["time"], reverse=True),
        pools=pools,
        failed=failed,
        updated=cutoff,
    )
