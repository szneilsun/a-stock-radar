"""A 股收盘信号筛选。回测统计独立信号样本，非组合收益，不计交易成本。"""

from collections import Counter
from datetime import datetime, time, timedelta, timezone
from math import isfinite


def _positive(value):
    return value is not None and value > 0


def _negative(value):
    return value is not None and value < 0


def _sector(value):
    if isinstance(value, str) and value.strip() not in ("", "-", "--", "未知", "未分类"):
        return value.strip()
    return None


_POOLS = {
    "latent": ("暗盘潜伏", "连续3个交易日暗盘净流入，当日涨幅在0%至2%之间（含两端）"),
    "hidden_in": ("明卖暗买", "明盘净额 < 0 且暗盘净额 > 0"),
    "hidden_out": ("明买暗卖", "明盘净额 > 0 且暗盘净额 < 0"),
    "accelerate": ("暗盘加速", "连续3个交易日暗盘净流入且净额逐日严格递增"),
    "reverse": ("暗盘反转", "前一交易日暗盘净额 < 0，当日 > 0"),
    "institution": ("机构启动", "前一交易日活跃度 < 6，当日活跃度 >= 6"),
    "gs": ("GS启动", "当日出现 G 信号"),
    "triple": ("三指标共振", "当日出现 G 信号、活跃度 >= 6 且暗盘净额 > 0"),
    "sector": ("板块共振", "当日暗盘净流入且同行业至少3只股票暗盘净流入（含本股）"),
    "divergence": ("资金背离", "当日下跌且连续3个交易日暗盘净流入"),
}
STRATEGIES = {key: spec[0] for key, spec in _POOLS.items()}
RULES = {key: spec[1] for key, spec in _POOLS.items()}
_QUOTE = ("name", "price", "pct", "change", "amount", "turnover", "sector", "floatCap", "totalCap", "asof", "volumeMultiple", "previous", "open", "high", "low", "volume", "pe")
_INDICATORS = (
    "power",
    "time",
    "dark",
    "light",
    "gs",
    "activity",
    "source",
    "dark_time",
    "gs_time",
    "dark_source",
    "gs_source",
)


def _number(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value):
        return value
    return None


def _ratio(dark, amount):
    return dark * 100 / amount if dark is not None and _positive(_number(amount)) else None


def _closed(row, group, limit):
    # Store.all_rows() 的 time 是两组中较晚的时间，只有旧版单时间记录才可回退。
    split = "dark_time" in row or "gs_time" in row
    stamp = row.get(group + "_time" if split else "time")
    if not isinstance(stamp, str) or len(stamp) != 8:
        return False
    try:
        return time(15) <= time.fromisoformat(stamp) <= limit
    except (ValueError, TypeError):
        return False


def _pools(item, window, prior_activity, counts):
    dark, light, activity = item["dark"], item["light"], item["activity"]
    pct = _number(item["pct"])
    positive = _positive(dark)
    three = positive and item["streak"] >= 3
    active = activity is not None and activity >= 6
    g = item["gs"] == "G"
    hits = {
        "latent": three and pct is not None and 0 <= pct <= 2,
        "hidden_in": positive and _negative(light),
        "hidden_out": _negative(dark) and _positive(light),
        "accelerate": three and window[-3] < window[-2] < dark,
        "reverse": positive and len(window) >= 2 and window[-2] < 0,
        "institution": active and prior_activity is not None and prior_activity < 6,
        "gs": g,
        "triple": g and active and positive,
        "sector": positive and counts[_sector(item["sector"])] >= 3,
        "divergence": three and _negative(pct),
    }
    return [key for key, hit in hits.items() if hit]


def _daily_pct(series, day, prior):
    close = _number(series[day].get("close"))
    prev = series.get(prior)
    base = _number(prev.get("close")) if _tradable(prev) else None
    if _positive(close) and _positive(base):
        return round((close - base) * 100 / base, 10)
    return None


def _features(rows, calendar, quotes=None, bars=None, now=None):
    """按市场日递推，每个 (日期, 代码) 最多发出一次；quotes 仅用于最后一天。"""
    by_day = {}
    for row in rows:
        by_day.setdefault(row["date"], {})[row["code"]] = row
    previous = {}
    now = now or _now()
    today = now.date().isoformat()
    for i, day in enumerate(calendar):
        snapshots = by_day.get(day, {})
        live = quotes is not None and i == len(calendar) - 1
        market = quotes if live else {}
        limit = now.time() if day == today else time.max
        current = {}
        pending = []
        counts = Counter()
        for code in dict.fromkeys((*market, *snapshots)):
            row = snapshots.get(code, {})
            if bars is not None and not _tradable(bars.get(code, {}).get(day)):
                continue
            dark_ready = live or _closed(row, "dark", limit)
            gs_ready = live or _closed(row, "gs", limit)
            dark = _number(row.get("dark")) if dark_ready else None
            activity = _number(row.get("activity")) if gs_ready else None
            window, run, prior_activity = previous.get(code, ((), 0, None))
            if dark is None:
                window, run = (), 0
            else:
                window = (*window[-4:], dark)
                run = run + 1 if dark > 0 else 0
            current[code] = window, run, activity
            if quotes is not None and not live:
                continue
            quote = market.get(code, {})
            item = {key: quote.get(key) for key in _QUOTE}
            for key in ("name", "sector"):
                item[key] = item[key] or row.get(key)
            item.update({key: row.get(key) for key in _INDICATORS})
            item.update(code=code, date=day)
            if bars is not None:
                item["pct"] = _daily_pct(bars[code], day, calendar[i - 1] if i else None)
            light = _number(row.get("light")) if dark_ready else None
            item.update(
                dark=dark,
                light=light,
                activity=activity,
                gs=row.get("gs") if gs_ready else None,
                dark3=sum(window[-3:]) if len(window) >= 3 else None,
                dark5=sum(window) if len(window) == 5 else None,
                streak=run if dark is not None else None,
                ratio=_ratio(dark, item["amount"]),
                total=dark + light if dark is not None and light is not None else None,
            )
            sector = _sector(item["sector"])
            if _positive(dark) and sector:
                counts[sector] += 1
            pending.append((item, window, prior_activity))
        for item, window, prior_activity in pending:
            item["pools"] = _pools(item, window, prior_activity, counts)
            yield i, item
        # 缺席一天即中断；streak 只计可确认的连续正流入天数。
        previous = current


def screen(rows, stocks, calendar):
    """stocks 视为 calendar 最后一日快照。无日历时仅展示行情，不推测指标日期。"""
    quotes = {stock["code"]: stock for stock in stocks}
    dates = calendar or [None]
    return [item for _, item in _features(rows if calendar else (), dates, quotes)]


def _now():
    return datetime.now(timezone(timedelta(hours=8)))


def _tradable(bar):
    return bar is not None and _positive(_number(bar.get("volume")))


def backtest(rows, histories, strategy, days, start, end, *, calendar=None):
    """独立信号样本，非组合。信号及退出均在闭区间内，允许用 start 前数据预热。

    可显式提供市场 calendar，否则用全市场 histories 日期并集，无法识别全市场漏日。
    days=1 表示次日开盘至同日收盘。停牌不顺延。涨幅按相邻市场交易日收盘价计算。
    """
    if strategy not in _POOLS:
        raise ValueError("未知策略: %s" % strategy)
    if type(days) is not int or days < 1:
        raise ValueError("days 必须为正整数")
    now = _now()
    today = now.date().isoformat()
    clock = now.strftime("%H:%M:%S")
    bars = {}
    for code, history in histories.items():
        bars[code] = {bar["date"]: bar for bar in history}
    if calendar is None:
        calendar = sorted({day for series in bars.values() for day in series})
    dates = [
        d for d in calendar if (not end or d <= end) and (d < today or (d == today and clock >= "15:00:00"))
    ]
    trades = []
    for i, item in _features(rows, dates, bars=bars, now=now):
        if i + days >= len(dates):
            break
        code, day = item["code"], item["date"]
        if (start and day < start) or strategy not in item["pools"]:
            continue
        series = bars[code]
        entry_day, exit_day = dates[i + 1], dates[i + days]
        first, last = series.get(entry_day), series.get(exit_day)
        if not (_tradable(first) and _tradable(last)):
            continue
        entry, exit_price = _number(first.get("open")), _number(last.get("close"))
        if not (_positive(entry) and _positive(exit_price)):
            continue
        trades.append(
            dict(
                code=code,
                date=day,
                entryDate=entry_day,
                exitDate=exit_day,
                entry=entry,
                exit=exit_price,
                pct=(exit_price - entry) * 100 / entry,
            )
        )
    count = len(trades)
    return dict(
        trades=trades,
        count=count,
        winRate=sum(t["pct"] > 0 for t in trades) * 100 / count if count else None,
        avgPct=sum(t["pct"] for t in trades) / count if count else None,
    )
