"""Bounded public disclosure snapshots. Failure leaves the prior cache untouched."""

import json
import math
import re
import time
from urllib.parse import urlencode

import quotes
from .sources import read, fresh


def period(today):
    # Use the latest quarter past its general statutory disclosure deadline.
    suffix = (
        "09-30"
        if today.month >= 11
        else "06-30" if today.month >= 9 else "03-31" if today.month >= 5 else None
    )
    return f"{today.year}-{suffix}" if suffix else f"{today.year-1}-09-30"


def financials(path, now, save):
    target = path / "research-finance.json"
    if target.exists() and 0 <= now.timestamp() - target.stat().st_mtime < 86400:
        return
    report = period(now.date())
    data = {}
    for page in range(1, 17):
        params = dict(
            reportName="RPT_LICO_FN_CPD",
            columns="SECURITY_CODE,NOTICE_DATE,REPORTDATE,YSTZ,SJLTZ,WEIGHTAVG_ROE",
            pageSize=500,
            pageNumber=page,
            sortColumns="SECURITY_CODE",
            sortTypes="1",
            filter=f"(REPORTDATE='{report}')",
        )
        url = "https://datacenter-web.eastmoney.com/api/data/v1/get?" + urlencode(params)
        result = json.loads(quotes._get(url, timeout=10))["result"]
        for row in result["data"]:
            code = row["SECURITY_CODE"]
            notice = (row["NOTICE_DATE"] or "")[:10]
            values = [row[k] for k in ("YSTZ", "SJLTZ", "WEIGHTAVG_ROE")]
            if not (
                report < notice < str(now.date())
                and row["REPORTDATE"][:10] == report
                and all(type(v) in (int, float) and math.isfinite(v) for v in values)
            ):
                continue
            revenue, profit, roe = values
            score = (
                50
                + max(-15, min(15, revenue * 0.6))
                + max(-20, min(20, profit * 0.5))
                + max(-15, min(15, roe - 5))
            )
            data[code] = dict(
                notice=notice,
                score=round(score, 1),
                revenue=round(revenue, 2),
                profit=round(profit, 2),
                roe=round(roe, 2),
            )
        if page >= result["pages"]:
            break
        time.sleep(0.15)
    else:
        raise ValueError("财务分页超限")
    if len(data) < 3000:
        raise ValueError("财务样本不足")
    save(target, dict(asof=now.strftime("%Y-%m-%d %H:%M:%S"), period=report, items=data))


def notices(path, now, save):
    url = (
        "https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=100&page_index=1&ann_type=A"
    )
    payload = json.loads(quotes._get(url, timeout=10))
    items = []
    for row in payload["data"]["list"]:
        article = row["art_code"]
        stamp = (row.get("display_time") or "")[:19]
        if not re.fullmatch("AN[0-9]+", article) or not stamp or not row.get("title"):
            continue
        for issuer in row["codes"]:
            code = issuer["stock_code"]
            if re.fullmatch(r"(?:60|68|00|30|92)\d{4}", code):
                items.append(
                    dict(
                        title=row["title"],
                        time=stamp,
                        source="东方财富公告",
                        code=code,
                        url=f"https://data.eastmoney.com/notices/detail/{code}/{article}.html",
                    )
                )
                break
    if items:
        target = path / "research-notices.json"
        by_url = {
            row["url"]: row
            for row in read(target).get("items", []) + items
            if fresh(row.get("time"), now, 72)
        }
        save(target, dict(items=sorted(by_url.values(), key=lambda r: r["time"], reverse=True)[:3000]))


def pages(name, fields, key, filters):
    for page in range(1, 17):
        params = dict(
            reportName=name,
            columns=fields,
            pageSize=500,
            pageNumber=page,
            sortColumns=key + ",SECURITY_CODE",
            sortTypes="1,1",
            filter=filters,
        )
        url = "https://datacenter-web.eastmoney.com/api/data/v1/get?" + urlencode(params)
        response = json.loads(quotes._get(url, timeout=10))
        if not response.get("result") and response.get("code") == 9201:
            return
        result = response["result"]
        yield from result["data"]
        if page >= result["pages"]:
            return
        time.sleep(0.25)
    raise ValueError("分页数据不完整")


def forward(path, now, save):
    from datetime import timedelta

    for name, key, fields in [
        ("RPT_LIFT_STAGE", "FREE_DATE", "FREE_SHARES_TYPE,TOTAL_RATIO"),
        ("RPT_PUBLIC_BS_APPOIN", "APPOINT_PUBLISH_DATE", "REPORT_TYPE_NAME,IS_PUBLISH"),
    ]:
        target = path / (name + ".json")
        if fresh(read(target).get("asof"), now, 6):
            continue
        items = []
        start = now.date()
        end = start + timedelta(days=30)
        for row in pages(
            name,
            "SECURITY_CODE,SECURITY_NAME_ABBR," + key + "," + fields,
            key,
            f"({key}>='{start}')({key}<='{end}')",
        ):
            day = row[key][:10]
            code = row["SECURITY_CODE"]
            if (
                not str(start) <= day <= str(end)
                or not re.fullmatch(r"\d{6}", code)
                or str(row.get("IS_PUBLISH")) == "1"
            ):
                continue
            if key == "FREE_DATE":
                text = "拟解禁 · " + str(row["FREE_SHARES_TYPE"])
                if row.get("TOTAL_RATIO") is not None:
                    text += f" · 占总股本 {row['TOTAL_RATIO']*100:.2f}%"
                url = "https://data.eastmoney.com/dxf/q/" + code + ".html"
            else:
                text = "预约披露 · " + str(row["REPORT_TYPE_NAME"])
                url = "https://data.eastmoney.com/bbsj/yypl.html"
            items.append(dict(date=day, title=row["SECURITY_NAME_ABBR"] + " · " + text, code=code, url=url))
        save(target, dict(asof=now.strftime("%Y-%m-%d %H:%M:%S"), items=items))


def institution(path, now, save):
    target = path / "research-institution.json"
    if fresh(read(target).get("asof"), now, 6):
        return
    data = {}
    for r in pages(
        "RPT_DMSK_TS_STOCKNEW",
        "SECURITY_CODE,TRADE_DATE,PE_DYNAMIC,ORG_PARTICIPATE",
        "TRADE_DATE",
        f"(TRADE_DATE<='{now.date()}')",
    ):
        if r["TRADE_DATE"][:10] == str(now.date()) and now.hour < 15:
            continue
        data[r["SECURITY_CODE"]] = dict(
            day=r["TRADE_DATE"][:10],
            pe=round(r["PE_DYNAMIC"], 2) if r["PE_DYNAMIC"] else None,
            org=round(100 * r["ORG_PARTICIPATE"], 2) if r["ORG_PARTICIPATE"] is not None else None,
        )
    if len(data) > 3000:
        save(target, dict(asof=now.strftime("%Y-%m-%d %H:%M:%S"), items=data))
