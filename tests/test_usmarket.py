import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import usmarket as us


class USMarketTests(unittest.TestCase):
    def test_numeric_fields(self):
        self.assertEqual(us.number('$1,234.50'), 1234.5)
        self.assertEqual(us.number('-2.5%'), -2.5)
        for raw in ('N/A', '--', None, 'NaN', 'Infinity'):
            self.assertIsNone(us.number(raw))

    def test_snapshot_coverage_missing_and_classification(self):
        listing = {c: dict(code=c, name=c, board='NYSE', currency='USD') for c in ('A', 'B', 'C', 'D', 'BRK.B')}
        payload = {'data': {'rows': [dict(symbol=c, lastsale='$100', netchange='-2', pctchange='-1.96%',
                                          volume='1,000', marketCap='50000', sector='Technology')
                                   for c in ('A', 'B', 'C', 'BRK/B')]}}
        rows = us.parse_snapshot(payload, listing)
        self.assertEqual(rows[0]['sector'], '科技')
        self.assertEqual(rows[0]['previous'], 102)
        self.assertNotIn('amount', rows[0], 'do not fabricate turnover')
        self.assertTrue(rows[3]['missing'])
        self.assertFalse(rows[-1]['missing'])
        payload['data']['rows'] = payload['data']['rows'][:2]
        with self.assertRaises(ValueError):
            us.parse_snapshot(payload, listing)

    def chart(self):
        return {'chart': {'result': [{'meta': {'gmtoffset': -18000, 'timezone': 'EST',
             'regularMarketTime': 1797438022, 'regularMarketPrice': 102, 'chartPreviousClose': 100},
             'timestamp': [1797438022, 1797438082, 1797438142],
             'indicators': {'quote': [{'open': [100, None, 101], 'high': [103, None, 103],
                 'low': [99, None, 100], 'close': [101, None, 102], 'volume': [10, None, 20]}]}}]}}

    def test_chart_nulls_and_previous_close(self):
        raw = self.chart()
        chart = us.parse_chart(raw)
        self.assertEqual(len(chart['points']), 2)
        self.assertAlmostEqual(chart['quote']['pct'], 2)
        self.assertEqual(chart['quote']['change'], 2)
        self.assertTrue(chart['quote']['asof'].endswith('EST'))
        daily = us.parse_chart(raw, daily=True)
        self.assertEqual(len(daily['bars']), 2)
        self.assertIsNone(daily['previous'], 'year-start close must not be used as yesterday close')
        raw['chart']['result'][0]['indicators']['quote'][0]['close'] = []
        self.assertEqual(us.parse_chart(raw)['points'], [])

    def test_chart_stale_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            with patch.object(us, '_get', return_value=json.dumps(self.chart()).encode()):
                fresh = us.chart_data(folder, 'AAPL')
            with patch.object(us, '_get', side_effect=ValueError('offline')):
                stale = us.chart_data(folder, 'AAPL', force=True)
            self.assertTrue(stale['stale'])
            self.assertEqual(stale['points'], fresh['points'])

    def test_snapshot_stale_and_invalid_detail(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            us._save(folder/'usmarket.json', dict(items=[{'code': 'AAPL'}], indices=[], fetched=0))
            with patch.object(us, '_get', side_effect=ValueError('offline')):
                result = us.query(folder, True)
            self.assertTrue(result['stale'])
            self.assertEqual(result['items'][0]['code'], 'AAPL')
            for code in ('../etc/passwd', '^UNKNOWN', 'AAPL/ABC', ''):
                self.assertIn('error', us.detail(folder, code))
            self.assertIn('error', us.detail(folder, 'NOTLISTED'))

    def test_official_directory_scope(self):
        # Fill the completeness guard with ordinary shares then test the excluded types.
        nasdaq = 'Symbol|Security Name|Test Issue|ETF\n' + '\n'.join(f'X{i}|Company Common Stock|N|N' for i in range(2001))
        nasdaq += '\nADR|Company American Depositary Shares|N|N\nETF|Fund|N|Y\nTEST|Company|Y|N\nWRT|Company Warrants|N|N\nUNIT|Company Units|N|N'
        other = 'ACT Symbol|Security Name|Exchange|Test Issue|ETF\nBRK.B|Company Class B Common Stock|N|N|N\nOTC|Company|P|N|N\nPREF|Preferred Stock|N|N|N'
        result = us.directory(nasdaq.encode(), other.encode())
        self.assertIn('ADR', result)
        self.assertEqual(result['BRK.B']['board'], 'NYSE')
        for code in ('ETF', 'TEST', 'WRT', 'UNIT', 'OTC', 'PREF'):
            self.assertNotIn(code, result)

    def test_regular_session_filter_and_early_close(self):
        from datetime import datetime, timedelta, timezone
        tz = timezone(timedelta(hours=-5))
        stamp = lambda h, m: int(datetime(2026, 11, 27, h, m, tzinfo=tz).timestamp())
        raw = self.chart()
        chart = raw['chart']['result'][0]
        chart['timestamp'] = [stamp(9, 29), stamp(9, 30), stamp(12, 59), stamp(13, 0), stamp(13, 1)]
        chart['meta']['currentTradingPeriod'] = {'regular': {'start': stamp(9, 30), 'end': stamp(13, 0)}}
        chart['indicators']['quote'][0] = {'close': [99, 100, 101, 102, 103]}
        parsed = us.parse_chart(raw)
        self.assertEqual([p['time'] for p in parsed['points']], ['09:30', '12:59', '13:00'])
        self.assertEqual(parsed['sessionEnd'], '13:00')
        self.assertEqual(parsed['points'][0]['timestamp'], stamp(9, 30))

    def test_allowlisted_indices_detail_and_source_provenance(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch.object(us, '_get', return_value=json.dumps(self.chart()).encode()):
                for code, name in us._INDICES:
                    result = us.detail(Path(temp), code)
                    self.assertEqual(result['quote']['instrumentType'], 'index')
                    self.assertEqual(result['quote']['name'], name)
                    self.assertEqual(len(result['minute']['points']), 2)
                    self.assertIn('interval=1m', result['minute']['sourceUrl'])
                    self.assertEqual(result['minute']['points'][0]['price'], 101)

