"""Public stock classifications and editorial news from Eastmoney."""

import html
import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from quotes import _get

_EXTRA = {
    "counts": (
        "RPT_HOLDERNUM_DET",
        "END_DATE",
        "HOLDER_NUM,HOLDER_NUM_CHANGE,HOLDER_NUM_RATIO,AVG_HOLD_NUM,HOLD_NOTICE_DATE",
    ),
    "unlock": (
        "RPT_LIFT_STAGE",
        "FREE_DATE",
        "FREE_SHARES_TYPE,ABLE_FREE_SHARES,CURRENT_FREE_SHARES,TOTAL_RATIO",
    ),
    "dividend": (
        "RPT_SHAREBONUS_DET",
        "REPORT_DATE",
        "IMPL_PLAN_PROFILE,ASSIGN_PROGRESS,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE",
    ),
    "survey": (
        "RPT_ORG_SURVEYNEW",
        "RECEIVE_START_DATE",
        "RECEIVE_WAY_EXPLAIN,RECEIVE_OBJECT,RECEIVE_PLACE,NOTICE_DATE",
    ),
    "changes": (
        "RPT_SHARE_HOLDER_INCREASE",
        "END_DATE",
        "HOLDER_NAME,DIRECTION,CHANGE_NUM,TRADE_AVERAGE_PRICE,NOTICE_DATE",
    ),
    "buyback": (
        "RPTA_WEB_GETHGLIST_NEW",
        "UPDATEDATE",
        "REPURSTARTDATE,REPURAMOUNTLIMIT,REPURNUM,REPURAMOUNT,FINISHDATE",
    ),
    "margin": ("RPTA_WEB_RZRQ_GGMX", "DATE", "RZYE,RZMRE,RZCHE,RZJME,RQYE,RZRQYE"),
    "block": ("RPT_DATA_BLOCKTRADE", "TRADE_DATE", "DEAL_PRICE,DEAL_VOLUME,DEAL_AMT,BUYER_NAME,SELLER_NAME"),
}

F10 = {
    "profile": ("RPT_F10_BASIC_ORGINFO", 1, ""),
    "finance": ("RPT_LICO_FN_CPD", 12, "REPORTDATE"),
    "business": ("RPT_F10_FN_MAINOP", 200, "REPORT_DATE"),
    "holders": ("RPT_F10_EH_HOLDERS", 40, "END_DATE"),
    **{key: (report, 30, date) for key, (report, date, _) in _EXTRA.items()},
    "notices": ("ann", 30, "notice_date"),
}


def _notices(code, size):
    params = dict(sr=-1, page_size=size, page_index=1, ann_type="A", stock_list=code)
    url = "https://np-anotice-stock.eastmoney.com/api/security/ann?" + urlencode(params)
    payload = json.loads(_get(url, timeout=10))
    if payload.get("success") != 1:
        raise ValueError("公告接口异常")
    rows = []
    for item in payload["data"]["list"]:
        article = item["art_code"]
        if not re.fullmatch(r"AN[0-9]+", article) or not any(c["stock_code"] == code for c in item["codes"]):
            raise ValueError("公告资料不匹配")
        rows.append(
            dict(
                SECURITY_CODE=code,
                notice_date=item["notice_date"],
                title=item["title"],
                url=f"https://data.eastmoney.com/notices/detail/{code}/{article}.html",
            )
        )
    return rows


def fundamentals(code, section):
    report, size, date_field = F10[section]
    if section == "notices":
        return _notices(code, size)
    key = {"margin": "SCODE", "buyback": "DIM_SCODE"}.get(section, "SECURITY_CODE")
    columns = f"{key},{date_field},{_EXTRA[section][2]}" if section in _EXTRA else "ALL"
    params = dict(reportName=report, columns=columns, pageSize=size, filter=f'({key}="{code}")')
    if date_field:
        params.update(sortColumns=date_field, sortTypes="-1")
    url = "https://datacenter-web.eastmoney.com/api/data/v1/get?" + urlencode(params)
    payload = json.loads(_get(url, timeout=12))
    if section in _EXTRA and payload.get("code") == 9201:
        return []
    rows = payload["result"]["data"]
    if not isinstance(rows, list) or any(r[key] != code for r in rows):
        raise ValueError("公司资料不匹配")
    if section in _EXTRA:
        return [dict(r, SECURITY_CODE=code) for r in rows]
    if not rows:
        raise ValueError("公司资料为空")
    if section in ("holders", "business"):
        latest = max(r[date_field] for r in rows)
        rows = [r for r in rows if r[date_field] == latest]
        if section == "holders":
            rows = sorted(rows, key=lambda r: int(r["HOLDER_RANK"]))[:10]
        else:
            rows.sort(key=lambda r: r.get("MBI_RATIO") or 0, reverse=True)
    return rows


def concepts():
    endpoint = (
        "https://datacenter-web.eastmoney.com/api/data/v1/get?"
        "reportName=RPT_F10_CORETHEME_BOARDTYPE&columns=SECURITY_CODE,BOARD_NAME,BOARD_TYPE,BOARD_LEVEL,BOARD_CODE"
        "&pageSize=5000&sortColumns=SECURITY_CODE,BOARD_CODE&sortTypes=1,1&pageNumber="
    )

    def page(i):
        for attempt in range(2):
            try:
                result = json.loads(_get(endpoint + str(i), timeout=15))["result"]
                if result and result["data"]:
                    return result
            except (OSError, ValueError, KeyError):
                if attempt:
                    raise
        raise ValueError("概念表不完整")

    first = page(1)
    if not 1 <= first["pages"] <= 50:
        raise ValueError("异常页数")
    groups = {}
    with ThreadPoolExecutor(3) as pool:
        for batch in [first, *pool.map(page, range(2, first["pages"] + 1))]:
            for item in batch["data"]:
                name, code = item["BOARD_NAME"], item["SECURITY_CODE"]
                if not name or not re.fullmatch(r"(?:60|68|30|00)\d{4}", code):
                    continue
                if (
                    item["BOARD_TYPE"] in ("行业", "地域")
                    or item["BOARD_LEVEL"]
                    or name.endswith(("板块", "Ⅱ", "Ⅲ"))
                ):
                    continue
                groups.setdefault(name, set()).add(code)
    if len(groups) < 100:
        raise ValueError("概念覆盖不足")
    return {
        "date": datetime.now(timezone(timedelta(hours=8))).date().isoformat(),
        "groups": {name: sorted(codes) for name, codes in sorted(groups.items())},
    }


def news(code, name):
    category = "cmsArticleWebOld"
    params = dict(
        uid="",
        keyword=name or code,
        type=[category],
        client="web",
        clientType="web",
        clientVersion="curr",
        param={
            category: dict(
                searchScope="default", sort="time", pageIndex=1, pageSize=30, preTag="", postTag=""
            )
        },
    )
    query = urlencode({"param": json.dumps(params, ensure_ascii=False, separators=(",", ":")), "cb": "cb"})
    raw = _get("https://search-api-web.eastmoney.com/search/jsonp?" + query, timeout=8).decode()
    articles = json.loads(raw.strip().rstrip(";").removeprefix("cb(").removesuffix(")"))["result"][category]
    items = {}
    for article in articles:
        title = html.unescape(re.sub("<[^>]*>", "", article.get("title") or "")).strip()
        url = article.get("url") or ""
        if not title or not re.fullmatch(r"https?://[\w.-]+\.eastmoney\.com/a/\d+\.html", url):
            continue
        text = title + (article.get("content") or "")
        if code not in text and not (name and name in text):
            continue
        items.setdefault(
            title,
            dict(
                title=title,
                url=url.replace("http://", "https://"),
                time=article["date"][:16],
                source=article.get("mediaName") or "东方财富",
            ),
        )
    return sorted(items.values(), key=lambda r: (bool(name and name in r["title"]), r["time"]), reverse=True)[
        :12
    ]
