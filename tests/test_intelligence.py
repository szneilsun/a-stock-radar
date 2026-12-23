import json
import os
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import archive
from intelligence import ledger, signals, sources, research
from intelligence.service import Desk, current, review


class ResearchTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.lab = archive.Archive(self.path / "lab.sqlite")
        self.now = datetime(2026, 9, 18, 15, 20, tzinfo=timezone(timedelta(hours=8)))
        self.days = sorted(
            str(d) for d in (self.now.date() - timedelta(days=i) for i in range(1, 90)) if d.weekday() < 5
        )[-59:]
        self.stocks = [
            dict(
                code=f"60000{i}",
                name=f"样本{i}",
                price=10.1,
                previous=10,
                pct=1,
                amount=1e8,
                dark=6e6,
                sector="银行",
                volumeMultiple=1.5,
                asof="2026-09-18 15:01:00",
            )
            for i in range(4)
        ]
        self.view = dict(asof="2026-09-18 15:01:00", indices=[dict(sessions=self.days)], stocks=self.stocks)
        self.desk = Desk(self.path, self.lab, lambda: self.now, lambda: (self.view, None), ())
        with closing(self.lab.connect()) as db, db:
            db.executemany(
                "INSERT INTO prices VALUES (?,?,?,?,?,?,?,?,?,?)",
                [
                    (d, s["code"], s["name"], 10, 10, 11, 9, 10.1, 100, 1000)
                    for d in self.days
                    for s in self.stocks
                ],
            )

    def test_similar_respects_coverage_and_cutoff(self):
        row = self.desk.build()["rows"][0]

        def cases():
            return research.analogues(self.lab, row, self.days[15])["cases"]

        with closing(self.lab.connect()) as db, db:
            db.executemany("INSERT INTO sessions VALUES (?,100,4)", [(d,) for d in self.days])
        self.assertFalse(cases())
        with closing(self.lab.connect()) as db, db:
            db.execute("INSERT INTO coverage VALUES (?,?)", (self.days[0], self.days[-1]))
        self.assertEqual({c["day"] for c in cases()}, set(self.days[6:8]))
        with closing(self.lab.connect()) as db, db:
            db.execute("DELETE FROM prices WHERE day=?", (self.days[9],))
        self.assertFalse(cases())

    def test_bulletin_lock(self):
        data = self.desk.build()
        with closing(ledger.connect(self.path)) as db:
            for t in ("15:29", "15:30", "15:35"):
                research.bulletin(db, dict(data, generated="2026-09-18 " + t))
        self.assertEqual([b["generated"] for b in self.desk.query({"briefs": ["1"]})], ["2026-09-18 15:30"])

    def test_compound_pit_and_cache(self):
        data = self.desk.query({})
        self.assertEqual(data["rows"][0]["returns"]["5"], round(100 * (1.01**5 - 1), 2))
        self.assertEqual(data["stats"][5]["count"], 4)
        self.assertTrue(data["rows"][0]["eligible"])
        self.assertTrue(self.desk.query({"since": [data["generated"]]})["unchanged"])
        self.assertFalse(self.desk.query({"history": ["1"]})["logs"])
        self.now += timedelta(days=3)
        self.assertTrue(self.desk.query({})["stale"])

    def test_gap_and_age(self):
        with closing(self.lab.connect()) as db, db:
            db.execute("DELETE FROM prices WHERE day=? AND code=?", (self.days[-3], "600000"))
            db.execute("DELETE FROM prices WHERE day=? AND code=?", (self.days[0], "600001"))
        self.stocks[2]["name"] = "*ST测试"
        self.stocks[3]["dark_time"] = "16:00:00"
        rows = {s["code"]: s for s in self.desk.build()["rows"]}
        self.assertIsNone(rows["600000"]["returns"]["5"])
        self.assertIsNotNone(rows["600000"]["returns"]["3"])
        self.assertFalse(rows["600001"]["eligible"])
        self.assertFalse(rows["600002"]["eligible"])
        self.assertIsNone(rows["600003"]["dark"])
        self.assertNotIn("资金", rows["600003"]["factors"])

    def test_no_splice_across_missing_index_session(self):
        self.days.pop()
        self.assertEqual(self.desk.build()["stats"][1]["count"], 0)

    def test_events(self):
        item = dict(
            title="银行宣布回购", time="2026-09-18 12:45", source="财联社", url="https://example.org/a"
        )
        items = [
            item,
            dict(item, time="2026-09-18 13:10"),
            dict(item, time="2026-09-19 11:30", title="银行减持"),
            dict(item, url="javascript:alert(1)", title="银行增长"),
            dict(item, title="银行否认增长传闻"),
        ]
        result = sources.events(items, ["银行"], self.now)
        self.assertEqual(len(result), 2)
        news = next(e for e in result if e["title"] == item["title"])
        self.assertEqual(news["time"], item["time"])
        self.assertGreater(news["impact"], 50)
        self.assertIsNone(next(e for e in result if "否认" in e["title"])["impact"])

    def test_foreign_stale(self):
        data = dict(
            fetched=self.now.timestamp(), items=[dict(code="00981", pct=3, asof="2026-09-18 14:10:00")]
        )
        (self.path / "hongkong.json").write_text(json.dumps(data))
        self.assertIn("半导体", sources.foreign(self.path, self.now)[1])
        self.assertFalse(sources.foreign(self.path, self.now + timedelta(hours=7))[1])
        self.assertFalse(sources.foreign(self.path, self.now - timedelta(hours=7))[1])

    def test_factor_missing(self):
        metrics = signals.score(signals.STOCK, 资金=None, 技术=80)
        self.assertEqual((metrics["score"], metrics["coverage"]), (80, 15))
        self.assertIsNone(signals.score(signals.STOCK, 资金=None)["score"])
        self.assertEqual(signals.limit("920021"), 30)
        self.assertEqual(signals.regime([dict(breadth=v) for v in (10, 50, 70)]), "恐慌")
        self.assertFalse(current("2026-09-18 14:50:00", self.now))
        self.assertTrue(current("2026-09-18 15:02:00", self.now + timedelta(days=3, hours=-7)))

    def test_lock_and_budget(self):
        data = self.desk.build()
        with closing(ledger.connect(self.path)) as db:
            sample = ledger.save(db, data, True)
            ledger.save(db, dict(data, generated="2026-09-18 20:30:00", rows=[]), True)
            self.assertEqual(db.execute("SELECT count(*) FROM reports").fetchone()[0], 1)
            with patch.dict(
                os.environ,
                dict(
                    RADAR_AI_URL="https://example.org/chat",
                    RADAR_AI_KEY="test",
                    RADAR_AI_MODEL="test",
                    RADAR_AI_MODE="budget",
                    RADAR_AI_MAX_CALL_CNY="11",
                    RADAR_AI_DAILY_CNY="10",
                ),
            ), patch("urllib.request.build_opener") as opener:
                review(db, sample)
                opener.assert_not_called()
        self.assertEqual(len(self.desk.query({"stamp": [data["generated"][:16]]})["picks"]), 4)

    def test_enterprise_daily_limit(self):
        from intelligence import model

        env = dict(
            RADAR_AI_URL="https://example.org/openai/v1/chat/completions",
            RADAR_AI_KEY="test",
            RADAR_AI_MODEL="openai/gpt-6-luna",
            RADAR_AI_MODE="enterprise",
        )
        with closing(ledger.connect(self.path)) as db, patch.dict(os.environ, env, clear=True), patch(
            "urllib.request.build_opener"
        ) as opener:
            sample = ledger.save(db, self.desk.build(), True)
            self.assertTrue(model.status()["enabled"])
            review(db, dict(sample, picks=[]))
            opener.assert_not_called()
            call = opener.return_value.open
            call.return_value.__enter__.return_value.read.return_value = (
                b'{"choices":[{"message":{"content":"OK"}}]}'
            )
            review(db, sample)
            review(db, sample)
            call.assert_called_once()
            self.assertEqual(json.loads(call.call_args.args[0].data)["model"], "gpt-6-luna")
            self.assertEqual(db.execute("SELECT content FROM reviews").fetchone()[0], "OK")
            os.environ["RADAR_AI_MODE"] = "unknown"
            self.assertFalse(model.status()["enabled"])

    def test_settlement_adjustments_and_limits(self):
        dates = [dict(day=str(i), benchmark=101, index_open=100) for i in range(7)]
        bars = {d["day"]: dict(prev=10, open=10, close=10, name="样本") for d in dates}
        bars["1"].update(prev=5, close=5.25)
        result = ledger.settle(dict(self.stocks[0], modes=[]), dates, bars)
        self.assertEqual(result["returns"]["3"], 4.85)
        self.assertEqual(result["excess"]["3"], 3.85)
        self.assertEqual(result["returns"]["1"], 0)
        bars["0"]["open"] = 11
        self.assertFalse(ledger.settle(dict(self.stocks[0], modes=[]), dates, bars)["returns"])
        bars["0"]["open"] = 10
        del bars["1"]
        self.assertNotIn("3", ledger.settle(dict(self.stocks[0], modes=[]), dates, bars)["returns"])

    def test_bj_archive(self):
        import io, struct, zipfile

        payload = io.BytesIO()
        with zipfile.ZipFile(payload, "w") as data:
            data.writestr("bj260918.cod", struct.pack("<6s26xH6x32s78x", b"920021", 0, b"BJ"))
            data.writestr(
                "bj260918.md1", struct.pack("<4x5d12xQ8xd", 10, 10, 11, 9, 10.1, 100, 1000).ljust(512, b"\0")
            )
        rows = archive.read_package(payload.getvalue(), "2026-09-18", True)
        self.assertEqual(rows[0][1], "920021")
        self.assertEqual(rows[0][7], 10.1)

    def test_partial_settlement(self):
        with closing(ledger.connect(self.path)) as db, closing(self.lab.connect()) as lab:
            ledger.save(db, self.desk.build(), True)
            with lab:
                lab.execute("INSERT INTO coverage VALUES ('2026-09-18','2026-09-22')")
                lab.executemany(
                    "INSERT INTO sessions VALUES (?,?,?)",
                    [("2026-09-18", 100, 4), ("2026-09-21", 101, 4), ("2026-09-22", 102, None)],
                )
                lab.execute("INSERT INTO benchmark_open VALUES ('2026-09-21',100)")
                lab.execute(
                    "INSERT INTO prices VALUES ('2026-09-21','600000','样本0',10,10,11,9,10.2,100,1000)"
                )
            trades = ledger.results(db, self.lab, "2026-09-22")["trades"]
            self.assertEqual(trades[0]["excess"], {"1": 1.0})
            self.assertFalse(trades[1]["returns"])

    def test_roles_and_archive_once(self):
        from intelligence import analyst

        d = self.desk.analyst
        report = self.desk.build()
        now = self.now.replace(hour=15, minute=30)
        with patch("intelligence.analyst.model.enterprise", return_value=True), patch(
            "intelligence.analyst.model.settings", return_value=True
        ), patch("intelligence.analyst.threading.Thread") as t:
            d.schedule(report, now)
            d.schedule(report, now)
            self.assertEqual(t.call_count, 1)
        with patch("intelligence.analyst.complete", return_value=("分析", 15)) as call:
            d.publish("2026-09-18 15:30", report)
            self.assertEqual(call.call_count, 8)
            self.assertIn("策略统计", call.call_args.args[1])
        result = d.reports()[0]
        self.assertEqual((result["tokens"], len(result["opinions"])), (120, 7))
        self.assertIsNone(analyst.slot_for(now.replace(hour=9, minute=30)))
        self.assertEqual(len(analyst.SCHEDULE), 10)

    def test_manual_privacy_access_and_limits(self):
        d = self.desk.analyst
        with patch("intelligence.analyst.access_code", return_value="only-test"), patch(
            "intelligence.analyst.model.enterprise", return_value=True
        ), patch("intelligence.analyst.model.settings", return_value=True), patch(
            "intelligence.analyst.complete", return_value=("反馈", 10)
        ) as call:
            request = dict(kind="portfolio", codes=["600001"], weights=[100], note="private-note", cost=12345)
            with self.assertRaises(ValueError):
                d.ask(request, "wrong")
            with self.assertRaises(ValueError):
                d.ask(request, "only-test")
            call.assert_not_called()
            d.ask(dict(request, consent=True), "only-test")
            facts = call.call_args.args[1]
            self.assertNotIn("private-note", str(facts))
            self.assertNotIn("cost", facts)
            self.assertEqual(facts["权重百分比"], {"600001": 100})
            for _ in range(2):
                d.ask(dict(kind="stock", codes=["600001"]), "only-test")
            self.assertEqual(call.call_count, 2)
            for _ in range(3):
                d.ask(dict(kind="ask", question="样本1"), "only-test")
            self.assertEqual(call.call_args.args[1]["stocks"][0]["code"], "600001")
            with self.assertRaisesRegex(ValueError, "限额"):
                d.ask(dict(kind="ask", question="行情"), "only-test")
            self.assertEqual(d.reports(), [])
            self.now += timedelta(days=4)
            with self.assertRaisesRegex(ValueError, "过期"):
                d.ask(dict(kind="ask", question="行情"), "only-test")


class ModelTest(unittest.TestCase):
    def test_file_and_budget(self):
        from intelligence import model

        with tempfile.TemporaryDirectory() as folder, patch.dict(
            os.environ, {"CREDENTIALS_DIRECTORY": folder, "RADAR_AI_MODEL": "demo"}, clear=True
        ):
            path = Path(folder) / "radar-localai"
            self.assertIsNone(model.settings())
            path.write_text("base_url: https://example.org/openai/v1/\napikey: a:b\n")
            self.assertEqual(
                model.settings(), ("https://example.org/openai/v1/chat/completions", "a:b", "demo")
            )
            self.assertEqual(model.status(), {"configured": True, "enabled": False})
            os.environ["RADAR_AI_MAX_CALL_CNY"] = "1"
            self.assertTrue(model.status()["enabled"])
            os.environ["RADAR_AI_URL"] = "https://other.example.org"
            self.assertIsNone(model.settings())
            del os.environ["RADAR_AI_URL"]
            path.write_text("base_url: http://example.org\napikey: test")
            self.assertIsNone(model.settings())

    def test_final_only(self):
        from intelligence.model import final_text

        self.assertEqual(final_text({"message": {"content": "<reasoning>hidden\ntext</reasoning> OK"}}), "OK")
        for text in ["<reasoning>unfinished", "<think>hidden</think>", None]:
            with self.assertRaises(ValueError):
                final_text({"message": {"content": text}})

    def test_provider_prefix(self):
        from intelligence.model import request_model

        name = "openai/gpt-6-luna"
        self.assertEqual(request_model("https://example.org/openai/v1/chat/completions", name), "gpt-6-luna")
        self.assertEqual(request_model("https://example.org/v1/chat/completions", name), name)
