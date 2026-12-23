"""Derived evidence. Only completed sessions may enter the analogue library."""

from contextlib import closing
from datetime import timedelta, date
import json
import math
import re
from statistics import median, mean
from . import sources, ledger
from .signals import mid, clip, limit


def patterns(seq):
    # Rebase closes to today's price; division cancels ex-rights jumps.
    prices = [1.0]
    for factor, _ in seq[:-1]:
        prices.append(prices[-1] / factor)
    labels = []
    if len(prices) >= 21:
        if prices[0] > max(prices[1:21]):
            labels.append("突破前20日收盘高点")
        if prices[0] < min(prices[1:21]):
            labels.append("跌破前20日收盘低点")
        if mean(prices[:5]) > mean(prices[:10]) > mean(prices[:20]):
            labels.append("均线多头")
        if max(prices[:5]) / min(prices[:5]) < 1.03 and max(prices[:20]) / min(prices[:20]) > 1.1:
            labels.append("波动收缩")
    return labels


def metrics(rows, sectors, stats):
    for s in rows:
        d = s["dark"]
        m = s["multiple"]
        p = s["pct"]
        labels = s["patterns"]
        if m and m >= 1.5 and p >= 2:
            labels.append("放量上涨")
        if m and m < 0.8 and p < 0:
            labels.append("缩量回调")
        if d is not None and d * p < 0:
            labels.append("价跌资增" if d > 0 else "价涨资减")
        if (
            s["dark5"] is not None
            and s["dark3"] is not None
            and s["dark5"] > s["dark3"] > 0
            and abs(s["returns"]["5"]) <= 3
        ):
            labels.append("资金潜伏")
        if s["dark3"] and s["dark5"] and s["dark3"] / 3 > (s["dark5"] - s["dark3"]) / 2 > 0:
            labels.append("流入提速")
    ranked = sorted((s for s in rows if s["dark"] is not None), key=lambda s: -s["dark"])
    for i, s in enumerate(ranked, 1):
        s["flowRank"] = i
    groups = {x["name"]: [] for x in sectors}
    for s in rows:
        groups[s["sector"]].append(s)
    for x in sectors:
        g = groups[x["name"]]
        flows = [s["dark"] for s in g if s["dark"] is not None]
        positive = sorted([d for d in flows if d > 0], reverse=True)
        x.update(
            net=sum(flows) if flows else None,
            flowCount=len(flows),
            concentration=round(100 * sum(positive[:3]) / sum(positive), 1) if positive else None,
            crowd=(
                round(100 * sum((s["returns"]["7"] or 0) > 10 for s in g) / max(1, x["stats"][3]["count"]), 1)
                if x["stats"][3]["count"]
                else None
            ),
        )
        for s in g:
            if (
                x["relative"]
                and x["relative"] > 0
                and x["stage"] not in ("退潮", "分歧")
                and s["dark5"]
                and s["dark5"] > 0
                and s["returns"]["5"] < x["stats"][2]["change"]
            ):
                s["patterns"].append("板块补涨观察")
    newhigh = sum("突破前20日收盘高点" in s["patterns"] for s in rows)
    newlow = sum("跌破前20日收盘低点" in s["patterns"] for s in rows)
    up = sum(s["streak"] > 0 for s in rows)
    down = sum(s["pct"] <= -limit(s["code"]) + 0.2 for s in rows)
    parts = [
        stats[0]["breadth"],
        stats[0]["breadth"],
        stats[1]["breadth"],
        stats[2]["breadth"],
        100 * up / (up + down) if up + down else None,
        100 * newhigh / (newhigh + newlow) if newhigh + newlow else None,
    ]
    value = round(mean(v for v in parts if v is not None), 1) if rows else None
    return dict(
        value=value,
        high=newhigh,
        low=newlow,
        phase=(
            "待同步"
            if value is None
            else ["冰点", "偏冷", "震荡", "偏强", "高温", "过热"][
                sum(value >= n for n in (15, 35, 55, 75, 90))
            ]
        ),
    )


def analogues(lab, s, day):
    target = [s["returns"][str(n)] for n in (1, 3, 5, 7)]
    if None in target:
        raise ValueError("当前缺少连续七日行情")
    table = "bj_prices" if s["board"] == "北交所" else "prices"
    with closing(lab.connect()) as db:
        dates = db.execute(
            "SELECT day,benchmark,price AS index_open,n FROM sessions LEFT JOIN benchmark_open USING(day) WHERE day<? ORDER BY day DESC LIMIT 1250",
            (day,),
        ).fetchall()[::-1]
        if not dates:
            return dict(cases=[], summary=[], days=0)
        bars = {}
        for offset in range(0, len(dates), 500):
            days = [r["day"] for r in dates[offset : offset + 500]]
            marks = ",".join("?" for _ in days)
            for bar in db.execute(
                f"SELECT * FROM {table} WHERE code=? AND day IN ({marks})", (s["code"], *days)
            ):
                bars[bar["day"]] = bar
        cases = []
        for i in range(len(dates) - 8, 5, -1):
            window = dates[i - 6 : i + 8]
            if any(not r["n"] or r["day"] not in bars for r in window):
                continue
            seq = [bars[r["day"]] for r in window[:7]]
            if any(not b["prev"] for b in seq):
                continue
            moves = [
                round(100 * (math.prod(b["close"] / b["prev"] for b in seq[-n:]) - 1), 2)
                for n in (1, 3, 5, 7)
            ]
            distance = math.sqrt(mean((a - b) ** 2 / n for a, b, n in zip(moves, target, (1, 3, 5, 7))))
            if distance > 2:
                continue
            try:
                lab.sessions(db, window[0]["day"], window[-1]["day"])
            except ValueError:
                continue
            result = ledger.settle(s, window[7:], bars)
            cases.append(dict(day=dates[i]["day"], distance=round(distance, 2), moves=moves, **result))
    cases = sorted(cases, key=lambda c: c["distance"])[:50]
    summary = []
    for n in ("1", "3", "5", "7"):
        vals = [c["returns"][n] for c in cases if n in c["returns"]]
        if not vals:
            continue
        summary.append(
            dict(
                n=n,
                count=len(vals),
                avg=round(mean(vals), 2),
                median=mid(vals),
                win=round(100 * sum(v > 0 for v in vals) / len(vals), 1),
                worst=min(vals),
            )
        )
    return dict(days=len(dates), cases=cases, summary=summary)


def enrich(path, db, report, now):
    rows = report["rows"]
    day = report["asof"][:10]
    previous = db.execute(
        "SELECT payload FROM reports WHERE formal=1 AND stamp<? ORDER BY stamp DESC LIMIT 1", (day,)
    ).fetchone()
    last = json.loads(previous[0]) if previous else {}
    old = {s["name"]: s for s in last.get("rotation", [])}
    for x in report["sectors"]:
        prev = old.get(x["name"], {})
        x.update(
            prior=prev.get("stage"),
            priorNet=prev.get("net"),
            duration=1 + prev.get("duration", 1) if prev.get("stage") == x["stage"] else 1,
        )
    report["baseline"] = last.get("asof")
    concepts = sources.read(path / "concepts.json")
    report["conceptDate"] = concepts.get("date")
    report["concepts"] = (
        {n: codes for n, codes in concepts.get("groups", {}).items() if 2 <= len(codes) <= 500}
        if concepts.get("date", "") <= day
        else {}
    )
    feed = sources.read(path / "research-feed.json") if report["feed"] else {}
    institution = sources.read(path / "research-institution.json")
    daily = institution["items"] if sources.fresh(institution.get("asof"), now, 24) else {}
    for s in rows:
        detail = daily.get(s["code"])
        if detail and str(now.date() - timedelta(days=5)) <= detail["day"] <= day:
            s["institution"] = detail
    events = []
    stamps = []
    for source in ("RPT_LIFT_STAGE", "RPT_PUBLIC_BS_APPOIN"):
        data = sources.read(path / (source + ".json"))
        if sources.fresh(data.get("asof"), now, 24):
            stamps.append(data["asof"])
            events.extend(e for e in data["items"] if str(now.date()) <= e["date"])
    for e in (feed.get("calendar") or []) if isinstance(feed.get("calendar"), list) else []:
        if not isinstance(e, dict) or not re.fullmatch(r"https://[^\s]+", str(e.get("url", ""))):
            continue
        try:
            delta = (date.fromisoformat(e["date"]) - now.date()).days
        except (KeyError, ValueError, TypeError):
            continue
        if 0 <= delta <= 30 and e.get("title"):
            events.append(dict(date=e["date"], title=str(e["title"])[:160], url=e["url"], code=e.get("code")))
    report["calendar"] = sorted(events, key=lambda e: e["date"])[:8000]
    report["quality"] = [
        dict(name=name, count=count, at=stamp)
        for name, count, stamp in [
            ("A 股行情", len(rows), report["asof"]),
            ("连续 60 日", report["stats"][5]["count"], day),
            ("当日资金（含估算）", sum(s["dark"] is not None for s in rows), day),
            (
                "财务样本",
                sum(bool(s["finance"]) for s in rows),
                sources.read(path / "research-finance.json").get("asof"),
            ),
            ("新闻与公告", len(report["events"]), next((e["time"] for e in report["events"]), None)),
            ("概念分组", len(report["concepts"]), report["conceptDate"]),
            ("机构参与与估值", sum("institution" in s for s in rows), institution.get("asof")),
            ("未来事件", len(report["calendar"]), max(stamps, default=None)),
        ]
        + [
            (m["name"] + "有效同业组", sum(p["valid"] for p in m["peers"]), m.get("at"))
            for m in report["markets"]
        ]
    ]


def bulletin(db, report):
    stamp = report["generated"]
    hm = stamp[11:16]
    day = stamp[:10]
    kind = next(
        (
            k
            for a, b, k in [
                ("08:30", "09:30", "盘前"),
                ("11:35", "13:00", "午间"),
                ("15:30", "23:00", "盘后"),
            ]
            if a <= hm < b
        ),
        None,
    )
    if not kind:
        return
    if kind == "午间" and report["asof"][11:16] < "11:30":
        return
    picks = [s for s in report["rows"] if s["eligible"]][:5]
    data = dict(
        kind=kind,
        generated=stamp,
        asof=report["asof"],
        state=report["state"],
        mood=report["mood"],
        version=report["version"],
        sectors=[
            s["name"]
            for s in report["sectors"]
            if s["count"] >= 3 and (s["relative"] or 0) > 0 and s["stage"] != "退潮"
        ][:3],
        picks=[{k: s[k] for k in ("code", "name", "score", "modes", "counter")} for s in picks],
        events=[e for e in report["events"] if e["impact"] is not None][:6],
        calendar=report["calendar"][:5],
    )
    with db:
        db.execute(
            "INSERT OR IGNORE INTO briefs VALUES(?,?,?)", (day, kind, json.dumps(data, ensure_ascii=False))
        )
