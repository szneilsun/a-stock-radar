import unittest
from unittest.mock import patch

import funds


class WatchFlows(unittest.TestCase):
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
