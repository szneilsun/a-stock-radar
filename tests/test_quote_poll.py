import importlib.util
import os
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch

import market_clock
import quotes


class QuotePollTests(unittest.TestCase):
    def test_intervals(self):
        for clock, seconds in [('08:29', 3600), ('08:30', 300), ('09:15', 5),
                               ('11:29', 5), ('11:30', 300), ('12:55', 30),
                               ('13:00', 5), ('14:59', 5), ('15:00', 30),
                               ('15:15', 180), ('16:30', 1800)]:
            dt = datetime.fromisoformat('2026-12-31 ' + clock)
            self.assertEqual(market_clock.quote_seconds(dt), seconds, clock)
        for day in ('2026-10-01', '2026-12-27'):
            self.assertEqual(market_clock.quote_seconds(datetime.fromisoformat(day + ' 10:00')), 3600)

    def test_probe_does_not_delay_full_or_open(self):
        poll = market_clock.QuotePoll()
        closed = datetime(2026, 10, 1)
        self.assertEqual(poll.due(closed, 0), 'full')
        poll.record(0, True)
        self.assertIsNone(poll.due(closed, 599))
        self.assertEqual(poll.due(closed, 600), 'probe')
        poll.last_probe = 3000
        self.assertEqual(poll.due(closed, 3600), 'full')
        poll.record(3600, False)
        self.assertIsNone(poll.due(closed, 3629))
        self.assertEqual(poll.due(closed, 3630), 'full')
        self.assertEqual(poll.due(datetime(2026, 12, 31, 9, 15), 3605), 'full')

    def test_probe(self):
        old = [dict(code=c, price=1, amount=2, asof='15:00') for c in quotes._INDICES]
        current = {item['code']: ('15:00', item.copy()) for item in old}
        with patch.object(quotes, '_quotes', return_value=current):
            self.assertFalse(quotes.indices_changed(old))
            current[quotes._INDICES[0]][1]['price'] = 2
            self.assertTrue(quotes.indices_changed(old))
            current.pop(quotes._INDICES[-1])
            self.assertFalse(quotes.indices_changed(old))

    def test_manual_refresh_and_same_stamp_correction(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, RADAR_DATA=tmp):
            # Load a private server instance without opening unrelated SQLite stores.
            spec = importlib.util.find_spec("server")
            server = importlib.util.module_from_spec(spec)
            with patch("indicators.Store"), patch("archive.Archive"), patch("intelligence.service.Desk"):
                spec.loader.exec_module(server)
            with patch.object(server, 'pool') as pool, patch.object(server, 'feeds', {'dark': 'url', 'gs': None}):
                server.refresh(False)
                pool.submit.assert_called_once_with(server.sync, 'dark')
                server.refresh()
                pool.submit.assert_called_with(server.sync, 'quotes')
            snap = dict(asof='2026-12-31 16:15:00', indices=[{}], stocks=[dict(amount=2, price=3)])
            with patch.object(server, 'pool'), patch.object(server, 'publish_market') as publish, \
                    patch.object(server, 'now', return_value=datetime(2026, 12, 31, 17)), \
                    patch.object(quotes, 'snapshot', return_value=snap), \
                    patch.object(server, 'save', wraps=server.save) as save:
                server.save(server.DATA / 'market.json', snap)
                server.sync('quotes')
                server.sync('quotes')
                self.assertEqual(server.state['quotes']['status'], '同步成功')
                self.assertEqual(save.call_count, 2)
                snap['stocks'][0]['price'] = 4
                server.sync('quotes')
                self.assertEqual(server.cache()['stocks'][0]['price'], 4)
                self.assertEqual(publish.call_count, 2)
