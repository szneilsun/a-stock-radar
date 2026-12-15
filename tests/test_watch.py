import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import funds


class WatchFlows(unittest.TestCase):
    @patch.object(funds, "_sina_snapshot", (0, {}))
    @patch("funds._sina_series")
    @patch("funds._sina")
    def test_verified_main_only_and_shared_ranking(self, ranking, series):
        quote = dict(r0_net="0", inamount="90", outamount="70", r0_ratio="0")
        ranking.return_value = {"sh688072": quote, "sh688347": dict(quote, r0_net="12", r0_ratio="0.1")}
        tick = dict(time="2026-12-15 15:00", inflow=90, outflow=70, rate=0, net=20)
        series.return_value = dict(items=[tick])
        with TemporaryDirectory() as folder:
            def fetch(code):
                return funds.query(dict(kind="main", code=code, refresh="1"), Path(folder), 30)

            first = fetch("688072")
            self.assertEqual(first["items"], [dict(time=tick["time"], main=0)])
            self.assertEqual(first["source"], "新浪财经")
            self.assertEqual(fetch("688347")["items"], [])
            tick["rate"] = 10
            self.assertEqual(fetch("688347")["items"][0]["main"], 12)
            tick["inflow"] = 99
            self.assertTrue(fetch("688347")["stale"])
            ranking.assert_called_once_with("stocks", watch=True)

    @patch("funds._east")
    def test_batch_uses_each_exchange_timestamp_and_yuan(self, east):
        east.return_value = {"diff": [
            dict(f12="688347", f62=-103972512, f124=1797318710),
            dict(f12="000001", f62=0, f124=1797232310),
            dict(f12="688333", f62="-", f124=1797318710),
            dict(f12="688333", f62=100, f124=0),
        ]}
        result = funds.query(dict(kind="watch", codes="688347,000001,688333"), None, 5)
        self.assertEqual(east.call_args.kwargs["secids"], "1.688347,0.000001,1.688333")
        self.assertEqual(result["items"], [
            dict(code="688347", main=-103972512, time="2026-12-15 15:11:50"),
            dict(code="000001", main=0, time="2026-12-14 15:11:50"),
        ])

    def test_invalid_batch(self):
        for codes in (["688347"] * 51, ["688347", "bad"], []):
            with self.assertRaises(ValueError):
                funds._watch(codes)


class FundingFallback(unittest.TestCase):
    @patch('funds._series', side_effect=OSError('offline'))
    @patch('funds._sina_series')
    def test_sina_minute_is_total_not_main(self, sina, east):
        sina.return_value = dict(items=[dict(time='2026-12-15 15:00', net=12)], at='2026-12-15 15:00', message='新浪口径 · 分时为总净额')
        with TemporaryDirectory() as folder:
            result = funds.query(dict(kind='minute', code='300502'), Path(folder), 30)
        self.assertEqual(result['source'], '新浪财经')
        self.assertNotIn('main', result['items'][0])
        self.assertEqual(result['items'][0]['net'], 12)

    @patch('funds._series')
    @patch('funds._sina_series')
    def test_eastmoney_preferred(self, sina, east):
        east.return_value = dict(items=[dict(time='2026-12-15', main=0)], at='2026-12-15')
        with TemporaryDirectory() as folder:
            result = funds.query(dict(kind='history', code='300502'), Path(folder), 30)
        self.assertEqual(result['source'], '东方财富')
        sina.assert_not_called()

    @patch('funds._series', side_effect=OSError('offline'))
    @patch('funds._sina_series', side_effect=OSError('offline'))
    def test_both_fail_closed(self, sina, east):
        with TemporaryDirectory() as folder:
            result = funds.query(dict(kind='history', code='300502'), Path(folder), 30)
        self.assertEqual(result['items'], [])
        self.assertTrue(result['unavailable'])
