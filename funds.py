"""Public order-size net flows (CNY) and quoted depth (lots)."""

import json
import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from urllib.parse import urlencode

from quotes import _get

_CN = timezone(timedelta(hours=8))
_ERRORS = (OSError, HTTPException, ValueError, TypeError, KeyError, IndexError, OverflowError)
_MARKETS = {
    "stocks": "m:0 t:6,m:1 t:2,m:0 t:80,m:1 t:23,m:0 t:81 s:2048",
    "industry": "m:90 t:2",
    "concept": "m:90 t:3",
}
_CODE = r"(?:(?:60|68|00|30)[0-9]{4}|920[0-9]{3})"
_FLOW = ("main", "small", "medium", "large", "super")
_LOCKS = [threading.Lock() for _ in range(64)]


def _num(value):
    try:
        n = float(value)
        return n if math.isfinite(n) else None
    except (ValueError, TypeError, OverflowError):
        return None


def _east(path, **params):
    host = "push2his" if params.get("klt") == 101 else "push2"
    url = f"https://{host}.eastmoney.com/api/qt/{path}/get?" + urlencode(params, safe=":,")
    return json.loads(_get(url, timeout=4))["data"]


def _series(kind, code):
    minute = kind == "minute"
    data = _east(
        "stock/fflow/kline" if minute else "stock/fflow/daykline",
        secid=f"{int(code.startswith('6'))}.{code}",
        klt=1 if minute else 101,
        lmt=241 if minute else 120,
        fields1="f1,f2,f3,f7",
        fields2="f51,f52,f53,f54,f55,f56,f57",
    )
    if data["code"] != code:
        raise ValueError("证券不匹配")
    rows = []
    for line in data["klines"]:
        stamp, *values = line.split(",")
        datetime.strptime(stamp, "%Y-%m-%d %H:%M" if minute else "%Y-%m-%d")
        if len(values) < 5:
            raise ValueError("资金字段不完整")
        rows.append(dict(time=stamp, **dict(zip(_FLOW, map(_num, values)))))
    if minute and rows:
        rows = [r for r in rows if r["time"][:10] == rows[-1]["time"][:10]]
    return {"items": rows, "at": rows[-1]["time"]}


def _ticks(code):
    symbol = ("sh" if code.startswith("6") else "sz") + code
    url = (
        "https://web.ifzq.gtimg.cn/appstock/app/dealinfo/getMingxiV2?code="
        + symbol
        + "&limit=100&direction=1"
    )
    data = json.loads(_get(url))["data"]
    rows = []
    for record in data["data"]:
        _, clock, price, _, lots, value, side = record.split("/")
        rows.append(dict(time=clock, price=_num(price), lots=_num(lots), amount=_num(value), side=side))
    return dict(
        items=rows, at=datetime.strptime(data["date"], "%Y%m%d").date().isoformat() + " " + rows[0]["time"]
    )


def _book(code):
    symbol = ("bj" if code.startswith("92") else "sh" if code.startswith("6") else "sz") + code
    text = _get("https://qt.gtimg.cn/q=" + symbol).decode("gb18030")
    fields = text.split('"')[1].split("~")
    if fields[2] != code:
        raise ValueError("证券不匹配")
    stamp = datetime.strptime(fields[30], "%Y%m%d%H%M%S")
    levels = []
    for side, start in (("ask", 19), ("bid", 9)):
        for i in range(5):
            price, lots = map(_num, fields[start + 2 * i : start + 2 * i + 2])
            valid = price and price > 0 and lots and lots > 0
            levels.append(
                dict(side=side, level=i + 1, price=price if valid else None, lots=lots if valid else None)
            )
    if not any(r["lots"] for r in levels):
        raise ValueError("暂无挂单")
    return dict(items=levels, at=stamp.isoformat(" "), price=_num(fields[3]), previous=_num(fields[4]))


def _ranking(kind):
    deadline = time.monotonic() + 16

    def page(n):
        for _ in range(2):
            if time.monotonic() >= deadline:
                break
            try:
                data = _east(
                    "clist",
                    pn=n,
                    pz=100,
                    po=1,
                    fid="f62",
                    fs=_MARKETS[kind],
                    fields="f12,f14,f62,f66,f72,f78,f84,f2,f3,f124",
                    fltt=2,
                )
                diff = data["diff"]
                if diff:
                    return int(data["total"]), list(diff.values()) if isinstance(diff, dict) else diff
            except _ERRORS:
                continue
        return 0, []

    total, first = page(1)
    if not first:
        raise ValueError("暂无排行")
    pages = min(80, math.ceil(total / 100))
    with ThreadPoolExecutor(5) as pool:
        batches = [first, *(rows for _, rows in pool.map(page, range(2, pages + 1)))]
    items, stamp = {}, 0
    for rows in batches:
        for row in rows:
            code = row["f12"]
            if not re.fullmatch(_CODE if kind == "stocks" else r"BK[0-9]+", code):
                continue
            stamp = max(stamp, _num(row.get("f124")) or 0)
            items[code] = dict(
                code=code,
                name=row["f14"],
                price=_num(row.get("f2")),
                change=_num(row.get("f3")),
                **{k: _num(row.get(f"f{i}")) for k, i in zip(_FLOW, (62, 84, 78, 72, 66))},
            )
    ordered = sorted(items.values(), key=lambda r: (r["main"] is not None, r["main"]), reverse=True)
    return dict(
        items=ordered,
        total=total,
        partial=len(items) < total,
        at=datetime.fromtimestamp(stamp, _CN).strftime("%Y-%m-%d %H:%M:%S") if stamp else None,
    )


def _watch(codes):
    if not 1 <= len(codes) <= 50 or not all(re.fullmatch(_CODE, c) for c in codes):
        raise ValueError("无效自选代码")
    secids = ",".join(f"{int(c.startswith('6'))}.{c}" for c in codes)
    try:
        data = _east("ulist.np", secids=secids, fields="f12,f62,f124", fltt=2)
        rows = data["diff"]
        items = []
        for row in rows.values() if isinstance(rows, dict) else rows:
            stamp, main = _num(row.get("f124")), _num(row.get("f62"))
            if row.get("f12") in codes and stamp and stamp > 0 and main is not None:
                at = datetime.fromtimestamp(stamp, _CN).strftime("%Y-%m-%d %H:%M:%S")
                items.append(dict(code=row["f12"], time=at, main=main))
    except _ERRORS:
        items = []
    return dict(items=items, source="东方财富")


def query(params, data_dir, ttl):
    kind = params.get("kind", "stocks")
    if kind == "watch":
        return _watch(params.get("codes", "").split(","))
    code = "" if kind in _MARKETS else params.get("code", "")
    if kind not in _MARKETS and (
        kind not in ("minute", "history", "book", "ticks", "main") or not re.fullmatch(_CODE, code)
        or (kind == "main" and code.startswith("92"))
    ):
        raise ValueError("无效资金请求")
    path = data_dir / "funds" / f"v3-{kind}{code}.json"
    source = "腾讯行情" if kind in ("book", "ticks") else "东方财富"
    with _LOCKS[hash(path) % len(_LOCKS)]:
        cached = None
        try:
            old = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(old, dict) and old.get("items") and old.get("kind") == kind and old.get("source") == source:
                cached = old
                if params.get("refresh") != "1" and 0 <= time.time() - path.stat().st_mtime < ttl:
                    return cached
        except _ERRORS:
            pass
        try:
            result = (
                _ranking(kind)
                if kind in _MARKETS
                else _book(code)
                if kind == "book"
                else _ticks(code)
                if kind == "ticks"
                else _series("minute" if kind == "main" else kind, code)
            )
            if kind not in ("book", "ticks") and not any(r["main"] is not None for r in result["items"]):
                raise ValueError("暂无净流入数据")
        except _ERRORS:
            if cached:
                return dict(cached, stale=True, message="更新失败，显示上次缓存")
            return dict(
                kind=kind, items=[], at=None, source=source, unavailable=True, message=f"{source}暂无可用数据"
            )
        result.update(kind=kind, source=source, fetched=datetime.now(_CN).strftime("%Y-%m-%d %H:%M:%S"))
        if not result["at"]:
            result.update(at=result["fetched"], fetchTimeOnly=True)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")
            tmp.replace(path)
        except OSError:
            pass
        return result
