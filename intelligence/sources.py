"""Read only cached quotes and timestamped, operator-supplied licensed feeds."""

import json
import re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from statistics import median

from .signals import clip

# Industry analogues, never an assertion of a supply or customer relationship.
PEERS = {
    "半导体": ("芯片|晶圆|半导体|英伟达|光刻机", "NVDA AMD TSM INTC AVGO", "00981 01347"),
    "通信设备": ("光模块|通信设备|算力", "ANET COHR LITE", "00763"),
    "消费电子": ("消费电子|智能手机|苹果公司", "AAPL", "01810 02382"),
    "软件开发": ("软件开发|大模型|云计算", "MSFT ORCL", "00700 09988"),
    "汽车整车": ("新能源车|电动汽车|汽车整车", "TSLA F GM", "01211 02015 09866"),
    "电池": ("锂电|动力电池|储能", "ALB QS", "03750"),
    "光伏设备": ("光伏|太阳能", "FSLR ENPH", "09686"),
    "银行": ("银行|降准|净息差", "JPM BAC", "01398 03988"),
    "证券": ("证券公司|券商", "GS MS", "06030"),
    "贵金属": ("黄金|金价|贵金属", "NEM GOLD", "01787"),
    "工业金属": ("工业金属|铜价|铝价", "FCX AA", "02899 02600"),
    "化学制药": ("创新药|化学制药", "LLY PFE", "01177 01093"),
}


def read(path):
    try:
        data = json.loads(path.read_text(encoding="utf8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def fresh(stamp, now, hours):
    try:
        value = datetime.fromisoformat(stamp)
        if value.tzinfo is None:
            value = value.replace(tzinfo=now.tzinfo)
        return timedelta() <= now - value <= timedelta(hours=hours)
    except (ValueError, TypeError):
        return False


def events(items, names, now):
    seen = {}
    for item in sorted((x for x in items if isinstance(x, dict)), key=lambda x: str(x.get("time"))):
        title, url = item.get("title", ""), item.get("url", "")
        if (
            not isinstance(title, str)
            or not title
            or not fresh(item.get("time"), now, 72)
            or not isinstance(url, str)
            or not re.fullmatch(r"https?://[a-zA-Z0-9.-]+/[^\s]*", url)
        ):
            continue
        key = re.sub(r"\W", "", title).lower()
        if not key or key in seen:
            continue
        related = [
            name
            for name in names
            if name and (name in title or name in PEERS and re.search(PEERS[name][0], title))
        ]
        source = item.get("source") or "来源待确认"
        tier = (
            "公告"
            if source in ("东方财富公告", "上交所", "深交所", "巨潮资讯", "北交所", "证监会")
            else (
                "媒体"
                if source
                in (
                    "新华社",
                    "财联社",
                    "人民财讯",
                    "证券时报",
                    "证券时报网",
                    "央视新闻",
                    "中国证券报",
                    "新华财经",
                    "每日经济新闻",
                    "21世纪经济报道",
                    "证券日报",
                    "中国基金报",
                )
                else "待核实"
            )
        )
        negative = re.search("立案|处罚|下调|亏损|减持|下滑|终止|不及预期|预减|制裁|限制出口", title)
        positive = re.search("增持|上调|预增|增长|突破|中标|扶持|降准|回购|获批", title)
        impact = (
            None
            if tier == "待核实"
            or re.search("否认|不涉及|传闻|澄清|不实|并未|辟谣", title)
            or not (negative or positive)
            else (20 if negative else 80) if tier == "公告" else (35 if negative else 65)
        )
        seen[key] = dict(
            title=title[:280],
            code=item.get("code"),
            time=item["time"],
            source=source,
            tier=tier,
            url=url,
            sectors=related,
            impact=impact,
            label="待判断" if impact is None else "风险线索" if negative else "正向线索",
        )
    return list(reversed(list(seen.values())))[:200]


def quote_fresh(stamp, now, us):
    if not stamp:
        return False
    try:
        zone = ZoneInfo("America/New_York") if us else now.tzinfo
        if stamp.endswith(" UTC"):
            zone = timezone.utc
        dt = datetime.fromisoformat(stamp[:19]).replace(tzinfo=zone)
        return timedelta() <= now - dt <= timedelta(hours=48)
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        return False


def foreign(path, now):
    markets, mapped = [], {}
    for i, (file, name) in enumerate([("usmarket", "美股"), ("hongkong", "港股")], 1):
        source = read(path / (file + ".json"))
        age = now.timestamp() - source.get("fetched", 0)
        usable = not source.get("stale") and 0 <= age <= 6 * 3600
        stocks = {s["code"]: s for s in source.get("items", []) if s.get("pct") is not None}
        peers = []
        for sector, group in PEERS.items():
            samples = [stocks[c] for c in group[i].split() if c in stocks]
            if not samples:
                continue
            move = round(median(s["pct"] for s in samples), 2)
            valid = usable and all(quote_fresh(s.get("asof"), now, i == 1) for s in samples)
            peers.append(
                dict(sector=sector, move=move, codes=" / ".join(s["code"] for s in samples), valid=valid)
            )
            if valid:
                mapped.setdefault(sector, []).append(move)
        markets.append(
            dict(
                name=name,
                at=source.get("at"),
                usable=usable,
                peers=peers,
                source=source.get("source"),
                indices=[{k: s.get(k) for k in ("name", "pct", "asof")} for s in source.get("indices", [])],
            )
        )
    return markets, {k: clip(50 + median(v) * 8) for k, v in mapped.items()}


def collect(path, view, now):
    markets, links = foreign(path, now)
    extra = read(path / "research-feed.json")
    items = read(path / "research-notices.json").get("items", [])
    for n in range(4):
        items.extend(read(path / f"session-headlines-{now.date()-timedelta(days=n)}.json").get("items", []))
    items.extend(read(path / "session-news.json").get("items", []))
    valid = fresh(extra.get("asof"), now, 24) and bool(extra.get("source"))
    if valid:
        items.extend(extra.get("events", []) if isinstance(extra.get("events"), list) else [])

    def scores(key):
        if not isinstance(extra.get(key), dict):
            return {}
        return (
            {k: v for k, v in extra.get(key, {}).items() if type(v) in (int, float) and 0 <= v <= 100}
            if valid
            else {}
        )

    names = sorted({s["sector"] for s in view["stocks"] if s.get("sector")})
    finance = read(path / "research-finance.json")
    details = finance.get("items", {}) if fresh(finance.get("asof"), now, 168) else {}
    fundamentals = {
        c: dict(row, period=finance["period"])
        for c, row in details.items()
        if row["notice"] < str(now.date())
    }
    fundamentals.update({c: dict(score=v, source=extra["source"]) for c, v in scores("fundamentals").items()})
    return dict(
        events=events(items, names, now),
        links=links,
        fundamentals=fundamentals,
        prosperity=scores("prosperity"),
    ), dict(markets=markets, feed={k: extra.get(k) for k in ("asof", "source", "macro")} if valid else None)
