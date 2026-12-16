"""Public US equities snapshots. Kept separate from A-share signals and calendars."""
import csv
import io
import json
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.parse import quote
from urllib.request import Request, urlopen

from hongkong import _load
import quotes

_LOCK = threading.Lock()
_SYMBOL = re.compile(r'[A-Z][A-Z0-9.\-]{0,14}')
_HEADERS = {'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json,text/plain,*/*',
            'Referer': 'https://www.nasdaq.com/'}
_BASE = 'https://www.nasdaqtrader.com/dynamic/SymDir/'
_SCREENER = 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=25000&download=true'
_SECTORS = {'Technology':'科技', 'Finance':'金融', 'Health Care':'医疗保健', 'Energy':'能源',
            'Consumer Discretionary':'可选消费', 'Consumer Staples':'必需消费', 'Industrials':'工业',
            'Basic Materials':'基础材料', 'Real Estate':'房地产', 'Utilities':'公用事业',
            'Telecommunications':'电信', 'Miscellaneous':'其他'}
_INDICES = [('^DJI', '道琼斯指数'), ('^IXIC', '纳斯达克指数'), ('^GSPC', '标普500指数')]
_ERRORS = quotes._ERRORS + (KeyError, IndexError, csv.Error)


def _save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.' + uuid.uuid4().hex + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False), encoding='utf8')
    temporary.replace(path)


def _get(url):
    with urlopen(Request(url, headers=_HEADERS), timeout=15) as response:
        return response.read()


def number(value):
    try:
        n = float(re.sub(r'[$,%\s,]', '', str(value)))
        return n if n == n and abs(n) != float('inf') else None
    except (ValueError, TypeError):
        return None


def directory(nasdaq, other):
    """Official symbols; exclude tests, ETFs, preferred, warrants, rights and units."""
    result = {}
    for raw, is_nasdaq in [(nasdaq, True), (other, False)]:
        for row in csv.DictReader(io.StringIO(raw.decode('utf-8-sig')), delimiter='|'):
            code = row.get('Symbol' if is_nasdaq else 'ACT Symbol', '')
            name = row.get('Security Name', '')
            if (not _SYMBOL.fullmatch(code) or row.get('Test Issue') != 'N' or row.get('ETF') != 'N'
                    or (not is_nasdaq and row.get('Exchange') != 'N')
                    or re.search(r'\b(warrants?|rights?|units?|preferred|preference|debentures?|notes?|bonds?)\b', name, re.I)):
                continue
            result[code] = dict(code=code, name=name, board='Nasdaq' if is_nasdaq else 'NYSE', currency='USD')
    if len(result) < 2000:
        raise ValueError('美股官方证券目录不完整')
    return result


def parse_snapshot(payload, listing):
    rows = payload['data']['rows']
    if not isinstance(rows, list) or not rows:
        raise ValueError('美股行情源没有返回股票')
    prices = {r['symbol'].replace('/', '.'): r for r in rows}
    items = []
    for code, stock in listing.items():
        row = prices.get(code, {})
        price = number(row.get('lastsale'))
        change = number(row.get('netchange'))
        sector = row.get('sector') or ''
        items.append(dict(stock, name=row.get('name') or stock['name'], market='US', price=price if price and price > 0 else None,
                          change=change, pct=number(row.get('pctchange')), volume=number(row.get('volume')),
                          previous=price-change if price is not None and change is not None else None,
                          totalCap=number(row.get('marketCap')), sector=_SECTORS.get(sector, sector or '未分类'),
                          industry=row.get('industry') or '', missing=price is None or price <= 0))
    if sum(not r['missing'] for r in items) < len(items) * .8:
        raise ValueError('美股报价覆盖不足，保留上次快照')
    return items


def parse_chart(payload, daily=False):
    data = payload['chart']['result'][0]
    meta = data['meta']
    # The source supplies the EST/EDT offset for this chart session.
    tz = timezone(timedelta(seconds=meta.get('gmtoffset', -18000)))
    regular = meta.get('currentTradingPeriod', {}).get('regular') or {}
    # Use the source session boundary (including early closes) when it matches the chart day.
    last_date = datetime.fromtimestamp(stamps_last, tz).date() if (stamps_last := (data.get('timestamp') or [None])[-1]) else None
    session_matches = bool(regular.get('start') and datetime.fromtimestamp(regular['start'], tz).date() == last_date)
    session_start = datetime.fromtimestamp(regular['start'], tz).strftime('%H:%M') if session_matches else '09:30'
    session_end = datetime.fromtimestamp(regular['end'], tz).strftime('%H:%M') if session_matches and regular.get('end') else '16:00'
    stamps = data.get('timestamp') or []
    values = data.get('indicators', {}).get('quote', [{}])[0]
    points, bars = [], []
    def field(key, i):
        values_for_key = values.get(key) or []
        return number(values_for_key[i]) if i < len(values_for_key) else None
    for i, stamp in enumerate(stamps):
        close = field('close', i)
        if close is None or close <= 0:
            continue
        at = datetime.fromtimestamp(stamp, tz)
        if daily:
            bar = {key: field(key, i) for key in ('open', 'high', 'low')}
            if any(v is None or v <= 0 for v in bar.values()):
                continue
            bars.append(dict(bar, date=at.strftime('%Y-%m-%d'), close=close,
                             volume=field('volume', i)))
        elif at.date() == last_date and session_start <= at.strftime('%H:%M') <= session_end:
            points.append(dict(time=at.strftime('%H:%M'), price=close, timestamp=stamp))
    stamp = meta.get('regularMarketTime')
    price = number(meta.get('regularMarketPrice'))
    previous = number(meta.get('chartPreviousClose') if not daily else meta.get('previousClose'))
    # chartPreviousClose on a one-year chart is NOT yesterday's closing price.
    pct = number(meta.get('regularMarketChangePercent'))
    if daily:
        previous = None
    elif price is not None and previous and pct is None:
        pct = (price / previous - 1) * 100
    periods = meta.get('currentTradingPeriod') or {}
    now = time.time()
    session = '休市 / 非交易时段'
    for key, label in [('pre', '盘前'), ('regular', '盘中'), ('post', '盘后')]:
        period = periods.get(key) or {}
        if period.get('start', 0) <= now < period.get('end', 0):
            session = label
    return dict(points=points, bars=bars[-250:], previous=previous, sessionStart=session_start, sessionEnd=session_end,
                date=datetime.fromtimestamp(stamps[-1], tz).strftime('%Y-%m-%d') if stamps else '',
                quote=dict(price=price, previous=previous, pct=pct,
                           change=price-previous if price is not None and previous is not None else None,
                           open=next((field('open', i) for i in range(len(stamps)) if field('open', i) is not None), None) if not daily else None, high=number(meta.get('regularMarketDayHigh')), low=number(meta.get('regularMarketDayLow')),
                           volume=number(meta.get('regularMarketVolume')), currency=meta.get('currency', 'USD'),
                           name=meta.get('longName') or meta.get('shortName'), session=session,
                           asof=datetime.fromtimestamp(stamp, tz).strftime('%Y-%m-%d %H:%M:%S') + ' ' + meta.get('timezone', 'ET') if stamp else None))


def chart_data(data_dir, symbol, daily=False, force=False):
    key = symbol.replace('^', 'INDEX-')
    path = data_dir / ('us-chart-' + key + ('-daily' if daily else '-minute') + '.json')
    cached = _load(path)
    if not force and cached.get('schema') == 2 and time.time() - cached.get('fetched', 0) < (1800 if daily else 60):
        return cached
    try:
        remote = symbol.replace('.', '-')
        url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + quote(remote, safe='')
        url += '?interval=1d&range=1y' if daily else '?interval=1m&range=1d&includePrePost=false'
        result = parse_chart(json.loads(_get(url)), daily)
        if not result['bars' if daily else 'points']:
            raise ValueError('图表数据为空')
        result.update(fetched=time.time(), stale=False, schema=2, source='Yahoo Finance chart / 1d' if daily else 'Yahoo Finance chart / 1m', sourceUrl=url)
        _save(path, result)
        return result
    except _ERRORS:
        return dict(cached, stale=True, message='图表更新失败，显示缓存；无缓存时不绘图。')


def query(data_dir, force=False):
    with _LOCK:
        path = data_dir / 'usmarket.json'
        cached = _load(path)
        if not force and time.time()-cached.get('fetched', 0) < 60:
            return cached
        try:
            listing_path = data_dir / 'us-directory.json'
            listing = _load(listing_path)
            directory_stale = False
            if time.time()-listing.get('fetched', 0) >= 86400:
                try:
                    with ThreadPoolExecutor(2) as pool:
                        raw = list(pool.map(_get, [_BASE+'nasdaqlisted.txt', _BASE+'otherlisted.txt']))
                    listing = dict(items=directory(*raw), fetched=time.time())
                    _save(listing_path, listing)
                except _ERRORS:
                    if not listing.get('items'):
                        raise
                    directory_stale = True
            items = parse_snapshot(json.loads(_get(_SCREENER)), listing['items'])
            if cached.get('quoted', 0) and sum(not r['missing'] for r in items) < cached['quoted'] * .9:
                raise ValueError('美股报价覆盖明显下降，保留上次快照')
            indices = []
            with ThreadPoolExecutor(3) as pool:
                charts = list(pool.map(lambda p: chart_data(data_dir, p[0], force=force), _INDICES))
            for (code, name), chart in zip(_INDICES, charts):
                indices.append(dict(chart.get('quote', {}), code=code, name=name, minute=chart))
            result = dict(items=items, indices=indices, total=len(items), quoted=sum(not r['missing'] for r in items),
                          stale=False, directoryStale=directory_stale, fetched=time.time(),
                          at=datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC'),
                          source='Nasdaq 官方证券目录及股票筛选行情 · Yahoo Finance 图表',
                          message='公开行情可能延迟；列表未提供逐股报价时间，所示为抓取时间，非实时成交时间。')
            _save(path, result)
            return result
        except _ERRORS:
            return dict(cached, items=cached.get('items', []), indices=cached.get('indices', []), stale=True,
                        message='美股行情同步失败，保留最近有效快照；首次加载失败请重试。')


def detail(data_dir, code, force=False):
    code = code.strip().upper()
    index_name = dict(_INDICES).get(code)
    if not index_name and not _SYMBOL.fullmatch(code):
        return dict(error='无效美股代码')
    # Restrict chart requests to our official Nasdaq / NYSE equity universe.
    snapshot = _load(data_dir / 'usmarket.json')
    if not index_name and not snapshot.get('items'):
        snapshot = query(data_dir)
    row = dict(code=code, name=index_name, board='美国指数', currency='USD', instrumentType='index') if index_name else next((r for r in snapshot.get('items', []) if r['code'] == code), None)
    if row is None:
        return dict(error='未在 Nasdaq / NYSE 股票目录找到此代码')
    with ThreadPoolExecutor(2) as pool:
        minute, daily = list(pool.map(lambda d: chart_data(data_dir, code, d, force), [False, True]))
    live = {k: v for k, v in minute.get('quote', {}).items() if v is not None}
    if index_name:
        live['name'] = index_name
    result = dict(row, **live)
    result['missing'] = result.get('price') is None
    if not live.get('asof'):
        result['asof'] = '列表抓取 ' + snapshot.get('at', '—') + '（非成交时间）'
    return dict(quote=result, quoteStale=minute.get('stale', True) or not live.get('price'), minute=minute, daily=daily,
                source='Yahoo Finance 指数行情与图表' if index_name else 'Nasdaq 股票筛选行情 · Yahoo Finance 图表',
                message=('指数按点位展示' if index_name else '美元计价') + ' · 时间为美东 EST/EDT；仅展示常规交易时段分时与源站日K（不使用 adjclose，拆股处理以源站为准）。公开行情可能延迟，不提供盘前盘后价格。')
