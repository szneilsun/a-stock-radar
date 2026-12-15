import unittest
from unittest.mock import patch

import intranews


class SessionTests(unittest.TestCase):
    def test_afternoon_and_prior_days_excluded(self):
        idx = dict(code="sh000001", name="上证指数", previous=100, sparkDate="2026-12-15",
                   sparkTimes=["09:30", "11:30", "13:00"], spark=[99, 101, 130])
        snap = dict(asof="2026-12-15 13:01", indices=[idx, dict(idx, sparkDate="2026-12-14")])
        rows = intranews.morning_indices(snap)
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["price"], rows[0]["high"]), (101, 101))
        self.assertIsNone(intranews.outlook(rows, None))
        snap["asof"] = "2026-12-15 10:00"
        self.assertEqual(intranews.morning_indices(snap)[0]["price"], 99)

    def test_direction_and_divergence(self):
        idx = dict(code="sh000001", pct=-1, clock="11:30", count=121, low=90, high=110, price=91)
        indices = [idx, dict(idx, code="sz399001")]
        self.assertEqual(intranews.outlook(indices, None)["bias"], "震荡偏弱")
        self.assertEqual(intranews.outlook(indices, dict(up=9, down=3))["bias"], "指数与个股分化")

    def test_movers(self):
        stock = dict(asof="2026-12-15 10:00", amount=200, pct=5, code="600001", name="甲")
        rows = [stock, dict(stock, pct=-8), dict(stock, pct=1), dict(stock, asof="2026-12-14 15:00")]
        report = intranews.market(dict(asof=stock["asof"], stocks=rows))
        self.assertEqual((report["up"], report["down"]), (2, 1))
        self.assertEqual(len(report["movers"]["up"]), 1)
        self.assertEqual(report["movers"]["down"][0]["pct"], -8)

    @patch("intranews.research.news")
    def test_news_cutoff_and_cache(self, news):
        row = dict(title="央行公告", time="2026-12-15 10:00", url="a")
        news.return_value = [row, dict(row, title="央行新公告", time="2026-12-15 13:00")]
        result = intranews.headlines("2026-12-15 11:30", [dict(row, title="旧闻", time="2026-12-14 10:00")])
        self.assertEqual(len(result["items"]), 1)
        news.side_effect = TimeoutError
        cached = intranews.headlines("2026-12-15 11:31", result["items"])
        self.assertEqual(cached["items"], result["items"])
        self.assertTrue(cached["failed"])
