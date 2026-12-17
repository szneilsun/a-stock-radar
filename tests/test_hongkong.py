import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import hongkong


def quote(symbol='hk00700', price='342.4'):
    f = [''] * 78
    for i, value in {1:'腾讯控股', 2:symbol[2:], 3:price, 4:'345.4', 5:'339', 6:'15319438',
                     30:'2026/12/16 16:08:30', 31:'-3', 32:'-0.87', 33:'343.8', 34:'338.2',
                     37:'5232161966.74', 38:'0', 43:'1.62', 44:'31126.0711', 45:'31126.0711', 75:'HKD'}.items():
        f[i] = value
    return ('v_' + symbol + '="' + '~'.join(f) + '";').encode('gb18030')


class HongKongTests(unittest.TestCase):
    def test_hk_units_and_field_positions(self):
        row = hongkong.parse_quotes(quote(), ['hk00700'])['hk00700']
        self.assertEqual(row['code'], '00700')
        self.assertEqual(row['currency'], 'HKD')
        self.assertEqual(row['turnover'], 1.62)
        self.assertEqual(row['volume'], 15319438)
        self.assertEqual(row['amount'], 5232161966.74)
        self.assertAlmostEqual(row['totalCap'], 3112607110000)
        self.assertEqual(row['asof'], '2026-12-16 16:08:30')

    def test_missing_invalid_unrequested_and_indices(self):
        self.assertEqual(hongkong.parse_quotes(quote(price='0'), ['hk00700']), {})
        self.assertEqual(hongkong.parse_quotes(quote(price='nan'), ['hk00700']), {})
        self.assertEqual(hongkong.parse_quotes(quote(), ['hk00005']), {})
        row = hongkong.parse_quotes(quote('hkHSI'), ['hkHSI'])['hkHSI']
        self.assertNotIn('amount', row)  # index turnover fields have a different unit
        self.assertNotIn('volume', row)
        self.assertNotIn('turnover', row)

    def test_official_directory_excludes_derivatives_and_keeps_currencies(self):
        shared = ['Equity', 'Derivative Warrants', 'GEM', 'HKD', 'CNY', 'Company']
        rows = []
        for i in range(2001):
            rows.append(f'<row><c r="A{i}" t="str"><v>{i:05d}</v></c><c r="B{i}" t="s"><v>5</v></c>'
                        f'<c r="C{i}" t="s"><v>{int(i == 2000)}</v></c><c r="D{i}" t="s"><v>2</v></c>'
                        f'<c r="Q{i}" t="s"><v>{4 if i == 1999 else 3}</v></c></row>')
        raw = io.BytesIO()
        ns = hongkong._NS['m']
        with zipfile.ZipFile(raw, 'w') as z:
            z.writestr('xl/sharedStrings.xml', f'<sst xmlns="{ns}">'+''.join(f'<si><t>{s}</t></si>' for s in shared)+'</sst>')
            z.writestr('xl/worksheets/sheet1.xml', f'<worksheet xmlns="{ns}"><sheetData>'+''.join(rows)+'</sheetData></worksheet>')
        listing = hongkong.directory(raw.getvalue())
        self.assertEqual(len(listing), 2000)
        self.assertEqual(listing[-1]['currency'], 'CNY')
        self.assertEqual(listing[0]['code'], '00000')
        with self.assertRaises(ValueError):
            hongkong.directory(empty_book())

    def test_partial_snapshot_and_cache_then_failure(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            with patch.object(hongkong, 'directory', return_value=[dict(code='00700', name='T', currency='HKD'), dict(code='00005', name='H', currency='HKD')]), patch.object(hongkong.quotes, '_get', return_value=b'directory'), patch.object(hongkong, '_batch', return_value=hongkong.parse_quotes(quote(), ['hk00700'])):
                r = hongkong.query(path)
                self.assertEqual((r['total'], r['quoted'], r['partial']), (2, 1, True))
                self.assertTrue(r['items'][1]['missing'])
                self.assertNotIn('price', r['items'][1])
                self.assertFalse(r['stale'])
            with patch.object(hongkong, '_batch', side_effect=AssertionError('must use cache')):
                self.assertEqual(hongkong.query(path), r)
            with patch.object(hongkong, '_batch', return_value={}):
                failed = hongkong.query(path, True)
                self.assertTrue(failed['stale'])
                self.assertEqual(failed['items'], r['items'])
                self.assertEqual(json.loads((path/'hongkong.json').read_text()), r)

    def test_degraded_coverage_keeps_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            cached = dict(items=[dict(code='00700')], quoted=2000, fetched=0)
            (path/'hongkong.json').write_text(json.dumps(cached))
            listing = dict(items=[dict(code='00700', name='T')], fetched=hongkong.time.time())
            (path/'hongkong-directory.json').write_text(json.dumps(listing))
            with patch.object(hongkong, '_batch', return_value=hongkong.parse_quotes(quote(), ['hk00700'])):
                result = hongkong.query(path, True)
                self.assertTrue(result['stale'])
                self.assertEqual(result['quoted'], 2000)

    def test_industry_paging_cache_and_stale(self):
        rows = [dict(SECURITY_CODE=f'{i:05d}', INDUSTRY='银行') for i in range(2001)]
        def get(url, timeout):
            number = int(url.split('pageNumber=')[1])
            return json.dumps(dict(success=True, result=dict(pages=5, count=2001,
                data=rows[(number-1)*500:number*500]))).encode()
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            with patch.object(hongkong.quotes, '_get', side_effect=get):
                result, stale = hongkong.industries(path)
                self.assertFalse(stale)
                self.assertEqual(len(result['items']), 2001)
            with patch.object(hongkong.quotes, '_get', side_effect=AssertionError('cached')):
                self.assertEqual(hongkong.industries(path), (result, False))
            result['fetched'] = 0
            hongkong._save(path/'hongkong-industries.json', result)
            with patch.object(hongkong.quotes, '_get', side_effect=OSError):
                self.assertEqual(hongkong.industries(path), (result, True))
            with patch.object(hongkong.quotes, '_get', return_value=json.dumps(dict(success=True,
                    result=dict(pages=1, count=2001, data=rows[:500]))).encode()):
                self.assertEqual(hongkong.industries(path), (result, True))

    def test_classification_same_isin_and_unknown(self):
        items = [dict(code='00700', isin='T'), dict(code='80700', isin='T'), dict(code='00001'), dict(code='00002')]
        hongkong.classify(items, {'00700':'软件服务', '00001':'综合企业', '09999':'非当前名录'})
        self.assertEqual([r['sector'] for r in items], ['软件服务','软件服务','综合企业','未分类'])

    def test_hk_minute_hours_and_invalid_prices(self):
        chart = hongkong.parse_minutes(dict(date='20261216', prec='100', data=[
            '0930 101 100 10000', '1200 102 200 20000', '1230 103 300 30000',
            '1300 104 400 40000', '1608 105 500 50000', '1611 106 600 60000',
            '1559 nan', '1600 0', 'bad', '0930 101.5 100 10000']))
        self.assertEqual(chart['date'], '2026-12-16')
        self.assertEqual([p['time'] for p in chart['points']], ['09:30','12:00','13:00','16:08'])
        self.assertEqual(chart['points'][0]['price'], 101.5)
        self.assertNotIn('volume', chart['points'][0])

    def test_chart_cache_failure_and_invalid_code(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            payload = dict(data=dict(hkHSI=dict(data=[dict(date='20261216',prec='100',data=['0930 101'])])))
            with patch.object(hongkong.quotes, '_get', return_value=json.dumps(payload).encode()):
                result = hongkong.chart_data(path, 'hkHSI')
                self.assertEqual(len(result['points']), 1)
            with patch.object(hongkong.quotes, '_get', side_effect=OSError):
                self.assertFalse(hongkong.chart_data(path, 'hkHSI')['stale'])
                self.assertTrue(hongkong.chart_data(path, 'hkHSI', force=True)['stale'])
                self.assertNotIn('points', hongkong.chart_data(path, 'hkHSCEI'))
            for symbol in ['../bad', '00700', 'sh600000']:
                with self.assertRaises(ValueError):
                    hongkong.chart_data(path, symbol)

    def test_connect_union_cache_and_partial_failure(self):
        sh = [dict(SECURITY_CODE=f'{i:05d}', TRADE_FLAG='1', UPDATE_DATE='2026-12-16') for i in range(1, 302)]
        sz = [dict(zqdm=f'{i:05d}') for i in range(2, 303)]
        def get(url, timeout):
            if 'sse.com.cn/' in url:
                return json.dumps(dict(result=sh, pageHelp=dict(total=len(sh)))).encode()
            page = int(url.split('PAGENO=')[1])
            return json.dumps([dict(metadata=dict(pagecount=2,recordcount=301,subname='2026-12-16'),data=sz[:200] if page==1 else sz[200:])]).encode()
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            with patch.object(hongkong, '_connect_get', side_effect=get):
                result, stale = hongkong.connect_membership(path)
                self.assertFalse(stale)
                self.assertEqual(len(result['items']), 302)
                self.assertIn('00001', result['items'])
                self.assertIn('00302', result['items'])
            with patch.object(hongkong, '_connect_get', side_effect=AssertionError('cached')):
                self.assertEqual(hongkong.connect_membership(path), (result,False))
            result['fetched'] = 0
            hongkong._save(path/'hongkong-connect.json', result)
            with patch.object(hongkong, '_connect_get', side_effect=OSError):
                self.assertEqual(hongkong.connect_membership(path), (result,True))
            with patch.object(hongkong, '_connect_get', return_value=b'{"result":[],"pageHelp":{"total":10}}'):
                self.assertEqual(hongkong.connect_membership(path), (result,True))

    def test_detail_independent_charts_and_fresh_quote(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            hongkong._save(path/'hongkong.json', dict(items=[dict(code='00700',name='T',sector='软件',currency='HKD')]))
            with patch.object(hongkong, 'connect_membership', return_value=(dict(items=['00700'],dates=['2026-12-16'],source='official'),False)), patch.object(hongkong, 'chart_data', return_value=dict(stale=True)), patch.object(hongkong, '_batch', return_value=hongkong.parse_quotes(quote(), ['hk00700'])):
                result = hongkong.detail(path, '00700')
                self.assertFalse(result['quoteStale'])
                self.assertEqual(result['quote']['price'], 342.4)
                self.assertEqual(result['quote']['sector'], '软件')
                self.assertTrue(result['quote']['stockConnect'])
                self.assertTrue(result['minute']['stale'])
            with self.assertRaises(ValueError):
                hongkong.detail(path, '09999')

    def test_empty_failure_is_not_zero_market(self):
        with tempfile.TemporaryDirectory() as d, patch.object(hongkong.quotes, '_get', side_effect=OSError):
            r = hongkong.query(Path(d))
            self.assertTrue(r['stale'])
            self.assertEqual(r['items'], [])
            self.assertFalse((Path(d)/'hongkong.json').exists())

    def test_index_detail_without_stock_directory_and_with_cached_quote(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d)
            hongkong._save(path / 'hongkong.json', dict(indices=[dict(code='HSI', price=100, minute={'points': []})]))
            with patch.object(hongkong, 'query', side_effect=AssertionError('stock directory is not needed')), \
                    patch.object(hongkong, 'connect_membership', side_effect=AssertionError('stock-only data')), \
                    patch.object(hongkong, '_batch', return_value={}), \
                    patch.object(hongkong, 'chart_data', side_effect=lambda p, symbol, kind, force: {'kind': kind}) as chart:
                result = hongkong.detail(path, 'HSI', force=True)
                self.assertEqual(result['quote'], dict(code='HSI', name='恒生指数', price=100, instrumentType='index', missing=False))
                self.assertTrue(result['quoteStale'])
                self.assertEqual(result['minute']['kind'], 'minute')
                self.assertEqual(result['daily']['kind'], 'daily')
                self.assertCountEqual([call.args for call in chart.call_args_list],
                                      [(path, 'hkHSI', 'minute', True), (path, 'hkHSI', 'daily', True)])
                for code in ['HSCEI', 'HSTECH']:
                    detail = hongkong.detail(path, code)
                    self.assertTrue(detail['quote']['missing'])
                    self.assertEqual(detail['quote']['instrumentType'], 'index')
                with self.assertRaises(ValueError):
                    hongkong.detail(path, 'UNKNOWN')


def empty_book():
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w') as z:
        z.writestr('xl/sharedStrings.xml', '<sst/>')
        z.writestr('xl/worksheets/sheet1.xml', '<worksheet/>')
    return b.getvalue()
