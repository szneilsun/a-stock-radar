"""Public CNInfo universe, Tencent quotes and Eastmoney financial-report sectors."""

import json
import math
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.client import HTTPException
from statistics import median
from time import monotonic
from urllib.request import Request, urlopen

_LIST = "https://www.cninfo.com.cn/new/data/szse_stock.json"
_QT = "https://qt.gtimg.cn/q="
_DAY = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param="
_NEW_DAY = "https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get?param="
_MINUTE = "https://web.ifzq.gtimg.cn/appstock/app/minute/query?code="
_REPORT = (
    "https://datacenter-web.eastmoney.com/api/data/v1/get?"
    "reportName=RPT_LICO_FN_CPD&columns=SECURITY_CODE,BOARD_NAME"
    "&pageSize=500&sortColumns=SECURITY_CODE&sortTypes=1"
)
_INDICES = ("sh000001", "sz399001", "sz399006", "sh000680")
INDEX_CODE = re.compile(r"(?:sh000|sz399|sz970|sz980)[0-9]{3}|bj899050")
_ERRORS = (OSError, HTTPException, ValueError, KeyError, TypeError, IndexError)

# Curated business labels supplement the industry feed.
_GROUPS = {
    "白酒": "600519 000858 000568 600809 002304 000596 603369",
    "食品饮料": "600887 603288 000895 600600",
    "农牧": "002714 000876",
    "银行": "000001 600036 601398 601288 601939 601988 601166 600000 600919",
    "证券": "600030 300059 601688 601211 600999",
    "保险": "601318 601628 601601 601336",
    "半导体": "688981 688012 002371 603501 603986 688256 688041 688008 603893 300782",
    "消费电子": "002475 002241 300433 600745 601138",
    "通信": "000063 600941 601728 600050 300308 300502 300394",
    "软件": "002230 600570 600588 688111 300033 300454",
    "计算机设备": "000977 603019 002415 000938",
    "汽车": "002594 600104 601633 000625 600660 601127 601689",
    "锂电池": "300750 300014 002460 002466 002812 002709",
    "光伏": "601012 600438 300274 688599 002129",
    "电力设备": "600406 300124 600089 601877 002202",
    "电力": "600900 600905 601985 003816 600011",
    "煤炭": "601088 601225 600188 601898",
    "石油石化": "601857 600028 600938 002493",
    "有色金属": "601899 603993 600362 601600 600547 600111",
    "钢铁": "600019 000708 000932",
    "化工": "600309 002601 002064 600426",
    "医药": "600276 603259 000538 600436 300122 300760 300015 002007",
    "家电": "000333 000651 600690 002050",
    "机械设备": "600031 000425 000157 601100",
    "交通运输": "601919 002352 601111 600009 601006 601816",
    "建筑建材": "601668 601800 601390 600585 002271",
    "房地产": "600048 000002 001979 600515",
    "传媒": "002027 300413 002555 002517",
    "旅游零售": "601888 600754 601933",
}
_SECTOR = {code: group for group, codes in _GROUPS.items() for code in codes.split()}


def _get(url, timeout=4):
    with urlopen(Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=timeout) as r:
        return r.read()


def _symbol(code):
    if not isinstance(code, str):
        raise ValueError("Expected a six-digit security code")
    code = code.lower()
    if code in _INDICES:
        return code
    match = re.fullmatch(r"(sh|sz)?((?:60|68|00|30)[0-9]{4})", code)
    if not match:
        raise ValueError("Invalid A-share code")
    market, digits = match.groups()
    prefix = "sh" if digits.startswith("6") else "sz"
    if market and market != prefix:
        raise ValueError("Inconsistent exchange")
    return prefix + digits


def _universe(initials=None):
    try:
        rows = json.loads(_get(_LIST))["stockList"]
        symbols = {
            _detail_symbol(r["code"])
            for r in rows
            if r.get("category") == "A股" and re.fullmatch(r"(?:60|68|00|30)[0-9]{4}|920[0-9]{3}", r["code"])
        }
        if len(symbols) >= 4500:
            if initials is not None:
                initials.update(
                    {
                        r["code"]: r["pinyin"].lower()
                        for r in rows
                        if r.get("category") == "A股" and r.get("pinyin")
                    }
                )
            return sorted(symbols)
    except _ERRORS:
        pass
    return []


def _last_universe(previous):
    codes = set(previous.get("initials", {}))
    codes.update(row["code"] for key in ("stocks", "listingExtra") for row in previous.get(key, []))
    return sorted(_detail_symbol(c) for c in codes if re.fullmatch(r"(?:60|68|00|30)[0-9]{4}|920[0-9]{3}", c))


def _number(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite quote")
    return number


def _sectors(stamp, pool, deadline):
    # Use the latest quarter whose statutory reporting window has closed.
    year, month = int(stamp[:4]), int(stamp[5:7])
    if month < 5:
        period = f"{year - 1}-09-30"
    else:
        period = f"{year}-" + ("03-31" if month < 9 else "06-30" if month < 11 else "09-30")

    def page(n):
        if monotonic() >= deadline:
            return {}
        try:
            url = f"{_REPORT}&pageNumber={n}&filter=(REPORTDATE%3D%27{period}%27)"
            return json.loads(_get(url, timeout=2))["result"] or {}
        except _ERRORS:
            return {}

    first = page(1)
    sectors = {}
    for response in [first, *pool.map(page, range(2, min(first.get("pages", 1), 20) + 1))]:
        for row in response.get("data") or []:
            name = row.get("BOARD_NAME")
            if name and name != "-":
                sectors[row["SECURITY_CODE"]] = name.rstrip("Ⅱ")
    return sectors


def _quotes(symbols, delisted=None):
    text = _get(_QT + ",".join(symbols)).decode("gb18030")
    result = {}
    for symbol, body in re.findall(r'v_((?:sh|sz|bj)[0-9]{6})="([^"]*)"', text):
        f = body.split("~")
        if symbol not in symbols or len(f) < 33 or f[2] != symbol[2:] or not f[1]:
            continue
        try:
            stamp = datetime.strptime(f[30], "%Y%m%d%H%M%S").isoformat(" ")
            index = INDEX_CODE.fullmatch(symbol)
            # Delisted securities can still carry today's timestamp and a last price.
            if not index and len(f) > 40 and f[40] == "D":
                if delisted is not None:
                    delisted.add(symbol)
                continue
            item = dict(
                code=symbol if index else f[2],
                name=f[1],
                price=_number(f[3]),
                change=_number(f[31]),
                pct=_number(f[32]),
            )
            if item["price"] <= 0:
                continue
            if len(f) > 37:
                parts = f[35].split("/")
                item.update(
                    asof=stamp,
                    previous=_number(f[4] or 0),
                    open=_number(f[5] or 0),
                    high=_number(f[33] or 0),
                    low=_number(f[34] or 0),
                    volume=_number(f[6] or 0),
                    amount=_number(parts[2]) if len(parts) > 2 and parts[2] else _number(f[37]) * 10000,
                )
            if not index:
                # Field 35 is price/lots/yuan; field 37 is rounded in 10,000 yuan.
                item.update(turnover=_number(f[38]), sector=_SECTOR.get(f[2], "未分类"))
                if len(f) > 49:
                    try:
                        ratio = _number(f[49])
                        if ratio > 0:
                            item["volumeMultiple"] = ratio
                    except (ValueError, TypeError):
                        pass
                # Tencent field 39 is PE (TTM), matching rank API's pe_ttm.
                # Do not substitute annualized (field 52) or static (field 53) PE.
                if len(f) > 39:
                    try:
                        pe = _number(f[39])
                        if pe != 0:  # Zero is a provider placeholder for unavailable PE.
                            item["pe"] = pe
                    except (ValueError, TypeError):
                        pass
                for key, raw in zip(("floatCap", "totalCap"), f[44:46]):
                    try:
                        cap = _number(raw)
                        if cap > 0:
                            item[key] = round(cap * 1e8)
                    except ValueError:
                        pass
                if len(f) > 48 and f[34] and f[48]:
                    try:
                        low, floor = _number(f[34]), _number(f[48])
                        item["openedDown"] = 0 < low == floor < item["price"]
                        if "ST" in item["name"].upper():
                            high, ceiling = _number(f[33]), _number(f[47])
                            if 0 < floor < ceiling:
                                if item["price"] == floor:
                                    item["stPool"] = "DT"
                                elif item["price"] == ceiling:
                                    item["stPool"] = "ZT"
                                elif high == ceiling > item["price"]:
                                    item["stPool"] = "ZB"
                    except ValueError:
                        pass
            result[symbol] = stamp, item
        except _ERRORS:
            continue
    return result


def index_directory():
    base = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center."
    count = int(json.loads(_get(base + "getHQNodeStockCount?node=hs_s")))

    def page(i):
        return json.loads(_get(base + f"getHQNodeData?page={i}&num=100&sort=symbol&asc=1&node=hs_s"))

    items = {}
    with ThreadPoolExecutor(3) as pool:
        for rows in pool.map(page, range(1, (count + 99) // 100 + 1)):
            for row in rows:
                code = row["symbol"]
                if not INDEX_CODE.fullmatch(code):
                    continue
                price = _number(row["trade"] or 0)
                items[code] = dict(
                    code=code,
                    name=row["name"],
                    price=price or None,
                    pct=_number(row["changepercent"]) if price else None,
                    change=_number(row["pricechange"]) if price else None,
                    amount=_number(row["amount"] or 0),
                    volume=_number(row["volume"] or 0),
                )
    if not items or len(items) < count:
        raise ValueError("指数目录不完整")
    try:
        items["bj899050"] = _quotes(["bj899050"])["bj899050"][1]
    except _ERRORS:
        items["bj899050"] = dict(code="bj899050", name="北证50")
    return list(items.values())


def _daily(symbol, count, unit="day", adjust="qfq"):
    params = f"{symbol},{unit},,,{count}"
    urls = [f"{base}{params},{adjust}" for base in (_NEW_DAY, _DAY)]
    if INDEX_CODE.fullmatch(symbol) or not adjust:
        urls.append("https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=" + params)
    for url in urls:
        try:
            data = json.loads(_get(url))["data"][symbol]
            return _parse_bars(data, symbol, count, unit, adjust)
        except _ERRORS:
            if url == urls[-1]:
                raise


def _parse_bars(data, symbol, count, unit, adjust):
    rows = data.get(adjust + unit) or data.get(unit)
    if not rows:
        raise ValueError("No daily prices for " + symbol)
    bars = {}
    for row in rows:
        date = datetime.strptime(row[0], "%Y-%m-%d").date().isoformat()
        op, close, high, low, volume = map(_number, row[1:6])
        bars[date] = dict(date=date, open=op, high=high, low=low, close=close, volume=volume)
        if unit == "day" and not adjust and len(row) > 8 and row[8]:
            try:
                bars[date]["amount"] = _number(row[8]) * 10000
            except (TypeError, ValueError):
                pass
    return [bars[d] for d in sorted(bars)[-count:]]


def _detail_symbol(code):
    if isinstance(code, str) and INDEX_CODE.fullmatch(code):
        return code
    # Keep the market-wide universe limited to Shanghai and Shenzhen.
    return "bj" + code if isinstance(code, str) and re.fullmatch(r"920[0-9]{3}", code) else _symbol(code)


def _chart_count(symbol):
    # Warm up MA250 before the longest visible 250-bar stock window.
    return 250 if INDEX_CODE.fullmatch(symbol) else 500


def history(code):
    """Ascending daily bars, forward adjusted if available, volume in lots."""
    symbol = _detail_symbol(code)
    return _daily(symbol, _chart_count(symbol))


def price_series(code, unit, adjust):
    symbol = _detail_symbol(code)
    if unit == "five":
        url = "https://web.ifzq.gtimg.cn/appstock/app/day/query?code=" + symbol
        days = json.loads(_get(url))["data"][symbol]["data"]
        charts = []
        for d in sorted(days, key=lambda d: d["date"])[-5:]:
            try:
                chart = minute_series(code, d, _number(d["prec"]))
                if chart["points"]:
                    charts.append(chart)
            except _ERRORS:
                continue
        return charts
    if unit not in ("day", "week", "month", "year") or adjust not in ("qfq", "hfq", "raw"):
        raise ValueError("周期或复权方式无效")
    adj = "" if adjust == "raw" or INDEX_CODE.fullmatch(symbol) else adjust
    if unit != "year":
        return _daily(symbol, _chart_count(symbol), unit, adj)
    years = {}
    for bar in _daily(symbol, 600, "month", adj):
        key = bar["date"][:4]
        if key not in years:
            years[key] = bar.copy()
        else:
            y = years[key]
            y.update(
                date=bar["date"],
                close=bar["close"],
                high=max(y["high"], bar["high"]),
                low=min(y["low"], bar["low"]),
                volume=y["volume"] + bar["volume"],
            )
    return list(years.values())


def intraday(code, session=None):
    """Minute quotes with cumulative turnover in yuan and volume in 100-share lots."""
    symbol = _detail_symbol(code)
    if INDEX_CODE.fullmatch(code):
        try:
            charts = price_series(code, "five", "raw")
            if charts and (not session or charts[-1]["date"] == session):
                return charts[-1]
        except _ERRORS:
            pass
    payload = json.loads(_get(_MINUTE + symbol))["data"][symbol]
    return minute_series(code, payload["data"], _number(payload["qt"][symbol][4]))


def latest_intraday(code, now):
    """Select a real trading session using the server's Shanghai clock."""
    today = now.date().isoformat()
    opened = now.weekday() < 5 and (now.hour, now.minute) >= (9, 30)
    current = None
    if opened:
        try:
            current = intraday(code)
            if current["points"] and current["date"] == today:
                return current
        except _ERRORS:
            pass
    try:
        for chart in reversed(price_series(code, "five", "raw")):
            if chart["points"] and (chart["date"] < today or (opened and chart["date"] == today)):
                return chart
    except _ERRORS:
        pass
    if not opened:
        current = intraday(code)
    if current and current["points"] and current["date"] < today:
        return current
    raise ValueError("No available trading session")


def minute_series(code, series, previous):
    index = INDEX_CODE.fullmatch(code)
    day = datetime.strptime(series["date"], "%Y%m%d").date().isoformat()
    if previous <= 0:
        raise ValueError("Missing previous close")
    ticks = {}
    for line in series["data"]:
        stamp, price, quantity, *extra = line.split()
        amount = extra[0] if extra else 0
        if not ("0930" <= stamp <= "1130" or "1300" <= stamp <= "1500"):
            continue
        clock = datetime.strptime(stamp, "%H%M").strftime("%H:%M")
        price, quantity, amount = map(_number, (price, quantity, amount))
        if price > 0 and (quantity > 0 or index):
            ticks[clock] = price, quantity, amount
    # Tencent reports shares for some securities and lots for others.
    # Infer once per session from turnover / price, not from the code prefix.
    ratios = [a / q / p for p, q, a in ticks.values() if not index and a > 0]
    shares_per_unit = 1 if ratios and median(ratios) < 10 else 100
    points = []
    prior = 0
    for clock, (price, quantity, amount) in sorted(ticks.items()):
        if quantity < prior:
            raise ValueError("Invalid cumulative volume")
        # Index points are not share prices; component turnover cannot give a VWAP.
        avg = 0 if index else amount / (quantity * shares_per_unit)
        points.append(
            dict(
                time=clock,
                price=price,
                volume=(quantity - prior) * shares_per_unit / 100,
                avg=round(avg, 4) if price / 2 < avg < price * 2 else None,
            )
        )
        prior = quantity
    return dict(code=code, date=day, previous=previous, points=points)


def _market_minutes(symbol):
    """Cumulative (yuan, lots), keyed by session and minute."""
    points = {}
    try:
        if symbol == "bj899050":
            url = (
                "https://push2his.eastmoney.com/api/qt/stock/trends2/get?"
                "fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11&fields2=f51,f52,f53,f54,f55,f56,f57,f58"
                "&ndays=2&secid=0.899050"
            )
            totals = {}
            for line in json.loads(_get(url, timeout=3))["data"]["trends"]:
                fields = line.split(",")
                day, clock = fields[0].split()
                # Unlike Tencent, Eastmoney reports per-minute increments.
                amount, volume = totals.get(day, (0, 0))
                totals[day] = (amount + _number(fields[6]), volume + _number(fields[5]))
                points[day, clock] = totals[day]
        else:
            url = "https://web.ifzq.gtimg.cn/appstock/app/day/query?code=" + symbol
            for session in json.loads(_get(url, timeout=3))["data"][symbol]["data"][:2]:
                day = datetime.strptime(session["date"], "%Y%m%d").date().isoformat()
                for line in session["data"]:
                    clock, _, volume, amount = line.split()[:4]
                    points[day, clock[:2] + ":" + clock[2:]] = (_number(amount), _number(volume))
    except _ERRORS:
        return {}
    return points


def _turnover(stamp, sessions, sh, sz, bj):
    day = stamp[:10]
    previous = max((d for d in sessions if d < day), default=None)
    clocks = [t for d, t in sh.keys() & sz.keys() if d == day and t <= stamp[11:16]]
    if not clocks:
        return None
    clock = max(clocks)
    markets = [sh, sz]
    if (day, clock) in bj:
        markets.append(bj)
    amount, volume = map(sum, zip(*(m[day, clock] for m in markets)))
    old = None
    if all((previous, clock) in m for m in markets):
        old = sum(m[previous, clock][0] for m in markets)
    return dict(
        clock=clock,
        scope="三市" if len(markets) == 3 else "沪深两市",
        amount=amount,
        volume=volume,
        previous=previous,
        priorAmount=old,
    )


def index_spark(item, chart, previous):
    """Merge only matching session data; a failed poll must not erase earlier points."""
    day = item["asof"][:10]
    points = {}
    if previous.get("sparkDate") == day and previous.get("code") == item["code"]:
        points.update(zip(previous.get("sparkTimes", []), previous.get("spark", [])))
    if chart and chart["date"] == day:
        points.update((p["time"], p["price"]) for p in chart["points"])
    clock = item["asof"][11:16]
    if "09:30" <= clock <= "11:30" or "13:00" <= clock <= "15:00":
        if item["price"] > 0:
            points[clock] = item["price"]
    times = sorted(t for t in points if t <= clock)
    item.update(sparkTimes=times, sparkDate=day if times else None, spark=[points[t] for t in times])


_directory = {}


def indices_changed(previous):
    """One small request; incomplete probes cannot trigger a full download."""
    old = {item["code"]: item for item in previous}
    try:
        current = _quotes(_INDICES)
        if not all(code in current and "amount" in current[code][1] for code in _INDICES):
            return False
        return any(current[code][1][field] != old.get(code, {}).get(field)
                   for code in _INDICES for field in ("asof", "price", "amount"))
    except _ERRORS:
        return False


def snapshot(previous_snapshot=None):
    """Latest provider timestamp (China time), yuan amounts and percentage points."""
    deadline = monotonic() + 12
    with ThreadPoolExecutor(max_workers=9) as pool:
        market = pool.submit(_quotes, _INDICES)
        previous_snapshot = previous_snapshot or {}
        previous = {idx["code"]: idx for idx in previous_snapshot.get("indices", [])}
        prior_sessions = previous.get(_INDICES[0], {}).get("sessions", [])
        flows = [pool.submit(_market_minutes, s) for s in ("sh000001", "sz399001", "bj899050")]
        # Stock codes, pinyin and industry labels do not change on every quote tick.
        cached = monotonic() < _directory.get("expires", 0)
        initials = _directory["initials"] if cached else {}
        quotes = market.result()
        session_day = quotes[_INDICES[0]][0][:10]
        sessions = None if session_day in prior_sessions else pool.submit(_daily, _INDICES[0], 65)
        sparks = {s: pool.submit(intraday, s, quotes[s][0][:10]) for s in _INDICES if s in quotes}
        symbols = _directory["symbols"] if cached else _universe(initials)
        fallback = _directory["fallback"] if cached else not symbols
        if not symbols:
            symbols = _last_universe(previous_snapshot)
            initials = previous_snapshot.get("initials", {})
            if len(symbols) < 4500:
                raise ValueError("无法获取完整股票名录")

        def batch(group):
            delisted = set()
            if monotonic() < deadline:
                try:
                    return _quotes(group, delisted), len(delisted)
                except _ERRORS:
                    pass
            return {}, 0

        # Slow chart responses must not hold up the first batch of stock quotes.
        groups = [symbols[i : i + 300] for i in range(0, len(symbols), 300)]
        results = pool.map(batch, groups)
        indices, stamps = [], []
        for s in _INDICES:
            if s not in quotes:
                raise ValueError("Missing index " + s)
            stamp, item = quotes[s]
            # Card sparklines are the quote session's minute prices, never daily closes.
            try:
                chart = sparks[s].result()
            except _ERRORS:
                chart = None
            index_spark(item, chart, previous.get(s, {}))
            if s == _INDICES[0]:
                try:
                    item["sessions"] = [bar["date"] for bar in sessions.result()] if sessions else prior_sessions
                except _ERRORS:
                    item["sessions"] = prior_sessions
            indices.append(item)
            stamps.append(stamp)

        stocks, extra = [], []
        labels = _directory["labels"] if cached else {}
        if not cached:
            labels = {r["code"]: r["sector"] for r in previous_snapshot.get("stocks", []) if r.get("sector")}
            fresh_labels = _sectors(stamps[0], pool, deadline)
            labels.update(fresh_labels)
            ttl = 3600 if not fallback and fresh_labels else 60
            _directory.update(symbols=symbols, initials=initials, labels=labels, fallback=fallback,
                              expires=monotonic()+ttl)
        expected = len(symbols)
        for result, excluded in results:
            expected -= excluded
            for stamp, item in result.values():
                if stamp[:10] != stamps[0][:10]:
                    continue
                if item["code"].startswith("920") or item["amount"] <= 0:
                    extra.append(dict(item, date=stamp[:10], asof=stamp))
                    continue
                stamps.append(stamp)
                stocks.append(item)
    for stock in stocks + extra:
        code = stock["code"]
        if stock["sector"] != "白酒":
            stock["sector"] = labels.get(code, stock["sector"])
    stocks.sort(key=lambda item: item["amount"], reverse=True)
    turnover = (
        _turnover(max(stamps), indices[0]["sessions"], *(f.result() for f in flows))
        if indices[0]["sessions"]
        else None
    )
    return dict(
        asof=max(stamps),
        expected=expected,
        directoryFallback=fallback,
        indices=indices,
        stocks=stocks,
        listingExtra=extra,
        initials=initials,
        marketTurnover=turnover,
    )
