import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import funds


class WatchFlows(unittest.TestCase):
    @patch("funds._series")
    def test_main_uses_eastmoney_minute(self, series):
        series.return_value = dict(items=[dict(time="2026-12-15 15:00", main=0)], at="2026-12-15 15:00")
        with TemporaryDirectory() as folder:
            result = funds.query(dict(kind="main", code="300502"), Path(folder), 30)
        series.assert_called_once_with("minute", "300502")
        self.assertEqual(result["source"], "东方财富")
        self.assertEqual(result["items"][0]["main"], 0)

    @patch("funds._series", side_effect=OSError("offline"))
    def test_failure_never_uses_sina_cache(self, series):
        for version in ("v2", "v3"):
            with self.subTest(version=version), TemporaryDirectory() as folder:
                root = Path(folder)
                (root / "funds").mkdir()
                cached = dict(kind="history", source="新浪财经", items=[dict(time="2026-12-15", main=12)])
                (root / "funds" / f"{version}-history300502.json").write_text(json.dumps(cached))
                result = funds.query(dict(kind="history", code="300502"), root, 30)
                self.assertEqual(result["source"], "东方财富")
                self.assertEqual(result["items"], [])
                self.assertTrue(result["unavailable"])

    @patch("funds._series", side_effect=OSError("offline"))
    def test_same_source_cache_is_marked_stale(self, series):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "funds").mkdir()
            cached = dict(kind="history", source="东方财富", items=[dict(time="2026-12-15", main=12)])
            (root / "funds" / "v3-history300502.json").write_text(json.dumps(cached))
            result = funds.query(dict(kind="history", code="300502", refresh="1"), root, 30)
            self.assertTrue(result["stale"])
            self.assertEqual(result["items"], cached["items"])

    @patch("funds._ranking", side_effect=OSError("offline"))
    def test_rankings_fail_closed(self, ranking):
        with TemporaryDirectory() as folder:
            for kind in ("stocks", "industry", "concept"):
                result = funds.query(dict(kind=kind), Path(folder), 30)
                self.assertEqual(result["items"], [])
                self.assertEqual(result["source"], "东方财富")
                self.assertTrue(result["unavailable"])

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
