import gzip
import ssl
import hashlib
import io
import json
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

import archive
import calibration
import formulas
import live
import market_clock
import quotes
import updates
import watcher


NOW = datetime(2026, 12, 15, 10, 0)


class MarketData(unittest.TestCase):
    def test_calendar(self):
        parser = market_clock.CalendarParser()
        parser.feed("<h1>2027年休市安排</h1><td>1月1日（星期五）休市，1月4日开市。</td>"
                    "<td>2月3日至2月8日休市</td><td>2月30日休市</td>")
        self.assertEqual(parser.ranges, [(101, 101), (203, 208)])
        with patch.dict(market_clock.HOLIDAYS, clear=True):
            parser.install()
            self.assertNotIn(2027, market_clock.HOLIDAYS)
        self.assertFalse(market_clock.trading(datetime(2026, 10, 1, 10)))
        self.assertEqual(market_clock.calendar(datetime(2026, 9, 30))["next"], "2026-10-08")
        self.assertTrue(market_clock.trading(NOW))
        self.assertFalse(market_clock.trading(NOW.replace(hour=11, minute=30)))
        self.assertTrue(market_clock.trading(NOW.replace(hour=13)))
        self.assertFalse(market_clock.trading(NOW.replace(hour=15)))

    def test_reject_degraded_batches_and_time_travel(self):
        prev = dict(asof="2026-12-14 15:00:00", stocks=[{}]*100)
        new = dict(asof=NOW.isoformat(" "), indices=[{}], stocks=[{}]*95, expected=100)
        self.assertFalse(market_clock.check(new, prev, NOW)["reason"])
        for bad in (dict(stocks=[{}]*94), dict(indices=[]), dict(asof="2026-12-14 14:59:00"),
                    dict(asof=prev["asof"]), dict(asof="2026-12-15 10:01:01")):
            self.assertTrue(market_clock.check(dict(new, **bad), prev, NOW)["reason"])
        partial = dict(new, stocks=[{}]*5, expected=5)
        self.assertEqual(market_clock.check(partial, prev, NOW)["coverage"], 5)
        self.assertEqual(market_clock.delay("2026-12-15 09:59:13", NOW), 47)
        self.assertIsNone(market_clock.delay(prev["asof"], NOW.replace(hour=16)))

    def test_directory_fallback_and_delisted_filter(self):
        previous = dict(initials={"000001": "payh", "bad": "x"}, stocks=[dict(code="688347")],
                        listingExtra=[dict(code="920001")])
        self.assertEqual(quotes._last_universe(previous), ["bj920001", "sh688347", "sz000001"])
        fields = ["0"] * 50
        fields[1:4] = ["test", "688347", "101"]
        fields[30], fields[49] = "20261215100000", "2.71"
        raw = 'v_sh688347="' + "~".join(fields) + '";'
        fields[2], fields[40] = "600001", "D"
        raw += 'v_sh600001="' + "~".join(fields) + '";'
        excluded = set()
        with patch.object(quotes, "_get", return_value=raw.encode()):
            rows = quotes._quotes(["sh688347", "sh600001", "sh600002"], excluded)
        self.assertEqual(excluded, {"sh600001"})
        self.assertEqual(rows["sh688347"][1]["volumeMultiple"], 2.71)

    def test_reuse_view_and_incremental_changes(self):
        views = live.Views()
        first = dict(stocks=[dict(code="a", price=1), dict(code="b", price=2)])
        second = dict(stocks=[dict(code="c", price=3), dict(code="b", price=4)])
        build = Mock(side_effect=[first, second])
        initial, delta = views.get(1, build)
        self.assertIsNone(delta)
        self.assertIs(views.get(1, build)[0], initial)
        data, delta = views.get(2, build)
        self.assertEqual(build.call_count, 2)
        self.assertEqual(views.wait(initial["revision"], 0), data["revision"])
        self.assertEqual(delta["base"], initial["revision"])
        self.assertEqual(delta["changed"], {"b": {"price": 4}, "c": second["stocks"][0]})
        self.assertEqual(delta["order"], ["c", "b"])


class Monitoring(unittest.TestCase):
    def setUp(self):
        self.persist = Mock()
        self.w = watcher.Watcher(None, {}, self.persist)
        self.w.settings(dict(enabled=True, scope="watch", codes=["688347"], rules=list(watcher.RULES)))

    def tick(self, seconds, **fields):
        dt = NOW + timedelta(seconds=seconds)
        stamp = dt.isoformat(" ")
        row = dict(name="test", code="688347", date=stamp[:10], asof=stamp, sector="设备", price=100,
                   pct=1, dark_source="feed", dark_time=stamp[11:], dark=-10, gs_source="feed",
                   gs_time=stamp[11:], gs="", activity=2, volumeMultiple=1)
        row.update(fields)
        self.w.scan(dict(asof=stamp, indices=[{}], stocks=[row]), dt)

    def test_default_all_market_without_browser_and_restart(self):
        self.w = watcher.Watcher(None, {}, self.persist)
        cfg = self.w.config
        self.assertTrue(cfg["enabled"])
        self.assertEqual(cfg["scope"], "all")
        self.assertFalse(cfg["desktop"] or cfg["sound"] or cfg["local"])
        self.tick(0)
        self.assertEqual(self.w.size, 1)
        self.w.settings({"watchlist": ["600519"]})
        self.tick(300, price=104)
        self.assertEqual(self.w.events[0]["rule"], "rise")
        saved = self.persist.call_args.args[0]
        self.w = watcher.Watcher(None, saved, self.persist)
        self.assertEqual(self.w.events, saved["events"])
        self.assertEqual(self.w.config["scope"], "all")
        self.tick(7200)  # Shanghai lunch break
        self.assertFalse(self.w.at)
        self.tick(10800)
        self.assertEqual(self.w.size, 1)

    def test_saved_watch_only_and_manual_off_survive_restart(self):
        self.w = watcher.Watcher(None, self.persist.call_args.args[0], self.persist)
        self.tick(0, code="600519")
        self.assertEqual(self.w.size, 0)
        self.tick(5)
        self.assertEqual(self.w.size, 1)
        self.w.settings(dict(self.w.config, enabled=False))
        self.w = watcher.Watcher(None, self.persist.call_args.args[0], self.persist)
        self.tick(10)
        self.assertFalse(self.w.config["enabled"])
        self.assertEqual(self.w.config["scope"], "watch")
        self.assertFalse(self.w.at)

    def test_crossing_and_cooldown(self):
        self.tick(0)
        self.assertFalse(self.w.events)
        self.tick(5, dark=3, activity=4, gs="G", volumeMultiple=5)
        self.assertEqual({e["rule"] for e in self.w.events}, {"dark", "strong", "gs", "volume"})
        self.tick(10)
        self.tick(15, dark=4)
        self.assertEqual(self.w.events[0]["rule"], "divergence")
        self.assertEqual(sum(e["rule"] == "dark" for e in self.w.events), 1)
        self.tick(920)
        self.tick(925, dark=5)
        self.assertEqual(sum(e["rule"] == "dark" for e in self.w.events), 2)
        self.assertEqual(self.w.status([dict(code="688347", price=102)])["events"][0]["latest"], 102)
        self.w.settings({"watchlist": []})
        self.tick(930, price=105)
        self.assertEqual(self.w.size, 0)

    def test_stale_quotes_and_disabled_local_formula(self):
        self.tick(0, dark_source=formulas.SOURCE)
        self.tick(5, dark_source=formulas.SOURCE, dark=2)
        self.tick(10, dark=-1)
        self.tick(15, dark=5, dark_time="09:40:00")
        self.tick(20, dark=3, activity=8, asof="2026-12-15 09:57:00")
        self.assertFalse(self.w.events)
        self.w.settings(dict(self.w.config, local=True))
        self.tick(25, dark_source=formulas.SOURCE)
        self.tick(30, dark_source=formulas.SOURCE, dark=2)
        self.assertEqual(self.w.events[0]["rule"], "dark")
        self.tick(20)
        self.assertEqual(self.w.at, "2026-12-15 10:00:30")

    def test_alert_summary_uses_recent_persisted_events(self):
        events = [dict(time=f"2026-12-15 10:00:{i:02}", code="688347", name="test",
                       rule="dark", detail="净流入") for i in reversed(range(35))]
        self.w = watcher.Watcher(None, dict(events=events), self.persist)
        summary = self.w.alert_summary()
        self.assertTrue(summary["monitoring"])
        self.assertEqual(summary["latestAlert"], [dict(event, label="暗盘转正") for event in events[:30]])
        self.assertEqual(len(self.w.events), 35)
        self.assertNotIn("label", self.w.events[0])

    def test_five_minute_movement_and_gap(self):
        self.tick(0)
        self.tick(120, price=105)
        self.assertFalse(self.w.events)
        self.tick(300, price=104)
        self.assertEqual(self.w.events[0]["rule"], "rise")
        self.tick(750, price=90)
        self.assertEqual(len(self.w.events), 1)

    def test_validation_and_divergence(self):
        for raw in (None, {"rules": [[]]}, {"enabled": True, "rules": []}, {"codes": ["bad"]},
                    {"strong": 6}, {"peers": 2.2}, {"move": float("nan")}):
            with self.assertRaises(ValueError):
                self.w.settings(raw)
        self.assertEqual(watcher.divergence(dict(pct=0.5, dark=10, streak=3)), "横盘连续流入")
        self.assertEqual(watcher.divergence(dict(pct=1, dark=-2)), "价涨资金流出")
        self.assertEqual(watcher.divergence(dict(pct=-1, dark=2)), "价跌资金流入")
        self.assertFalse(watcher.divergence(dict(pct=-1, dark=None)))


class Calibration(unittest.TestCase):
    def test_original_and_estimated_dark_are_separate(self):
        rows = [self.sample.copy()]
        self.snap["stocks"][0].update(price=10, low=8)
        calibration.capture(rows, self.snap)
        entry = calibration.report(rows, self.db, self.snap)["records"][0]
        self.assertEqual(entry["local"]["dark"], 0)
        self.assertAlmostEqual(entry["baseline"]["dark"], 1700 / 6)

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = archive.Archive(Path(folder.name) / "qa.sqlite")
        self.sample = dict(date="2026-12-15", time="10:00:00", code="688347", dark=100)
        quote = dict(code="688347", asof=NOW.isoformat(" "), price=11, previous=10,
                     open=10, high=12, low=9, amount=1700)
        self.snap = dict(stocks=[quote], indices=[])

    def test_exact_match_persisted_and_missing_ignored(self):
        rows = calibration.validate([self.sample, dict(self.sample, time="09:59:59")], NOW)
        calibration.capture(rows, self.snap)
        self.snap["stocks"][0]["price"] = 9
        report = calibration.report(rows, self.db, self.snap)
        self.assertEqual(report["records"][0]["local"]["dark"], 100)
        self.assertEqual(report["records"][1]["local"], {})
        self.assertNotIn("open", self.sample)
        updated = calibration.combine(rows, [dict(self.sample, activity=4)])
        self.assertEqual((len(updated), updated[0]["dark"], updated[0]["activity"]), (2, 100, 4))

    def test_rolling_and_price_levels(self):
        dates = [str(NOW.date() - timedelta(days=i)) for i in range(20, 0, -1)]
        with closing(self.db.connect()) as db:
            db.executemany("INSERT INTO prices VALUES (?, '688347', 'test', 10, 10, 12, 9, 11, 1, 1700)",
                           [(d,) for d in dates])
            db.commit()
        self.snap["indices"] = [{"sessions": dates + [self.sample["date"]]}]
        rows = [self.sample.copy()]
        calibration.capture(rows, self.snap)
        local = calibration.report(rows, self.db, self.snap)["records"][0]["local"]
        self.assertEqual((local["dark3"], local["dark5"]), (300, 500))
        levels = watcher.levels(self.db, dates)["688347"]
        self.assertEqual(levels, dict(ma5=11, ma10=11, ma20=11, breakout=12, support=9))
        with closing(self.db.connect()) as db:
            db.execute("DELETE FROM prices WHERE day=?", (dates[-1],))
            db.commit()
        self.assertNotIn("dark3", calibration.report(rows, self.db, self.snap)["records"][0]["local"])
        self.assertFalse(watcher.levels(self.db, dates)["688347"])

    def test_invalid_sample(self):
        for invalid in [dict(open=3), dict(code="123"), dict(dark=None), dict(time="10:00:01"), dict(dark=True)]:
            with self.assertRaises(ValueError):
                calibration.validate([dict(self.sample, **invalid)], NOW)


class Installer(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        platform = patch.object(updates, "package", return_value="windows-x64.exe")
        platform.start()
        self.addCleanup(platform.stop)
        request = patch.object(updates, "urlopen")
        self.request = request.start()
        self.addCleanup(request.stop)

    @staticmethod
    def release(tag="v1.5.1", suffix="windows-x64.exe"):
        asset = dict(name=f"AStockRadar-{tag[1:]}-{suffix}", state="uploaded", size=2,
                     digest="sha256:" + hashlib.sha256(b"ok").hexdigest())
        return dict(tag_name=tag, draft=False, prerelease=False, assets=[asset])

    @staticmethod
    def response(data):
        response = io.BytesIO(json.dumps(data).encode())
        response.headers = {}
        return response

    def test_anonymous_stable_releases_for_platform(self):
        missing = self.release("v1.11.0")
        missing["assets"][0]["digest"] = None
        self.request.side_effect = [self.response(missing), self.response([
            self.release(), self.release("v1.10.0"), missing, self.release("v1.12.0", "macOS-arm64.dmg"),
            dict(self.release("v2.0.0"), draft=True), dict(self.release("v3.0.0"), prerelease=True),
            self.release("v4.0.0-beta"),
        ])]
        result = updates.releases("1.5.1")
        self.assertEqual(result["tags"], ["v1.10.0", "v1.5.1"])
        self.assertTrue(result["newer"])
        req = self.request.call_args.args[0]
        self.assertEqual(req.full_url.split("?")[0], updates.API)
        self.assertFalse(req.has_header("Authorization"))

    def test_latest_only_compressed_metadata(self):
        response = io.BytesIO(gzip.compress(json.dumps(self.release("v1.6.12")).encode()))
        response.headers = {"Content-Encoding": "gzip"}
        self.request.return_value = response
        result = updates.releases("1.6.8")
        self.assertEqual(result["latest"], "v1.6.12")
        self.assertTrue(result["newer"])
        self.request.assert_called_once()
        req = self.request.call_args.args[0]
        self.assertEqual(req.full_url, updates.API + "/latest")
        self.assertEqual(req.get_header("Accept-encoding"), "gzip")
        self.assertFalse(req.has_header("Authorization"))

    def test_network_errors_are_actionable(self):
        for error, text in [(TimeoutError(), "超时"),
                            (URLError(TimeoutError()), "超时"),
                            (URLError(ssl.SSLCertVerificationError()), "证书验证失败"),
                            (URLError("offline"), "无法连接")]:
            self.request.side_effect = error
            with self.assertRaisesRegex(ValueError, text):
                updates.releases("1.6.8")

    def test_timeout_reading_metadata(self):
        response = Mock()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.read.side_effect = TimeoutError()
        self.request.return_value = response
        with self.assertRaisesRegex(ValueError, "超时"):
            updates.releases("1.6.8")

    def test_invalid_compressed_metadata(self):
        response = io.BytesIO(b"invalid gzip")
        response.headers = {"Content-Encoding": "gzip"}
        self.request.return_value = response
        with self.assertRaisesRegex(ValueError, "版本信息无效"):
            updates.releases("1.6.8")

    def test_verified_download_and_existing_file(self):
        meta = self.release()
        name = meta["assets"][0]["name"]
        dest = self.folder / name
        self.request.side_effect = [self.response(meta), io.BytesIO(b"ok"), self.response(meta), self.response(meta)]
        self.assertEqual(updates.download("v1.5.1", self.folder)["path"], str(dest))
        self.assertEqual(self.request.call_args.args[0].full_url, f"{updates.RELEASES}/download/v1.5.1/{name}")
        self.assertEqual(dest.read_bytes(), b"ok")
        updates.download("v1.5.1", self.folder)
        self.assertEqual(self.request.call_count, 3)
        dest.write_bytes(b"no")
        with self.assertRaisesRegex(ValueError, "同名文件"):
            updates.download("v1.5.1", self.folder)
        self.assertEqual(dest.read_bytes(), b"no")

    def test_corrupt_or_incomplete_discarded(self):
        for payload in (io.BytesIO(b"no"), io.BytesIO(b"o"), io.BytesIO(b"oversized"), TimeoutError()):
            self.request.side_effect = [self.response(self.release()), payload]
            with self.assertRaises(ValueError):
                updates.download("v1.5.1", self.folder)
            self.assertFalse(list(self.folder.iterdir()))

    def test_invalid_tag_prerelease_and_rate_limit(self):
        with self.assertRaises(ValueError):
            updates.download("v1.5.1/other", self.folder)
        self.request.assert_not_called()
        self.request.return_value = self.response(dict(self.release(), prerelease=True))
        with self.assertRaisesRegex(ValueError, "正式版"):
            updates.download("v1.5.1", self.folder)
        self.request.side_effect = HTTPError(updates.API, 429, "rate limit", {}, io.BytesIO())
        with self.assertRaisesRegex(ValueError, "限制访问"):
            updates.releases("1.5.1")
