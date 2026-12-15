import unittest
from unittest.mock import patch

import quotes


class IndexTests(unittest.TestCase):
    def test_current_session_without_single_minute_endpoint(self):
        with patch.object(quotes, "_get", return_value=b'{"data":{"sh000001":{"data":[{"date":"20261215","prec":"3600","data":["0930 3610 50","0931 3612 100"]}]}}}') as get:
            chart = quotes.intraday("sh000001", "2026-12-15")
            self.assertEqual(get.call_count, 1)
            self.assertIn("/day/query", get.call_args.args[0])
            self.assertEqual([p["price"] for p in chart["points"]], [3610, 3612])

    def test_same_day_outage_and_rollover(self):
        item = dict(code="sh000001", asof="2026-12-15 09:31:22", price=3611)
        chart = dict(date="2026-12-15", points=[dict(time="09:30", price=3610), dict(time="09:32", price=3615)])
        quotes.index_spark(item, chart, {})
        self.assertEqual(item["spark"], [3610, 3611])
        updated = dict(item, asof="2026-12-15 09:32:01", price=3614)
        quotes.index_spark(updated, None, item)
        self.assertEqual(updated["spark"], [3610, 3611, 3614])
        next_day = dict(item, asof="2026-12-16 09:25:00")
        quotes.index_spark(next_day, chart, updated)
        self.assertEqual(next_day["spark"], [])
