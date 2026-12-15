"""Compare independent reference values with raw daily bars without affecting live screens."""

import re
from contextlib import closing
from datetime import datetime

import formulas

METRICS = ("dark", "dark3", "dark5", "activity", "power")
BAR = ("open", "high", "low", "close", "prev", "amount")


def validate(rows, now):
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
        raise ValueError("请提供 1 至 1000 条参考记录")
    clean = []
    for index, row in enumerate(rows, 1):
        def fail(reason):
            raise ValueError(f"第 {index} 条：{reason}")

        if not isinstance(row, dict) or not re.fullmatch(r"(?:00|30|60|68)\d{4}", str(row.get("code", ""))):
            fail("仅支持沪深六位股票代码")
        stamp = f'{row.get("date","")} {row.get("time","15:00:00")}'
        try:
            dt = datetime.strptime(stamp, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            fail("请核对交易日期和时间")
        if stamp != dt.isoformat(" ") or dt > now.replace(tzinfo=None):
            fail("时间格式错误或晚于当前时间")
        data = dict(code=str(row["code"]), date=stamp[:10], time=stamp[11:])
        for key in (*METRICS, *BAR):
            x = row.get(key)
            if x is not None:
                if type(x) not in (int, float) or not -1e16 < x < 1e16:
                    fail(f"{key} 必须是有限数值")
                data[key] = x
        if not any(k in data for k in METRICS):
            fail("缺少参考指标")
        if any(k in data for k in BAR):
            if not formulas.valid(data) or not all(formulas.positive(data.get(k)) for k in ("amount", "prev")):
                fail("需提供有效的开高低收、昨收和成交额（元）")
        clean.append(data)
    return clean


def key(row):
    return row["date"], row["time"], row["code"]


def capture(rows, snap):
    # Freeze an exact live match at import so that later quotes cannot move the comparison.
    live = {s["code"]: s for s in snap["stocks"]}
    for row in rows:
        quote = live.get(row["code"])
        if "open" in row or not quote or quote.get("asof") != f'{row["date"]} {row["time"]}':
            continue
        bar = formulas.live_bar(quote)
        if formulas.valid(bar) and formulas.positive(bar.get("prev")) and formulas.positive(bar.get("amount")):
            row.update({k: bar[k] for k in BAR})


def combine(old, new):
    joined = {key(r): r for r in old}
    for r in new:
        joined[key(r)] = {**joined.get(key(r), {}), **r}
    if len(joined) > 3000:
        raise ValueError("样本库上限为 3000 条")
    return [joined[k] for k in sorted(joined, reverse=True)]


def calculate(row, db, sessions, recent, archive):
    code, day, clock = row["code"], row["date"], row["time"]
    bar = None
    if "open" in row:
        bar = row
    elif clock == "15:00:00":
        found = db.execute("SELECT * FROM prices WHERE day=? AND code=?", (day, code)).fetchone()
        if found:
            bar = dict(found)
    if not bar or not formulas.valid(bar):
        return {}, {}
    result = formulas.point(bar, bar.get("prev"))
    baseline = dict(dark=formulas.hxf_dark(bar))
    dates = [d for d in sessions if d < day][-4:]
    if dates:
        if not set(dates + [day]).issubset(recent):
            try:
                archive.sessions(db, dates[0], day)
            except ValueError:
                return result, baseline
        before = db.execute("SELECT * FROM prices WHERE code=? AND day>=? AND day<? ORDER BY day",
                            (code, dates[0], day))
        history = {r["day"]: dict(r) for r in before}
        for output, estimate in ((result, formulas.estimate_dark), (baseline, lambda b, _: formulas.hxf_dark(b))):
            values = [estimate(history[d], history[d]["prev"]) if d in history else None for d in dates]
            values.append(output["dark"])
            for n in (3, 5):
                if len(values) >= n and None not in values[-n:]:
                    output[f"dark{n}"] = sum(values[-n:])
    return result, baseline


def report(rows, archive, snap):
    records = []
    recent = set(snap["indices"][0].get("sessions", []) if snap["indices"] else [])
    with closing(archive.connect()) as db:
        sessions = sorted({r[0] for r in db.execute("SELECT day FROM sessions")} | recent)
        for row in rows:
            computed, baseline = calculate(row, db, sessions, recent, archive)
            records.append(dict(reference=row, local=computed, baseline=baseline))
    return dict(records=records, formula="本地估算 v2", fields=METRICS)
