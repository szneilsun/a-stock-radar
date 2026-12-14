"""Dated public morning news excerpts and prior-day broker notes."""

import json
import re
from datetime import date, timedelta
from html.parser import HTMLParser
from urllib.parse import urlencode

import quotes
import research


def issues(now):
    cutoff = min(now.strftime("%Y-%m-%d %H:%M"), now.strftime("%Y-%m-%d 09:29"))
    return {
        r["time"][:10]: r
        for r in research.news("", "东方财富财经早餐")
        if r["title"].startswith("东方财富财经早餐") and r["time"] <= cutoff and r["time"][11:] < "09:30"
    }


class Digest(HTMLParser):
    def __init__(self):
        super().__init__()
        self.depth = 0
        self.section = self.tag = self.pending = ""
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag == "div" and (self.depth or dict(attrs).get("id") == "ContentBody"):
            self.depth += 1
        if self.depth and tag in ("h3", "p"):
            self.tag, self.text = tag, ""

    def handle_data(self, text):
        if self.tag:
            self.text += text

    def handle_endtag(self, tag):
        if tag == "div" and self.depth:
            self.depth -= 1
        if not self.depth or tag != self.tag:
            return
        self.tag = ""
        text = self.text.strip()
        if tag == "h3":
            self.section, self.pending = text, ""
        elif self.section and text and not text.startswith("点击"):
            if text.endswith("：") and len(text) < 55:
                self.pending = text[:-1]
                return
            title = self.pending
            self.pending = ""
            if not title:
                title, sep, text = text.partition("：")
                if not sep or len(title) > 50:
                    return
            excerpt = text.split("。")[0].strip()
            if excerpt:
                self.rows.append(
                    dict(
                        section=self.section,
                        title=title,
                        text=excerpt[:100] + ("…" if len(excerpt) > 100 else "。"),
                    )
                )


def digest(url):
    parser = Digest()
    parser.feed(quotes._get(url, timeout=7).decode("utf-8"))
    if not parser.rows:
        raise ValueError("未取得晨报摘要")
    return parser.rows


def brokers(day):
    end = date.fromisoformat(day) - timedelta(days=1)
    params = dict(
        industryCode="*",
        pageSize=100,
        industry="*",
        rating="*",
        ratingChange="*",
        beginTime=end - timedelta(days=6),
        endTime=end,
        pageNo=1,
        fields="",
        qType=0,
        orgCode="",
        code="*",
        rcode="",
        p=1,
        pageNum=1,
    )
    result = json.loads(quotes._get("https://reportapi.eastmoney.com/report/list?" + urlencode(params)))
    rows = []
    for r in result["data"]:
        key, code, stamp = r["infoCode"], r["stockCode"], r["publishDate"][:10]
        if not re.fullmatch(r"AP\d+", key) or not re.fullmatch(r"(?:60|68|00|30)\d{4}", code):
            continue
        if params["beginTime"] <= date.fromisoformat(stamp) <= end:
            rows.append(
                dict(
                    section="券商研报",
                    title=r["stockName"],
                    text=r["title"],
                    code=code,
                    source=r["orgSName"],
                    date=stamp,
                    rating=r.get("emRatingName"),
                    url=f"https://data.eastmoney.com/report/info/{key}.html",
                )
            )
    return rows
