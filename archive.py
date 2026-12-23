"""Local exchange-session archive. Prices are unadjusted, volume is shares."""

import io
import json
import math
import sqlite3
import struct
import threading
import zipfile
from contextlib import closing
from datetime import date, datetime, timedelta, timezone

import quotes


def read_package(payload, day, beijing=False):
    # TDX .cod/.md1 layout documented by simonlin1212/a-stock-data §1.3.
    suffix = day.replace("-", "")[2:]
    rows = {}
    with zipfile.ZipFile(io.BytesIO(payload)) as z:
        markets = [("sh", ("60", "68")), ("sz", ("00", "30"))]
        if beijing:
            if "bj" + suffix + ".cod" not in z.namelist():
                return []
            markets = [("bj", ("920",))]
        for market, prefixes in markets:
            base = market + suffix
            if any(z.getinfo(base + ext).file_size > 64000000 for ext in (".cod", ".md1")):
                raise ValueError("盘后包过大")
            names, blocks = z.read(base + ".cod"), z.read(base + ".md1")
            if len(names) % 150 or len(blocks) != len(names) // 150 * 512:
                raise ValueError("盘后包不完整")
            seen = set()
            for code, index, name in struct.iter_unpack("<6s26xH6x32s78x", names):
                code = code.decode("ascii")
                if not code.startswith(prefixes):
                    continue
                if not code.isdigit() or index in seen or code in rows:
                    raise ValueError("盘后包记录异常")
                seen.add(index)
                prev, op, high, low, close, volume, amount = struct.unpack_from(
                    "<4x5d12xQ8xd", blocks, index * 512
                )
                if not all(math.isfinite(n) for n in (prev, op, high, low, close, amount)):
                    raise ValueError("行情非有限值")
                if close <= 0 or volume <= 0 or op <= 0:
                    continue
                if not 0 < low <= min(op, close) <= max(op, close) <= high:
                    raise ValueError("日线价格异常")
                label = name.split(b"\0")[0].decode("gbk").strip()
                rows[code] = (day, code, label, prev, op, high, low, close, volume, amount)
            if not beijing and sum(c.startswith(prefixes) for c in rows) < 1000:
                raise ValueError("沪深市场覆盖不足")
    return list(rows.values())


def calendar(start, end, opens=None):
    # One request per year keeps each response below the vendor's bar limit.
    values = {}
    for year in range(start.year, end.year + 1):
        a, b = max(start, date(year, 1, 1)), min(end, date(year, 12, 31))
        url = f"{quotes._DAY}sh000300,day,{a},{b},640,qfq"
        rows = json.loads(quotes._get(url, timeout=10))["data"]["sh000300"]["day"]
        for row in rows:
            if a <= date.fromisoformat(row[0]) <= b and quotes._number(row[2]) > 0:
                values[row[0]] = float(row[2])
                if opens is not None and quotes._number(row[1]) > 0:
                    opens[row[0]] = float(row[1])
    if not values:
        raise ValueError("区间内无可核实的交易日")
    return values


class Archive:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.job = dict(running=False)
        with closing(self.connect()) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS sessions(day TEXT PRIMARY KEY, benchmark REAL, n INTEGER);
                CREATE TABLE IF NOT EXISTS benchmark_open(day TEXT PRIMARY KEY, price REAL);
                CREATE TABLE IF NOT EXISTS coverage(start TEXT,end TEXT,PRIMARY KEY(start,end));
                CREATE TABLE IF NOT EXISTS prices(
                  day TEXT,code TEXT,name TEXT,prev REAL,open REAL,high REAL,low REAL,close REAL,
                  volume INTEGER,amount REAL,PRIMARY KEY(day,code)) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS bj_prices(
                  day TEXT,code TEXT,name TEXT,prev REAL,open REAL,high REAL,low REAL,close REAL,
                  volume INTEGER,amount REAL,PRIMARY KEY(day,code)) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, state TEXT);
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        return db

    def status(self):
        with closing(self.connect()) as db:
            days = [dict(r) for r in db.execute("SELECT * FROM sessions ORDER BY day")]
            latest = db.execute("SELECT state FROM accounts ORDER BY id DESC LIMIT 1").fetchone()
        return dict(days=days, job=self.job.copy(), account=json.loads(latest[0]) if latest else None)

    def start(self, params):
        start, end = (date.fromisoformat(params[k]) for k in ("start", "end"))
        now = datetime.now(timezone(timedelta(hours=8)))
        cutoff = now.date() - timedelta(days=int(now.hour < 15))
        if not date(2022, 1, 1) <= start <= end <= cutoff or (end - start).days > 366:
            raise ValueError("请选择 2022 年起已收盘的日期，每批最多一年")
        if not self.lock.acquire(False):
            raise ValueError("已有入库任务运行中")
        self.job = dict(running=True, done=0, total=0, failed=[], current="")
        threading.Thread(target=self.ingest, args=(start, end, params.get("include_bj") is True), daemon=True).start()
        return self.job.copy()

    def ingest(self, start, end, include_bj=False):
        try:
            opens = {}
            sessions = calendar(start, end, opens)
            with closing(self.connect()) as db:
                with db:
                    db.executemany("INSERT OR IGNORE INTO benchmark_open VALUES (?,?)", opens.items())
                    db.executemany(
                        "INSERT OR IGNORE INTO sessions(day,benchmark) VALUES (?,?)", sessions.items()
                    )
                    db.execute(
                        "INSERT OR IGNORE INTO coverage VALUES (?,?)", (start.isoformat(), end.isoformat())
                    )
                existing = {r[0] for r in db.execute("SELECT day FROM sessions WHERE n>0")}
                bj_days = {r[0] for r in db.execute("SELECT DISTINCT day FROM bj_prices")} if include_bj else set()
                todo = [
                    d
                    for d in sessions
                    if d not in existing or (include_bj and d not in bj_days)
                ]
                self.job["total"] = len(todo)
                for day in sorted(todo, reverse=True):
                    if self.job.get("stop"):
                        break
                    self.job["current"] = day
                    try:
                        url = (
                            "https://www.tdx.com.cn/products/data/data/g4day/" + day.replace("-", "") + ".zip"
                        )
                        for attempt in range(2):
                            try:
                                payload = quotes._get(url, timeout=35)
                                rows = [] if day in existing else read_package(payload, day)
                                break
                            except OSError:
                                if attempt or self.job.get("stop"):
                                    raise
                        try:
                            bj = read_package(payload, day, beijing=True)
                        except (KeyError, ValueError, struct.error, zipfile.BadZipFile):
                            bj = []  # Optional market; never discard the verified Shanghai/Shenzhen rows.
                        with db:
                            db.executemany("INSERT OR IGNORE INTO bj_prices VALUES (?,?,?,?,?,?,?,?,?,?)", bj)
                            if rows:
                                db.executemany("INSERT INTO prices VALUES (?,?,?,?,?,?,?,?,?,?)", rows)
                                db.execute("UPDATE sessions SET n=? WHERE day=?", (len(rows), day))
                    except Exception as exc:
                        self.job["failed"].append(day + " " + type(exc).__name__)
                    self.job["done"] += 1
        except Exception as exc:
            self.job["error"] = "交易日历或历史库不可用：" + type(exc).__name__
        finally:
            self.job.update(running=False, current="")
            self.lock.release()

    @staticmethod
    def sessions(db, start, end):
        rows = db.execute(
            "SELECT * FROM sessions WHERE day BETWEEN ? AND ? ORDER BY day", (start, end)
        ).fetchall()
        if not rows or any(not r["n"] for r in rows):
            raise ValueError("区间未入库或存在缺失交易日，请先补齐历史库")
        # Do not silently join disjoint imports across unknown sessions.
        cursor = date.fromisoformat(start)
        for a, b in db.execute("SELECT start,end FROM coverage ORDER BY start"):
            if date.fromisoformat(a) <= cursor:
                cursor = max(cursor, date.fromisoformat(b) + timedelta(days=1))
        if cursor <= date.fromisoformat(end):
            raise ValueError("所选区间未完整同步，请补齐交易日历和日线")
        return rows
