"""Public short-term market feeds. Dates are provider sessions, not fetch dates."""

import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from http.client import HTTPException
from threading import Lock
from urllib.parse import urlencode
from urllib.request import Request, urlopen

_CN = timezone(timedelta(hours=8))
_CODE = re.compile(r"(?:00|30|60|68|92)\d{4}")
_EVENTS = {
    4: "封涨停板",
    8: "封跌停板",
    16: "打开涨停板",
    32: "打开跌停板",
    8193: "大笔买入",
    8194: "大笔卖出",
    8201: "火箭发射",
    8204: "加速下跌",
}
_LOCKS = [Lock() for _ in range(32)]


def _json(url, params=None, body=None):
    headers = {"User-Agent": "Mozilla/5.0"}
    if "10jqka.com.cn" in url:
        headers["Referer"] = "https://data.10jqka.com.cn/"
    if params:
        url += "?" + urlencode(params, safe=",")
    if body:
        headers["Content-Type"] = "application/json"
    req = Request(url, data=json.dumps(body).encode() if body else None, headers=headers)
    with urlopen(req, timeout=5) as response:
        return json.loads(response.read())


def _reasons(day):
    params = dict(
        page=1,
        limit=100,
        field="199112,330329,330325,330324,330323," + ",".join(map(str, range(9001, 9015))),
        filter="HS,GEM2STAR",
        order_field=330329,
        order_type=0,
    )
    if day:
        params["date"] = day.replace("-", "")
    items = []
    while True:
        data = _json("https://data.10jqka.com.cn/dataapi/limit_up/limit_up_pool", params)["data"]
        session = datetime.strptime(str(data["date"]), "%Y%m%d").date().isoformat()
        if day and day != session:
            raise ValueError("日期不符")
        day = session
        items.extend(
            dict(
                code=r["code"],
                name=r["name"],
                reason=r["reason_type"] or "",
                board=r["limit_up_type"],
                level=r.get("high_days"),
                breaks=r.get("open_num"),
                pct=r.get("change_rate"),
            )
            for r in data["info"]
        )
        if params["page"] >= data["page"]["count"]:
            break
        params.update(page=params["page"] + 1, date=data["date"])
    if len({r["code"] for r in items}) != data["page"]["total"]:
        raise ValueError("涨停池不完整")
    return day, items


def _events():
    rows = _json(
        "https://push2ex.eastmoney.com/getAllStockChanges",
        dict(
            type=",".join(map(str, _EVENTS)),
            pageindex=0,
            pagesize=300,
            ut="7eea3edcaed734bea9cbfc24409ed989",
            dpt="wzchanges",
        ),
    )["data"]["allstock"]
    items = []
    for r in rows:
        if not _CODE.fullmatch(r["c"]):
            continue
        t = int(r["t"])
        values = r["i"].split(",")
        stamp = str(r["tm"]).zfill(6)
        items.append(
            dict(
                code=r["c"],
                name=r["n"],
                event=_EVENTS[t],
                time=f"{stamp[:2]}:{stamp[2:4]}:{stamp[4:]}",
                price=float(values[0 if t < 100 else 1]),
                pct=round(float(values[2 if t >= 8193 else -1]) * 100, 2),
            )
        )
    return "", items


def _hot():
    rows = _json(
        "https://emappdata.eastmoney.com/stockrank/getAllCurrentList",
        body=dict(
            appId="appId01", globalId="786e4c21-70dc-435a-93bb-38", marketType="", pageNo=1, pageSize=100
        ),
    )["data"]
    return "", [
        dict(code=r["sc"][-6:], rank=r["rk"], move=r.get("hisRc"))
        for r in rows
        if _CODE.fullmatch(r["sc"][-6:])
    ]


def _report(name, condition, sort, size=500):
    params = dict(
        reportName=name, columns="ALL", filter=condition, pageSize=size, sortColumns=sort, sortTypes=-1
    )
    result = _json("https://datacenter-web.eastmoney.com/api/data/v1/get", params)["result"]
    if size > 1 and result["pages"] > 1:
        raise ValueError("榜单不完整")
    return result["data"]


def _dragon(day):
    name = "RPT_DAILYBILLBOARD_DETAILSNEW"
    condition = '(SECURITY_TYPE_CODE="058001001")'
    if not day:
        day = _report(name, condition, "TRADE_DATE", 1)[0]["TRADE_DATE"][:10]
    rows = _report(name, condition + f"(TRADE_DATE='{day}')", "BILLBOARD_NET_AMT")
    return day, [
        dict(
            code=r["SECURITY_CODE"],
            name=r["SECURITY_NAME_ABBR"],
            reason=r["EXPLANATION"],
            trade=str(r["TRADE_ID"]),
            pct=r["CHANGE_RATE"],
            buy=r["BILLBOARD_BUY_AMT"],
            sell=r["BILLBOARD_SELL_AMT"],
            net=r["BILLBOARD_NET_AMT"],
        )
        for r in rows
    ]


def _seats(day, code):
    def side(key):
        rows = _report(
            "RPT_BILLBOARD_DAILYDETAILS" + key, f"""(TRADE_DATE='{day}')(SECURITY_CODE="{code}")""", key
        )
        return [
            dict(
                code=code,
                trade=str(r["TRADE_ID"]),
                side=key,
                name=r["OPERATEDEPT_NAME"],
                buy=r["BUY"],
                sell=r["SELL"],
                net=r["NET"],
            )
            for r in rows
        ]

    with ThreadPoolExecutor(2) as workers:
        return day, [r for group in workers.map(side, ("BUY", "SELL")) for r in group]


def query(params, data_dir, ttl):
    kind = params.get("kind", "reasons")
    day = params.get("day", "") if kind in ("reasons", "dragon", "seats") else ""
    code = params.get("code", "") if kind == "seats" else ""
    if day and date.fromisoformat(day).isoformat() != day:
        raise ValueError("日期格式应为 YYYY-MM-DD")
    if kind == "seats" and (not day or not _CODE.fullmatch(code)):
        raise ValueError("席位需要交易日和股票代码")
    feeds = dict(
        reasons=lambda: _reasons(day),
        radar=_events,
        hot=_hot,
        dragon=lambda: _dragon(day),
        seats=lambda: _seats(day, code),
    )
    if kind not in feeds:
        raise ValueError("未知榜单")
    path = data_dir / f"pulse-{kind}-{day or 'latest'}{code}.json"
    with _LOCKS[hash(path) % len(_LOCKS)]:
        old = None
        try:
            cached = json.loads(path.read_text(encoding="utf8"))
            if isinstance(cached.get("items"), list) and "day" in cached and "at" in cached:
                old = cached
                if not params.get("refresh") and 0 <= time.time() - path.stat().st_mtime < ttl:
                    return old
        except (OSError, ValueError, AttributeError):
            pass
        try:
            session, items = feeds[kind]()
            if not items and kind != "radar":
                raise ValueError("暂无数据")
        except (OSError, HTTPException, ValueError, KeyError, TypeError, IndexError, AttributeError):
            if old:
                return dict(old, stale=True, error="更新失败，显示上次快照")
            return dict(items=[], day=day, at="", error="数据暂不可用")
        result = dict(items=items, day=session, at=datetime.now(_CN).strftime("%Y-%m-%d %H:%M:%S"))
        try:
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf8")
            tmp.replace(path)
        except OSError:
            pass
        return result
