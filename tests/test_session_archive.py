import ast
import json
import re
import threading
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock


class SessionArchiveTests(unittest.TestCase):
    def test_real_archives_and_read_only_history(self):
        tree = ast.parse(Path('server.py').read_text())
        names = {'session_dates', 'session_report', 'session_news'}
        module = ast.Module(body=[n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names], type_ignores=[])
        with TemporaryDirectory() as folder:
            data = Path(folder)
            clock = [datetime(2026, 12, 17, 14)]
            snapshot = {'asof':'2026-12-17 13:30:00', 'indices':[]}
            feed = Mock(return_value={'updated':'2026-12-17 14:00', 'items':[{'title':'真实新闻', 'time':'2026-12-17 13:00'}]})
            def load(path, fallback):
                return json.loads(path.read_text()) if path.exists() else fallback
            def save(path, value):
                path.write_text(json.dumps(value))
            env = dict(DATA=data, re=re, now=lambda:clock[0], cache=lambda:snapshot, load=load, save=save,
                       intranews=SimpleNamespace(market=lambda s:{'asof':s['asof']}, morning_indices=lambda s:[],
                                                outlook=lambda *a:None, headlines=feed),
                       headlines_lock=threading.Lock(), live_ttl=lambda:30, time=__import__('time'))
            exec(compile(module, 'server.py', 'exec'), env)
            report = env['session_report']()
            self.assertEqual(report['dates'], ['2026-12-17'])
            env['session_news'](True)
            clock[0] = datetime(2026, 12, 18, 10)
            saved = (data/'session-report-2026-12-17.json').read_bytes()
            historical = env['session_report']('2026-12-17')
            self.assertTrue(historical['historical'])
            self.assertEqual(historical['current']['asof'], snapshot['asof'])
            self.assertEqual((data/'session-report-2026-12-17.json').read_bytes(), saved)
            self.assertEqual(env['session_news'](True, '2026-12-17')['items'][0]['title'], '真实新闻')
            self.assertEqual(feed.call_count, 1)
            with self.assertRaises(ValueError):
                env['session_report']('2026-12-16')
            with self.assertRaises(ValueError):
                env['session_news'](False, '../../secret')
            self.assertEqual(env['session_news'](False, '2026-12-16')['items'], [])
            self.assertEqual(env['session_report']()['dates'], ['2026-12-17'])
