import unittest
from copy import copy
from datetime import date, timedelta

import formulas
import engine


def bar(i, close=10):
    return dict(
        date=str(date(2026, 1, 1) + timedelta(days=i)),
        open=10,
        high=12,
        low=8,
        close=close,
        volume=100,
        amount=120000,
        prev=10,
    )


class LocalSignals(unittest.TestCase):
    def test_cash_and_activity(self):
        b = dict(open=61.4, high=63.88, low=61.06, close=62.70, amount=309069687)
        self.assertAlmostEqual(formulas.hxf_dark(b), 25722829.263764493)
        self.assertAlmostEqual(formulas.hxf_dark(bar(0, 9)), -120000 / 23)
        self.assertAlmostEqual(formulas.hxf_dark(bar(0)), 20000)
        self.assertAlmostEqual(formulas.point(bar(0, 9), 10)["dark"], -120000 * 1.3 / 22.7)
        self.assertEqual(formulas.point(bar(0), 10)["dark"], 0)
        self.assertAlmostEqual(formulas.point(bar(0), 10)["activity"], 54)
        self.assertIsNone(formulas.point(dict(bar(0), high=10, low=10), 10)["dark"])
        self.assertIsNone(formulas.point(dict(bar(0), amount=None), 10)["dark"])
        self.assertIsNone(formulas.point(bar(0), None)["activity"])

    def test_estimate_weak_move_damping(self):
        up = dict(bar(0, 11), amount=2_500_000_000)
        base = formulas.estimate_dark(up, 10)
        self.assertAlmostEqual(formulas.estimate_dark(dict(up, close=9), 10), -base)
        self.assertAlmostEqual(formulas.estimate_dark(up, None), base)
        self.assertLess(formulas.estimate_dark(bar(0, 10.01), 10), formulas.hxf_dark(bar(0, 10.01)))
        self.assertIsNone(formulas.estimate_dark(dict(up, high=10), 10))

    def test_inflow_turnover_threshold(self):
        cases = (
            (11, 2_750_000_000, 2_750_000_000),
            (11, 3_000_000_000, 3_000_000_000),
            (11, 12_000_000_000, 6_000_000_000),
            (9, 10_000_000_000, -5_000_000_000),
        )
        for close, amount, signed_effective_amount in cases:
            with self.subTest(close=close, amount=amount):
                quote = dict(bar(0, close), amount=amount)
                self.assertAlmostEqual(
                    formulas.estimate_dark(quote, 10), signed_effective_amount * 1.3 / 22.7, places=6
                )

    def test_gs_and_no_future_values(self):
        bars = [bar(i) for i in range(50)] + [dict(bar(50, 12), high=12.2)]
        computed = formulas.series("688333", bars)
        self.assertEqual(computed[-1]["gs"], "G")
        self.assertEqual(computed, formulas.series("688333", bars + [bar(51, 8)])[:-1])
        state = formulas.GS()
        for b in bars[:-1]:
            state.step(b)
        self.assertEqual(copy(state).step(bars[-1]), "G")
        self.assertEqual(copy(state).step(bar(50, 8)), "S")
        self.assertIsNone(computed[0]["gs"])
        self.assertTrue(all("下" not in r["trend"] for r in computed))

    def test_import_precedence(self):
        local = formulas.series("688333", [bar(0)])
        raw = dict(
            date=bar(0)["date"], code="688333", dark_time="14:00:00", dark_source="feed", dark=None, light=10
        )
        row = formulas.merge(local, [raw])[0]
        self.assertIsNone(row["dark"])
        self.assertEqual(row["light"], 10)
        self.assertEqual(row["activity"], 54)
        self.assertEqual(row["gs_source"], formulas.SOURCE)
        self.assertEqual(local[0]["dark"], 0)

    def test_rolling_and_gap(self):
        rows = formulas.series("688333", [bar(i, 11) for i in range(5)])
        calendar = [r["date"] for r in rows]
        item = engine.screen(rows, [], calendar)[0]
        self.assertAlmostEqual(item["dark3"], 3 * 120000 * 1.3 / 22.7)
        self.assertAlmostEqual(item["dark5"], 5 * 120000 * 1.3 / 22.7)
        self.assertIsNone(engine.screen(rows[1:], [], calendar)[0]["dark5"])
        self.assertIsNone(engine.screen(rows[:2] + rows[3:], [], calendar)[0]["dark3"])
