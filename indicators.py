"""Validated daily snapshots from authorized indicator feeds."""

import datetime
import ipaddress
import json
import math
import os
import re
import sqlite3
import threading
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

_GROUPS = {"dark": ("dark", "light"), "gs": ("gs", "activity")}
_LIMIT = 8 * 1024 * 1024


def _text(row, key):
    value = row.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} 必须是非空字符串")
    return value.strip()


def _normalize(row):
    if not isinstance(row, dict):
        raise ValueError("记录必须是对象")
    out = {k: _text(row, k) for k in ("code", "date", "time", "source")}
    if not re.fullmatch(r"[0-9]{6}", out["code"]):
        raise ValueError("code 必须是六位数字字符串")
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", out["date"]):
        raise ValueError("date 格式应为 YYYY-MM-DD")
    datetime.date.fromisoformat(out["date"])
    if not re.fullmatch(r"[0-9]{2}:[0-9]{2}:[0-9]{2}", out["time"]):
        raise ValueError("time 格式应为 HH:MM:SS")
    datetime.time.fromisoformat(out["time"])
    for key in ("name", "sector"):
        if row.get(key) is not None:
            out[key] = _text(row, key)
    for key in ("dark", "light", "activity"):
        value = row.get(key)
        if value is not None:
            if type(value) is not int and not (type(value) is float and math.isfinite(value)):
                raise ValueError(f"{key} 必须是有限数字或 null")
        out[key] = value
    out["gs"] = row.get("gs")
    if out["gs"] not in (None, "", "G", "S"):
        raise ValueError("gs 必须是 G、S、空字符串或 null")

    # Full-width feeds often use null placeholders for the other source.
    present = {g for g, keys in _GROUPS.items() if any(k in row for k in keys)}
    populated = {g for g, keys in _GROUPS.items() if any(out[k] is not None for k in keys)}
    group = row.get("group")
    if "group" not in row:
        groups = populated or present
        if not groups or (not populated and len(groups) > 1):
            raise ValueError("无法判断指标组，请指定 group")
        group = "both" if len(groups) == 2 else next(iter(groups))
    if group not in ("dark", "gs", "both"):
        raise ValueError("group 必须是 dark、gs 或 both")
    selected = set(_GROUPS) if group == "both" else {group}
    if not populated <= selected <= present:
        raise ValueError("group 与指标字段不匹配")
    out["group"] = group
    return out


def _validate(rows):
    if not isinstance(rows, list):
        raise ValueError("rows 必须是数组")
    result = []
    for i, row in enumerate(rows):
        try:
            result.append(_normalize(row))
        except ValueError as exc:
            raise ValueError(f"rows[{i}]: {exc}") from exc
    return result


class Store:
    def __init__(self, path):
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level="IMMEDIATE")
        self._db.row_factory = sqlite3.Row
        self._db.execute("""
            CREATE TABLE IF NOT EXISTS indicator_snapshots (
                code TEXT, date TEXT, kind TEXT, time TEXT, source TEXT,
                name TEXT, sector TEXT, payload TEXT,
                PRIMARY KEY (date, code, kind)
            )
        """)

    def close(self):
        with self._lock:
            self._db.close()

    def import_rows(self, rows):
        batch = _validate(rows)
        if not batch:
            return 0
        with self._lock, self._db:
            for row in batch:
                for kind, keys in _GROUPS.items():
                    if row["group"] not in (kind, "both"):
                        continue
                    payload = json.dumps({k: row[k] for k in keys}, allow_nan=False)
                    self._db.execute(
                        """
                        INSERT INTO indicator_snapshots
                            (code,date,kind,time,source,name,sector,payload)
                        VALUES (?,?,?,?,?,?,?,?)
                        ON CONFLICT(date,code,kind) DO UPDATE SET
                            time=excluded.time, source=excluded.source,
                            name=coalesce(excluded.name, name),
                            sector=coalesce(excluded.sector, sector),
                            payload=excluded.payload
                        WHERE excluded.time >= indicator_snapshots.time
                    """,
                        (
                            row["code"],
                            row["date"],
                            kind,
                            row["time"],
                            row["source"],
                            row.get("name"),
                            row.get("sector"),
                            payload,
                        ),
                    )
        return len(batch)

    def all_rows(self):
        merged = {}
        with self._lock:
            parts = self._db.execute("""
                SELECT * FROM indicator_snapshots ORDER BY date, code, time, kind
            """).fetchall()
        for part in parts:
            key = part["date"], part["code"]
            row = merged.setdefault(
                key,
                dict(
                    date=part["date"],
                    code=part["code"],
                    dark=None,
                    light=None,
                    gs=None,
                    activity=None,
                    dark_time=None,
                    gs_time=None,
                    dark_source=None,
                    gs_source=None,
                ),
            )
            row.update(json.loads(part["payload"]))
            for field in ("time", "source"):
                row[field] = row[part["kind"] + "_" + field] = part[field]
            for field in ("name", "sector"):
                if part[field] is not None:
                    row[field] = part[field]
        return list(merged.values())


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def pull(url):
    if not isinstance(url, str) or re.search(r"[\x00-\x20\\\x7f]", url):
        raise ValueError("URL 无效")
    parsed = urlsplit(url)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.fragment
        or parsed.port == 0
    ):
        raise ValueError("请使用不含用户信息或片段的 HTTP(S) URL")
    if parsed.scheme == "http":
        host = parsed.hostname
        if host == "localhost":
            host = "127.0.0.1"
        address = ipaddress.ip_address(host)
        if not address.is_loopback or "%" in host:
            raise ValueError("HTTP 仅允许本机回环地址")
        authority = f"[{host}]" if address.version == 6 else host
        if parsed.port:
            authority += f":{parsed.port}"
        url = parsed._replace(netloc=authority).geturl()
    headers = {"Accept": "application/json"}
    token = os.environ.get("RADAR_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    opener = build_opener(ProxyHandler({}), _NoRedirect())
    with opener.open(Request(url, headers=headers), timeout=15) as response:
        data = response.read(_LIMIT + 1)
    if len(data) > _LIMIT:
        raise ValueError("响应超过 8 MiB")
    body = json.loads(data.decode("utf-8-sig"))
    return _validate(body.get("rows") if isinstance(body, dict) else body)
