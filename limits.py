"""Shanghai and Shenzhen limit pools, keyed by exchange session."""

import json
import re
from urllib.parse import urlencode

from quotes import _get


def fetch(day, kind):
    stamp = day.replace("-", "")
    params = dict(
        fltt=2,
        invt=2,
        Pageindex=0,
        pagesize=500,
        date=stamp,
        sort="fund:asc" if kind == "DT" else "fbt:asc",
        ut="7eea3edcaed734bea9cbfc24409ed989",
        dpt="wz.ztzt",
    )
    url = f"https://push2ex.eastmoney.com/getTopic{kind}Pool?" + urlencode(params)
    data = json.loads(_get(url))["data"]
    # qdate is the latest available session, not the requested historical date.
    if not data or str(data["qdate"]) < stamp or len(data["pool"]) != data["tc"]:
        raise ValueError("股池日期不符或数据不完整")
    return [
        dict(
            code=r["c"],
            name=r["n"],
            sector=r.get("hybk"),
            price=r["p"] / 1000,
            pct=r["zdp"],
            amount=r["amount"],
            turnover=r.get("hs"),
            fund=r.get("fund"),
            first=r.get("fbt"),
            last=r.get("lbt"),
            breaks=r.get("zbc", r.get("oc")),
            streak=r.get("lbc"),
            stats=r.get("zttj"),
        )
        for r in data["pool"]
        if re.fullmatch(r"(?:60|68|30|00)\d{4}", r["c"])
    ]
