import unittest
from datetime import datetime

import engine


class StockHeaderTests(unittest.TestCase):
    def test_live_quote_fields_are_preserved(self):
        quote = dict(name='测试', price=10.15, pct=4.53, previous=9.71,
                     open=9.66, high=10.25, low=9.66, volume=136000,
                     amount=137000000, turnover=2.69, totalCap=5140000000,
                     asof='2026-12-23 15:00:00')
        rows = engine._features([], ['2026-12-23'], quotes={'600107': quote},
                                now=datetime(2026, 12, 23, 15, 30))
        _, item = next(rows)
        for key in ('previous', 'open', 'high', 'low', 'volume', 'amount', 'totalCap'):
            self.assertEqual(item[key], quote[key])


if __name__ == '__main__':
    unittest.main()
