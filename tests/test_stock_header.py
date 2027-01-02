import unittest
from datetime import datetime

import engine
import quotes
from unittest.mock import patch


class StockHeaderTests(unittest.TestCase):
    def test_live_quote_fields_are_preserved(self):
        quote = dict(name='测试', price=10.15, pct=4.53, previous=9.71,
                     open=9.66, high=10.25, low=9.66, volume=136000,
                     amount=137000000, turnover=2.69, totalCap=5140000000, pe=23.86,
                     asof='2026-12-23 15:00:00')
        rows = engine._features([], ['2026-12-23'], quotes={'600107': quote},
                                now=datetime(2026, 12, 23, 15, 30))
        _, item = next(rows)
        for key in ('previous', 'open', 'high', 'low', 'volume', 'amount', 'totalCap', 'pe'):
            self.assertEqual(item[key], quote[key])

    def test_ttm_quote_field(self):
        fields = [''] * 54
        for i, value in {1: '测试', 2: '600107', 3: '10.15', 4: '9.71',
                         5: '9.66', 6: '136000', 30: '20261223150000',
                         31: '0.44', 32: '4.53', 33: '10.25', 34: '9.66',
                         35: '10.15/136000/137000000', 37: '13700', 38: '2.69',
                         52: '18.5', 53: '30.5'}.items():
            fields[i] = value
        for raw, expected in [('23.86', 23.86), ('-12.4', -12.4), ('', None),
                              ('0', None), ('--', None), ('nan', None), ('inf', None)]:
            with self.subTest(raw=raw):
                fields[39] = raw
                body = ('v_sh600107="' + '~'.join(fields) + '";').encode('gb18030')
                with patch.object(quotes, '_get', return_value=body):
                    item = quotes._quotes(['sh600107'])['sh600107'][1]
                self.assertEqual(item.get('pe'), expected)
                self.assertEqual(item['price'], 10.15)


if __name__ == '__main__':
    unittest.main()
