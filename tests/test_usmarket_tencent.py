import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import usmarket as us


class TencentUSTests(unittest.TestCase):
    def setUp(self):
        self.fields = ['']*65
        for i, value in {1:'苹果',2:'AAPL.OQ',3:'102',4:'100',5:'101',6:'1000',30:'2026-12-16 10:00:00',31:'2',32:'2',33:'103',34:'99',45:'123.45',46:'Apple Inc.'}.items():
            self.fields[i] = value
        self.addCleanup(us._RETRY_AFTER.clear)
        us._RETRY_AFTER.clear()

    def payload(self, symbol='usAAPL'):
        return {'code':0, 'data':{symbol:{'qt':{symbol:self.fields}, 'data':{
            'date':'20261216', 'data':['0929 99 100', '0930 101 200', '0931 102 250', '1601 104 300']}}}}

    def test_quote_units_and_suffix(self):
        q = us.parse_tencent_quote(self.fields)
        self.assertEqual(q['totalCap'], 12345000000)
        self.assertEqual(q['tencentSymbol'], 'AAPL.OQ')
        self.assertEqual(q['asof'], '2026-12-16 10:00:00 ET')
        self.fields[3] = '0'
        self.assertFalse(us.parse_tencent_quote(self.fields))
        self.assertFalse(us.parse_tencent_quote(['']))

    def test_minute_date_session_previous_and_volume(self):
        result = us.parse_tencent_chart(self.payload(), 'usAAPL')
        self.assertEqual(result['date'], '2026-12-16')
        self.assertEqual(result['previous'], 100)
        self.assertEqual([p['time'] for p in result['points']], ['09:30','09:31'])
        self.assertEqual([p['volume'] for p in result['points']], [200,50])
        self.assertEqual(result['sessionEnd'], '16:00')

    def test_daily_mapping_and_gap_rejection(self):
        payload = {'code':0,'data':{'usBRK.B.N':{'day':[
            ['2026-12-15','100','102','103','99','500'],['2026-12-16','102','104','105','101','600']]}}}
        parsed = us.parse_tencent_chart(payload,'usBRK.B.N', True)
        self.assertEqual(parsed['bars'][0]['close'], 102)
        self.assertIsNone(parsed['previous'])
        payload['data']['usBRK.B.N']['day'][0][0] = '2011-06-02'
        with self.assertRaises(ValueError):
            us.parse_tencent_chart(payload,'usBRK.B.N',True)

    def test_bulk_metadata_missing_and_coverage(self):
        listing = {c:dict(code=c,name=c) for c in ('A','B','C','D','BRK.B')}
        with patch.object(us,'_tencent_quotes',return_value={c:us.parse_tencent_quote(self.fields) for c in ('A','B','C','BRK.B')}):
            items = us.tencent_snapshot(listing,{'items':[dict(code='A',sector='科技',industry='Hardware')]})
        self.assertTrue(items[3]['missing'])
        self.assertEqual(items[0]['sector'],'科技')
        self.assertEqual(items[1]['sector'],'未分类')
        with patch.object(us,'_tencent_quotes',return_value={}):
            with self.assertRaises(ValueError): us.tencent_snapshot(listing,{})

    def test_fallback_cache_and_cooldown(self):
        with tempfile.TemporaryDirectory() as tmp:
            def get(url):
                if 'yahoo' in url: raise ValueError('regional denial')
                return json.dumps(self.payload()).encode()
            with patch.object(us,'_get',side_effect=get) as mocked:
                fresh = us.chart_data(Path(tmp),'AAPL',force=True)
                self.assertIn('腾讯',fresh['source'])
                self.assertFalse(fresh['stale'])
                again = us.chart_data(Path(tmp),'AAPL',force=True)
                self.assertEqual(sum('yahoo' in c.args[0] for c in mocked.call_args_list),1)
            with patch.object(us,'_get',side_effect=ValueError('all offline')):
                stale = us.chart_data(Path(tmp),'AAPL',force=True)
                self.assertTrue(stale['stale'])
                self.assertEqual(stale['points'],again['points'])

    def test_daily_full_symbol_and_index_mapping(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(us,'_tencent_quotes',return_value={'BRK.B':{'tencentSymbol':'BRK.B.N'}}), patch.object(us,'_get',return_value=b'{}') as get, patch.object(us,'parse_tencent_chart',return_value={}):
                us.tencent_chart(Path(tmp),'BRK.B',True)
                self.assertIn('usBRK.B.N,day',get.call_args.args[0])
                us.tencent_chart(Path(tmp),'^GSPC')
                self.assertIn('code=us.INX',get.call_args.args[0])

    def test_detail_uses_directory_when_snapshot_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            us._save(folder/'us-directory.json',{'items':{'AAPL':dict(code='AAPL',name='Apple')}})
            with patch.object(us,'query',return_value={}),patch.object(us,'chart_data',return_value={'stale':True}):
                detail = us.detail(folder,'AAPL')
                self.assertNotIn('error',detail)
                self.assertTrue(detail['quoteStale'])
