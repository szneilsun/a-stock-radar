"""Daily close signals, next-open fills. No live orders."""

import json
import math
import re
import statistics
from contextlib import closing
from decimal import ROUND_HALF_UP, Decimal

import engine
import formulas


def setting(p, key, default, minimum, maximum):
    value = float(p.get(key, default))
    if not minimum <= value <= maximum:
        raise ValueError("账户或费用参数超出范围")
    return value


def account(p):
    capital = setting(p, "capital", 100000, 1000, 1e9)
    return dict(
        initial=capital,
        cash=capital,
        positions={},
        fees=0,
        orders=[],
        curve=[],
        commission=setting(p, "commission", 2.5, 0, 100) / 10000,
        tax=setting(p, "tax", 5, 0, 100) / 10000,
        slip=setting(p, "slip", 5, 0, 500) / 10000,
    )


def cents(x):
    return float(Decimal(str(x)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP))


def fills(a, day, market, requests):
    """Orders submitted after the prior close; sell only previously available shares."""
    available = {k: v["qty"] for k, v in a["positions"].items()}
    for req in requests:
        code, side = req["code"], req["side"]
        if not re.fullmatch(r"(?:60|68|00|30)[0-9]{4}", code) or side not in ("buy", "sell"):
            raise ValueError("仅支持沪深 A 股买卖")
        r = market.get(code)
        pos = a["positions"].get(code)
        buy = side == "buy"
        order = dict(day=day, code=code, side=side, name=r["name"] if r else code, qty=0, fee=0, price=None)
        a["orders"].append(order)
        if buy and not pos and len(a["positions"]) >= a.get("slots", 1000):
            order["status"] = "持仓已满"
            continue
        if not r or not r["volume"] or r["prev"] <= 0 or r["open"] <= 0:
            order["status"] = "停牌或无有效报价"
            continue
        limit = 0.20 if code.startswith(("30", "68")) else 0.10
        if "ST" in r["name"].upper() and limit == 0.10 and buy:
            order["status"] = "风险警示股不买入"
            continue
        bound = cents(r["prev"] * (1 + limit if buy else 1 - limit))
        if (buy and r["open"] >= bound) or (not buy and r["open"] <= bound):
            order["status"] = "开盘涨停" if buy else "开盘跌停"
            continue
        price = cents(min(r["high"], max(r["low"], r["open"] * (1 + a["slip"] if buy else 1 - a["slip"]))))
        if "budget" in req:
            budget = min(a["cash"], req["budget"])
            qty = int((budget - max(5, budget * a["commission"])) / price / 100) * 100
        else:
            qty = req["qty"]
            if type(qty) is not int or qty <= 0 or qty > 100000000 or qty % 100:
                raise ValueError("股数须为正整百股")
        if qty <= 0 or (buy and code.startswith("68") and qty < 200):
            order["status"] = "不足最低申报量"
            continue
        if not buy and qty > available.get(code, 0):
            order["status"] = "T+1 可卖不足"
            continue
        value = cents(price * qty)
        fee = cents(max(5, value * a["commission"])) + (0 if buy else cents(value * a["tax"]))
        if buy and value + fee > a["cash"]:
            order["status"] = "现金不足"
            continue
        if buy:
            if not pos:
                pos = dict(code=code, name=r["name"], qty=0, cost=0, last=price)
                a["positions"][code] = pos
            pos["cost"] += value + fee
            pos["qty"] += qty
        else:
            available[code] -= qty
            cost = pos["cost"] * qty / pos["qty"]
            order["profit"] = cents(value - fee - cost)
            pos["cost"] -= cost
            pos["qty"] -= qty
            if not pos["qty"]:
                del a["positions"][code]
        a["cash"] = cents(a["cash"] + (-value if buy else value) - fee)
        a["fees"] = cents(a["fees"] + fee)
        order.update(price=price, qty=qty, fee=cents(fee), status="已成交")


def mark(a, session, market):
    value = a["cash"]
    for code, p in a["positions"].items():
        if code in market:
            p["last"] = market[code]["close"]
        p["value"] = cents(p["last"] * p["qty"])
        p["profit"] = cents(p["value"] - p["cost"])
        value += p["value"]
    a["day"] = session["day"]
    a["nav"] = cents(value)
    base = a.setdefault("base", session["benchmark"])
    a["curve"].append(
        dict(
            day=a["day"],
            nav=a["nav"],
            pct=(value / a["initial"] - 1) * 100,
            benchmark=(session["benchmark"] / base - 1) * 100,
        )
    )


def summary(a):
    peak = a["initial"]
    dd = 0
    returns = []
    for last, row in zip(a["curve"], a["curve"][1:]):
        peak = max(peak, row["nav"])
        dd = min(dd, row["nav"] / peak - 1)
        returns.append(row["nav"] / last["nav"] - 1)
    sd = statistics.stdev(returns) if len(returns) > 1 else 0
    profits = [o["profit"] for o in a["orders"] if "profit" in o]
    a.update(
        drawdown=dd * 100,
        sharpe=statistics.mean(returns) * math.sqrt(252) / sd if sd else None,
        winRate=100 * sum(p > 0 for p in profits) / len(profits) if profits else None,
        trades=len(profits),
        blocked=sum(not o["qty"] for o in a["orders"]),
    )
    return a


def market_on(db, day):
    return {r["code"]: r for r in db.execute("SELECT * FROM prices WHERE day=?", (day,))}


def run(archive, p, signals):
    a = account(p)
    slots = int(setting(p, "slots", 5, 1, 30))
    a["slots"] = slots
    interval = int(setting(p, "interval", 3, 1, 60))
    strategy = p["strategy"]
    if strategy not in ("strong", "weak", "liquid") and strategy not in engine.STRATEGIES:
        raise ValueError("未知策略")
    scope = set(p.get("codes", []))
    if not all(re.fullmatch(r"(?:60|68|00|30)[0-9]{4}", s) for s in scope):
        raise ValueError("仅支持沪深股票代码")
    with closing(archive.connect()) as db:
        days = archive.sessions(db, p["start"], p["end"])
        if len(days) < 2:
            raise ValueError("至少需要两个已入库交易日")
        selected = {}
        if strategy in engine.STRATEGIES and p.get("local") is True:
            if not scope or len(scope) > 80 or strategy in ("hidden_in", "hidden_out", "sector"):
                raise ValueError("本地公式需要 1 至 80 只沪深股票，暂不支持明盘及板块共振")
            dates = [r["day"] for r in days]
            warm = []
            for r in db.execute(
                "SELECT day,n FROM sessions WHERE day<? ORDER BY day DESC LIMIT 45", (dates[0],)
            ):
                if not r["n"]:
                    break
                warm.append(r["day"])
            calendar = warm[::-1] + dates
            bars, local = {}, []
            for r in db.execute(
                "SELECT *,day AS date FROM prices WHERE day BETWEEN ? AND ? AND code IN ("
                + ",".join("?" for _ in scope)
                + ") ORDER BY day",
                (calendar[0], calendar[-1], *scope),
            ):
                bars.setdefault(r["code"], {})[r["date"]] = dict(r)
            for code, history in bars.items():
                local.extend(formulas.series(code, list(history.values()), extra=False))
            if not local or (strategy in ("gs", "triple") and not any(r["gs"] is not None for r in local)):
                raise ValueError("历史行情不足，请先补齐公式历史")
            for i, s in engine._features(local, calendar, bars=bars):
                if i >= len(warm) and strategy in s["pools"]:
                    selected.setdefault(i - len(warm), set()).add(s["code"])
        elif strategy in engine.STRATEGIES:
            # Only hydrate prices for imported indicator dates and their prior session.
            dates = [r["day"] for r in days]
            bars = {}
            for s in signals:
                if s["date"] not in dates:
                    continue
                i = dates.index(s["date"])
                for d in dates[max(0, i - 1) : i + 1]:
                    r = db.execute("SELECT * FROM prices WHERE day=? AND code=?", (d, s["code"])).fetchone()
                    if r:
                        bars.setdefault(s["code"], {})[d] = dict(r)
            if not bars:
                raise ValueError("区间内没有对应的收盘指标")
            for i, s in engine._features(signals, dates, bars=bars):
                if strategy in s["pools"]:
                    selected.setdefault(i, set()).add(s["code"])
        pending = []
        for i, session in enumerate(days):
            day = session["day"]
            market = market_on(db, day)
            fills(a, day, market, pending)
            mark(a, session, market)
            pending = []
            if i % interval or i == len(days) - 1:
                continue
            choices = []
            for code, r in market.items():
                if scope and code not in scope:
                    continue
                if strategy in engine.STRATEGIES and code not in selected.get(i, ()):
                    continue
                if r["prev"] <= 0 or "ST" in r["name"].upper() or r["name"].startswith(("N", "C", "退")):
                    continue
                change = r["close"] / r["prev"] - 1
                score = change if strategy == "strong" else -change if strategy == "weak" else r["amount"]
                choices.append((score, code))
            target = [code for _, code in sorted(choices, reverse=True)[:slots]]
            pending = [
                dict(side="sell", code=c, qty=v["qty"]) for c, v in a["positions"].items() if c not in target
            ]
            pending.extend(
                dict(side="buy", code=c, budget=a["nav"] / slots) for c in target if c not in a["positions"]
            )
    return summary(a)


def paper(archive, p):
    with closing(archive.connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if p["action"] == "create":
            a = account(p)
            day = archive.sessions(db, p["start"], p["start"])[0]
            mark(a, day, {})
            a["id"] = db.execute("INSERT INTO accounts(state) VALUES(?)", ("{}",)).lastrowid
        else:
            latest = db.execute("SELECT state FROM accounts ORDER BY id DESC LIMIT 1").fetchone()
            if not latest:
                raise ValueError("请先新建模拟账户")
            a = json.loads(latest[0])
            if (a["id"], a["day"]) != (p["id"], p["day"]):
                raise ValueError("账户已更新，请刷新页面")
            nxt = db.execute("SELECT min(day) FROM sessions WHERE day>?", (a["day"],)).fetchone()[0]
            if not nxt:
                raise ValueError("没有后续交易日，请补充历史库")
            session = archive.sessions(db, a["day"], nxt)[1]
            market = market_on(db, nxt)
            orders = p.get("orders", [])
            if not isinstance(orders, list) or len(orders) > 50:
                raise ValueError("每次最多提交 50 笔模拟委托")
            fills(a, nxt, market, [{k: r[k] for k in ("code", "qty", "side")} for r in orders])
            mark(a, session, market)
        summary(a)
        db.execute("UPDATE accounts SET state=? WHERE id=?", (json.dumps(a, allow_nan=False), a["id"]))
        return a
