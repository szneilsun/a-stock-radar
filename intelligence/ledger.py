"""Immutable published lists; no backfilling signals from today's news."""

import json
import sqlite3
from contextlib import closing
from datetime import date, timedelta
from statistics import mean

from simulation import cents
from .signals import limit


def connect(path):
    db = sqlite3.connect(path / "research.sqlite", timeout=10)
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS reports(stamp TEXT PRIMARY KEY, formal INTEGER, payload TEXT);
        CREATE UNIQUE INDEX IF NOT EXISTS daily ON reports(substr(stamp,1,10)) WHERE formal=1;
        CREATE TABLE IF NOT EXISTS bj(day TEXT,code TEXT,prev REAL,close REAL,amount REAL,open REAL,PRIMARY KEY(day,code));
        CREATE TABLE IF NOT EXISTS briefs(day TEXT, kind TEXT, payload TEXT, PRIMARY KEY(day,kind));
        CREATE TABLE IF NOT EXISTS ai_reports(stamp TEXT PRIMARY KEY, state TEXT, payload TEXT);
        CREATE TABLE IF NOT EXISTS ai_requests(tick INTEGER);
        CREATE TABLE IF NOT EXISTS reviews(day TEXT PRIMARY KEY, content TEXT);
    """
    )
    return db


def save(db, report, formal):
    sample = {k: report[k] for k in ("asof", "generated", "version", "state", "stats", "markets", "feed")}
    sample["sectors"] = [s for s in report["sectors"] if s["count"] >= 3][:5]
    if formal:
        sample["rotation"] = [
            {k: s.get(k) for k in ("name", "stage", "duration", "net")} for s in report["sectors"]
        ]
    sample["picks"] = [s for s in report["rows"] if s["eligible"]][:15]
    sample["events"] = [
        e
        for e in report["events"]
        if any(
            s["code"] == e.get("code") or s["sector"] in e["sectors"] or s["name"] in e["title"]
            for s in sample["picks"]
        )
    ]
    with db:
        db.execute(
            "INSERT OR IGNORE INTO reports VALUES(?,?,?)",
            (report["generated"][:16], formal, json.dumps(sample, ensure_ascii=False)),
        )
        db.execute(
            "DELETE FROM reports WHERE formal=0 AND stamp<?",
            (str(date.fromisoformat(report["generated"][:10]) - timedelta(days=30)),),
        )
    return sample


def settle(s, dates, bars):
    out = dict(
        code=s["code"],
        name=s["name"],
        modes=s["modes"],
        status="待开盘",
        returns={},
        excess={},
        drawdown=None,
    )
    if not dates:
        return out
    nav = peak = 1
    dd = 0
    for n, d in enumerate(dates[:7], 1):
        day = d["day"]
        b = bars.get(day)
        if not b or not b["prev"] or not b["open"]:
            out["status"] = "缺行情或停牌，未结算"
            break
        bound = limit(s["code"]) / 100
        if n == 1:
            if b["open"] >= cents(b["prev"] * (1 + bound)) or "ST" in b["name"].upper():
                out["status"] = "开盘受限，不计入"
                break
            out.update(entry=day, price=b["open"])
        nav *= b["close"] / (b["open"] if n == 1 else b["prev"])
        peak = max(nav, peak)
        dd = min(dd, nav / peak - 1)
        out.update(drawdown=round(dd * 100, 2), status="跟踪中")
        if n not in (1, 3, 5, 7):
            continue
        if n > 1 and b["close"] <= cents(b["prev"] * (1 - bound)):
            out["status"] = "跌停未结算"
            continue
        # Day one is mark-to-market only (T+1); 15 bp round trip incl. slippage.
        value = round((nav - 1) * 100 - (0 if n == 1 else 0.15), 2)
        out["returns"][str(n)] = value
        if d["benchmark"] and dates[0]["index_open"]:
            out["excess"][str(n)] = round(value - (d["benchmark"] / dates[0]["index_open"] - 1) * 100, 2)
        if n == 7:
            out["status"] = "已结算"
    return out


def results(db, lab, cutoff):
    logs, trades = [], []
    with closing(lab.connect()) as archive:
        for stamp, payload in db.execute(
            "SELECT stamp,payload FROM reports WHERE formal=1 ORDER BY stamp DESC LIMIT 120"
        ):
            log = json.loads(payload)
            logs.append(
                dict(stamp=stamp, state=log["state"], count=len(log["picks"]), version=log["version"])
            )
            start = stamp[:10]
            dates = archive.execute(
                "SELECT sessions.*,price AS index_open FROM sessions LEFT JOIN benchmark_open USING(day) WHERE day>? AND day<=? ORDER BY day LIMIT 7",
                (start, cutoff),
            ).fetchall()
            for i, d in enumerate(dates):
                try:
                    lab.sessions(archive, start, d["day"])
                except ValueError:
                    dates = dates[:i]
                    break
            slots = ",".join("?" for _ in dates)
            for i, s in enumerate(log["picks"]):
                bars = {}
                if dates:
                    args = (s["code"], *(d["day"] for d in dates))
                    if s["code"].startswith("92"):
                        bars = {
                            d: dict(open=o, prev=p, close=c, name=s["name"])
                            for d, o, p, c in db.execute(
                                "SELECT day,open,prev,close FROM bj WHERE code=? AND day IN (" + slots + ")",
                                args,
                            )
                        }
                        bars.update(
                            {
                                r["day"]: r
                                for r in archive.execute(
                                    "SELECT * FROM bj_prices WHERE code=? AND day IN (" + slots + ")", args
                                )
                            }
                        )
                    else:
                        bars = {
                            r["day"]: r
                            for r in archive.execute(
                                "SELECT * FROM prices WHERE code=? AND day IN (" + slots + ")", args
                            )
                        }
                t = settle(s, dates, bars)
                if not dates and cutoff > start:
                    t["status"] = "等待连续日线"
                trades.append(dict(t, stamp=stamp, rank=i + 1))
    stats = []
    for mode in ("全部", "低位潜伏", "趋势启动", "强势回调", "事件驱动"):
        for n in ("1", "3", "5", "7"):
            subset = [t for t in trades if n in t["returns"] and (mode == "全部" or mode in t["modes"])]
            vals = [t["returns"][n] for t in subset]
            excess = [t["excess"][n] for t in subset if n in t["excess"]]
            stats.append(
                dict(
                    mode=mode,
                    n=n,
                    count=len(vals),
                    avg=round(mean(vals), 2) if vals else None,
                    win=round(100 * sum(v > 0 for v in vals) / len(vals), 1) if vals else None,
                    excess=round(mean(excess), 2) if excess else None,
                )
            )
    return dict(logs=logs, trades=trades, stats=stats)
