"""HKEX equity directory and public Tencent HK quotes, isolated from A-share signals."""

import io
import json
import re
import threading
import time
import zipfile
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import quotes

_DIRECTORY = 'https://www.hkex.com.hk/eng/services/trading/securities/securitieslists/ListOfSecurities.xlsx'
_NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
_INDICES = {'hkHSI': '恒生指数', 'hkHSCEI': '恒生中国企业指数', 'hkHSTECH': '恒生科技指数'}
_LOCK = threading.Lock()
_CONNECT_LOCK = threading.Lock()
_CN = timezone(timedelta(hours=8))
_ERRORS = quotes._ERRORS + (zipfile.BadZipFile, ET.ParseError)


def directory(raw):
    """Read the official XLSX using only the standard library; exclude derivatives/ETPs."""
    with zipfile.ZipFile(io.BytesIO(raw)) as book:
        strings = [''.join(t.itertext()) for t in ET.fromstring(book.read('xl/sharedStrings.xml')).findall('m:si', _NS)]
        sheet = ET.fromstring(book.read('xl/worksheets/sheet1.xml'))
    items = {}
    for row in sheet.findall('m:sheetData/m:row', _NS):
        cells = {}
        for cell in row:
            value = cell.find('m:v', _NS)
            if value is not None and value.text is not None:
                cells[re.sub(r'\d', '', cell.get('r', ''))] = strings[int(value.text)] if cell.get('t') == 's' else value.text
        code = cells.get('A', '')
        if cells.get('C') != 'Equity' or not re.fullmatch(r'\d{5}', code):
            continue
        items[code] = dict(code=code, name=cells['B'], board=cells.get('D', ''),
                           currency=cells.get('Q', ''), lot=cells.get('E', ''), isin=cells.get('F', ''))
    if len(items) < 2000:
        raise ValueError('港交所股票名录不完整')
    return list(items.values())


def _num(raw):
    try:
        return quotes._number(raw)
    except (ValueError, TypeError, OverflowError):
        return None


def parse_quotes(raw, symbols):
    result = {}
    for symbol, body in re.findall(r'v_(hk[0-9A-Z]+)="([^"]*)"', raw.decode('gb18030')):
        f = body.split('~')
        if symbol not in symbols or len(f) < 46 or f[2] != symbol[2:] or not f[1]:
            continue
        try:
            stamp = datetime.strptime(f[30], '%Y/%m/%d %H:%M:%S').isoformat(' ')
        except ValueError:
            continue
        price = _num(f[3])
        # Zero/empty prices are not synthetic zero-price quotes (e.g. suspended/unlisted).
        if price is None or price <= 0:
            continue
        item = dict(code=symbol[2:], name=f[1], asof=stamp, price=price,
                    previous=_num(f[4]), open=_num(f[5]), high=_num(f[33]), low=_num(f[34]),
                    change=_num(f[31]), pct=_num(f[32]), currency=f[75] if len(f) > 75 else '')
        if symbol not in _INDICES:
            # HK fields differ from A shares: volume is shares, amount is native currency,
            # turnover is field 43; field 38 is NOT turnover. Caps are in 100m currency units.
            item.update(volume=_num(f[6]), amount=_num(f[37]), turnover=_num(f[43]))
            for key, raw_cap in zip(('floatCap', 'totalCap'), f[44:46]):
                cap = _num(raw_cap)
                item[key] = cap * 1e8 if cap is not None and cap > 0 else None
        result[symbol] = item
    return result


def _batch(symbols):
    try:
        return parse_quotes(quotes._get(quotes._QT + ','.join(symbols), timeout=5), symbols)
    except _ERRORS:
        return {}


def _load(path):
    try:
        return json.loads(path.read_text(encoding='utf8'))
    except (OSError, ValueError):
        return {}


def _save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False), encoding='utf8')
    temporary.replace(path)


def industries(data_dir):
    """Independent daily company-industry cache; never invent a classification."""
    path = data_dir / 'hongkong-industries.json'
    cached = _load(path)
    if time.time() - cached.get('fetched', 0) < 86400:
        return cached, False
    try:
        def page(number):
            url = ('https://datacenter.eastmoney.com/securities/api/data/v1/get?'
                   'reportName=RPT_HK_ORGPROFILE&columns=SECURITY_CODE,INDUSTRY'
                   '&pageSize=500&sortColumns=SECURITY_CODE&sortTypes=1&pageNumber=' + str(number))
            payload = json.loads(quotes._get(url, timeout=12))
            if not payload.get('success') or not payload.get('result', {}).get('data'):
                raise ValueError('港股行业分类不可用')
            return payload['result']
        first = page(1)
        pages = int(first['pages'])
        if not 1 <= pages <= 30:
            raise ValueError('港股行业分页异常')
        rows = list(first['data'])
        with ThreadPoolExecutor(4) as pool:
            for result in pool.map(page, range(2, pages + 1)):
                rows.extend(result['data'])
        if len(rows) != first['count']:
            raise ValueError('港股行业分类不完整')
        mapping = {r['SECURITY_CODE']: r['INDUSTRY'].strip() for r in rows
                   if re.fullmatch(r'\d{5}', r.get('SECURITY_CODE', '')) and r.get('INDUSTRY', '').strip()}
        if len(mapping) < 2000:
            raise ValueError('港股行业分类覆盖不足')
        cached = dict(items=mapping, fetched=time.time())
        _save(path, cached)
        return cached, False
    except _ERRORS:
        return cached, True


def _connect_get(url, timeout=12):
    headers = {'User-Agent':'Mozilla/5.0', 'Referer':'https://www.sse.com.cn/' if 'query.sse.com.cn' in url else 'https://www.szse.cn/'}
    with urlopen(Request(url, headers=headers), timeout=timeout) as response:
        return response.read()


def connect_membership(data_dir):
    """Union of official Shanghai/Shenzhen buy-and-sell southbound lists, daily cache."""
    with _CONNECT_LOCK:
        path = data_dir / 'hongkong-connect.json'
        cached = _load(path)
        if time.time() - cached.get('fetched', 0) < 86400:
            return cached, False
        try:
            def read(url):
                return json.loads(_connect_get(url, timeout=12))
            sh = read('https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_JYFW_HGT_XXPL_BDZQQD_L&isPagination=true&pageHelp.pageSize=2000&pageHelp.pageNo=1')
            sh_rows = sh['result']
            if len(sh_rows) != int(sh['pageHelp']['total']):
                raise ValueError('沪港通名单不完整')
            def sz_page(n):
                return read('https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=SGT_GGTBDQD&TABKEY=tab1&PAGENO=' + str(n))[0]
            sz = sz_page(1)
            count = int(sz['metadata']['pagecount'])
            if not 1 <= count <= 150:
                raise ValueError('深港通分页异常')
            sz_rows = list(sz['data'])
            with ThreadPoolExecutor(4) as pool:
                for page in pool.map(sz_page, range(2, count + 1)):
                    sz_rows.extend(page['data'])
            if len(sz_rows) != int(sz['metadata']['recordcount']):
                raise ValueError('深港通名单不完整')
            sh_codes = {r['SECURITY_CODE'] for r in sh_rows if r.get('TRADE_FLAG') == '1'}
            sz_codes = {r['zqdm'] for r in sz_rows}
            if min(len(sh_codes), len(sz_codes)) < 300 or not all(re.fullmatch(r'\d{5}', c) for c in sh_codes | sz_codes):
                raise ValueError('港股通名单覆盖异常')
            cached = dict(items=sorted(sh_codes | sz_codes), fetched=time.time(),
                          dates=[sh_rows[0]['UPDATE_DATE'], sz['metadata']['subname']],
                          source='上交所 / 深交所港股通标的证券名单（可买卖）')
            _save(path, cached)
            return cached, False
        except _ERRORS + (KeyError, IndexError, TypeError):
            return cached, True


def classify(items, mapping):
    # HKEX ISIN identifies the same equity across currency counters.
    by_isin = {r['isin']: mapping[r['code']] for r in items
               if r.get('isin') and r['code'] in mapping}
    for row in items:
        row['sector'] = mapping.get(row['code']) or by_isin.get(row.get('isin')) or '未分类'


def query(data_dir, force=False):
    """30-second independent cache; stale snapshots survive upstream failure."""
    with _LOCK:
        path = data_dir / 'hongkong.json'
        cached = _load(path)
        if not force and time.time() - cached.get('fetched', 0) < 30 and cached.get('chartVersion') == 1:
            return cached
        try:
            listing_path = data_dir / 'hongkong-directory.json'
            listing = _load(listing_path)
            directory_stale = False
            if time.time() - listing.get('fetched', 0) >= 86400:
                try:
                    listing = dict(items=directory(quotes._get(_DIRECTORY, timeout=12)), fetched=time.time())
                    _save(listing_path, listing)
                except _ERRORS:
                    if not listing.get('items'):
                        raise
                    directory_stale = True
            symbols = ['hk' + r['code'] for r in listing['items']] + list(_INDICES)
            batches = [symbols[i:i + 80] for i in range(0, len(symbols), 80)]
            prices = {}
            with ThreadPoolExecutor(6) as pool:
                for batch in pool.map(_batch, batches):
                    prices.update(batch)
            count = sum('hk' + row['code'] in prices for row in listing['items'])
            if not count or (cached.get('quoted', 0) > 0 and count < cached['quoted'] * 0.9):
                raise ValueError('港股行情源暂不可用或覆盖明显下降')
            items = [dict(row, **{k: v for k, v in prices.get('hk' + row['code'], {}).items() if k != 'code' and (k != 'currency' or v)},
                          missing='hk' + row['code'] not in prices) for row in listing['items']]
            classification, sector_stale = industries(data_dir)
            classify(items, classification.get('items', {}))
            index_rows = [dict(prices[s]) for s in _INDICES if s in prices]
            with ThreadPoolExecutor(3) as pool:
                charts = list(pool.map(lambda s: chart_data(data_dir, s, force=force), ['hk' + r['code'] for r in index_rows]))
            for row, chart in zip(index_rows, charts):
                row['minute'] = chart
            result = dict(chartVersion=1, sectorCovered=sum(r['sector'] != '未分类' for r in items),
                          sectorStale=sector_stale, sectorAt=classification.get('fetched'),
                          sectorSource='东方财富公司行业分类', items=items, indices=index_rows,
                          total=len(items), quoted=count, partial=count < len(items), stale=False,
                          directoryStale=directory_stale, directoryAt=listing['fetched'],
                          fetched=time.time(), at=datetime.now(_CN).strftime('%Y-%m-%d %H:%M:%S'),
                          source='港交所股票名录 · 腾讯公开行情',
                          message='公开行情可能延迟；停牌、无报价及接口缺失不计作平盘。')
            _save(path, result)
            return result
        except _ERRORS:
            if cached.get('items'):
                return dict(cached, stale=True, message='更新失败，显示上次港股快照，请留意每只股票的行情时间。')
            return dict(items=[], indices=[], total=0, quoted=0, stale=True, message='港股数据暂不可用，请稍后刷新重试。')


def parse_minutes(day):
    """HK trading hours and share units differ from mainland minute feeds."""
    date = datetime.strptime(day['date'], '%Y%m%d').date().isoformat()
    points = {}
    for raw in day.get('data', []):
        try:
            fields = raw.split()
            stamp = fields[0]
            datetime.strptime(stamp, '%H%M')
            if not ('0930' <= stamp <= '1200' or '1300' <= stamp <= '1610'):
                continue
            price = _num(fields[1])
            if price is None or price <= 0:
                continue
            points[stamp] = dict(time=stamp[:2] + ':' + stamp[2:], price=price)
        except (ValueError, TypeError, IndexError):
            continue
    if not points:
        raise ValueError('暂无港股分时数据')
    return dict(date=date, previous=_num(day.get('prec')), points=[points[k] for k in sorted(points)])


def chart_data(data_dir, symbol, kind='minute', force=False):
    if symbol not in _INDICES and not re.fullmatch(r'hk\d{5}', symbol):
        raise ValueError('港股代码无效')
    if kind not in ('minute', 'daily'):
        raise ValueError('港股图表周期无效')
    path = data_dir / f'hongkong-{symbol}-{kind}.json'
    old = _load(path)
    ttl = 30 if kind == 'minute' else 300
    if not force and time.time() - old.get('fetched', 0) < ttl:
        return old
    try:
        if kind == 'minute':
            payload = json.loads(quotes._get('https://web.ifzq.gtimg.cn/appstock/app/day/query?code=' + symbol, timeout=8))
            days = payload['data'][symbol]['data']
            latest = max(days, key=lambda d: d['date'])
            result = parse_minutes(latest)
        else:
            # Use only price OHLC here; HK index/stock volume units are not interchangeable.
            bars = quotes._daily(symbol, 250, 'day', '')
            result = dict(bars=[{k: row[k] for k in ('date', 'open', 'close', 'high', 'low')} for row in bars])
            if not bars:
                raise ValueError('暂无港股日K数据')
        result.update(fetched=time.time(), stale=False)
        _save(path, result)
        return result
    except _ERRORS:
        return dict(old, stale=True, message='图表更新失败，显示缓存数据。' if old else '行情源暂未提供图表数据。')


def detail(data_dir, code, force=False):
    symbol = 'hk' + code
    index_name = _INDICES.get(symbol)
    if not index_name and not re.fullmatch(r'\d{5}', code):
        raise ValueError('港股代码无效')
    snapshot = _load(data_dir / 'hongkong.json')
    if index_name:
        row = next((r for r in snapshot.get('indices', []) if r['code'] == code), {})
    else:
        if not snapshot.get('items'):
            snapshot = query(data_dir)
        row = next((r for r in snapshot.get('items', []) if r['code'] == code), None)
        if row is None:
            raise ValueError('未在当前港交所股票名录中找到该代码')
    with ThreadPoolExecutor(3) as pool:
        minute_job = pool.submit(chart_data, data_dir, symbol, 'minute', force)
        daily_job = pool.submit(chart_data, data_dir, symbol, 'daily', force)
        fresh = _batch([symbol]).get(symbol)
        minute, daily = minute_job.result(), daily_job.result()
    quote = dict(row)
    if fresh:
        quote.update({k:v for k,v in fresh.items() if k != 'currency' or v})
        quote['missing'] = False
    if index_name:
        quote.pop('minute', None)
        quote.update(code=code, name=index_name, instrumentType='index', missing=quote.get('price') is None)
        return dict(quote=quote, quoteStale=not bool(fresh), minute=minute, daily=daily,
                    source='腾讯公开行情', message='指数以点位展示；公开行情可能延迟。')
    connect, connect_stale = connect_membership(data_dir)
    quote['stockConnect'] = code in connect.get('items', []) if connect.get('items') else None
    quote['connectStale'] = connect_stale
    quote['connectDates'] = connect.get('dates', [])
    quote['connectSource'] = connect.get('source', '')
    return dict(quote=quote, quoteStale=not bool(fresh), minute=minute, daily=daily,
                source='港交所股票名录 · 腾讯公开行情', message='公开行情可能延迟；日K为不复权价格。')
