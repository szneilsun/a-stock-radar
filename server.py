"""Local-only A-share research dashboard, Python 3.9+."""

import concurrent.futures as futures
import gzip
import json
import os
import re
import subprocess
import sys
import threading
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import archive
from intelligence.service import Desk
from intelligence import disclosures
import briefing
import calibration
import engine
import formulas
import funds
import indicators
import installer
import intranews
import live
import market_clock
import updates
import watcher
import limits
import pulse
import quotes
import hongkong
import usmarket
import recap
import research
import simulation

ROOT = Path(__file__).resolve().parent
VERSION = (ROOT / "VERSION").read_text(encoding="ascii").strip()
PACKAGED = getattr(sys, "frozen", False)
DEFAULT_DATA = ROOT / ".local"
if PACKAGED and sys.platform == "win32":
    DEFAULT_DATA = Path(os.environ["LOCALAPPDATA"]) / "AStockRadar"
    # Windowed PyInstaller apps have no console; HTTPServer writes to stderr.
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")
    if sys.stdout is None:
        sys.stdout = sys.stderr
elif PACKAGED and sys.platform == "darwin":
    import certifi

    os.environ.setdefault("SSL_CERT_FILE", certifi.where())
    DEFAULT_DATA = Path.home() / "Library" / "Application Support" / "AStockRadar"
DATA = Path(os.getenv("RADAR_DATA", DEFAULT_DATA))
DATA.mkdir(exist_ok=True, parents=True)
store = indicators.Store(str(DATA / "radar.sqlite"))
lab = archive.Archive(DATA / "lab.sqlite")
TZ = timezone(timedelta(hours=8))
feeds = {"dark": os.getenv("RADAR_DARK_URL"), "gs": os.getenv("RADAR_GS_URL")}
state = {k: {"status": "等待更新" if v else "未接入"} for k, v in dict(feeds, quotes=True).items()}
locks = {k: threading.Lock() for k in state}
pool = futures.ThreadPoolExecutor(4)
brief_lock = threading.Lock()
limit_lock = threading.Lock()
recap_lock = threading.Lock()
headlines_lock = threading.Lock()
index_lock = threading.Lock()
views = live.Views()
generation = 0
latest_check = {}
upgrade_lock = threading.Lock()
upgrade_info = {}
restart_pending = threading.Event()


def load(path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return fallback


def save(path, value):
    tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    tmp.replace(path)


def now():
    return datetime.now(TZ)


monitor_path = DATA / "monitor.json"
monitor = watcher.Watcher(lab, load(monitor_path, {}), lambda data: save(monitor_path, data))
sample_path = DATA / "calibration.json"
sample_lock = threading.Lock()


def calibrate(body):
    with sample_lock:
        samples = load(sample_path, [])
        snap = cache()
        if "rows" in body:
            rows = calibration.validate(body["rows"], now())
            calibration.capture(rows, snap)
            samples = calibration.combine(samples, rows)
        elif "remove" in body:
            samples = [s for s in samples if list(calibration.key(s)) != body["remove"]]
        else:
            raise ValueError("缺少校准样本")
        result = calibration.report(samples, lab, snap)
        save(sample_path, samples)
        return result


def system_appearance():
    if sys.platform != "darwin":
        return None
    try:
        result = subprocess.run(
            ["/usr/bin/defaults", "read", "-g", "AppleInterfaceStyle"],
            capture_output=True,
            text=True,
            timeout=1,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    # macOS removes AppleInterfaceStyle when switching back to light.
    if result.returncode == 1 and "does not exist" in result.stderr:
        return "light"
    value = result.stdout.strip().lower()
    return value if result.returncode == 0 and value in ("light", "dark") else None


def trading():
    return market_clock.trading(now())


def refresh_calendar():
    path = DATA / "exchange-calendar.json"
    old = load(path, {})
    if old.get("html"):
        parser = market_clock.CalendarParser()
        parser.feed(old["html"])
        parser.install()
    if old.get("asof") == str(now().date()):
        return
    try:
        html = quotes._get(market_clock.CALENDAR_URL).decode("utf8")
        parser = market_clock.CalendarParser()
        parser.feed(html)
        parser.install()
        if parser.year in market_clock.HOLIDAYS:
            save(path, dict(asof=str(now().date()), html=html))
    except quotes._ERRORS:
        pass


def check_updates(force=False):
    global upgrade_info
    with upgrade_lock:
        if not force and time.monotonic() < upgrade_info.get("expires", 0):
            return upgrade_info
        try:
            info = updates.releases(VERSION)
        except ValueError as exc:
            info = dict(current=VERSION, error=str(exc), url=updates.RELEASES)
        ttl = 300 if "error" in info else 21600
        upgrade_info = dict(info, checked=now().strftime("%m-%d %H:%M"), expires=time.monotonic()+ttl,
                            canInstall=installer.target() is not None)
        return upgrade_info


def sync_seconds():
    return 5 if trading() else 30


def live_ttl():
    # Leave room for network latency between a poll starting and writing its cache.
    return sync_seconds() - 1


def cache():
    snapshot = load(DATA / "market.json", None) or load(
        ROOT / "initial.json", {"indices": [], "stocks": [], "asof": ""}
    )
    snapshot["stocks"] = [r for r in snapshot["stocks"] if r["amount"] > 0]
    return snapshot


quote_poll = market_clock.QuotePoll()


def probe_quotes(tick):
    previous = cache()["indices"]
    if quotes.indices_changed(previous) and quote_poll.last_full < tick:
        sync("quotes")


def sync(key):
    global latest_check, generation
    if not locks[key].acquire(False):
        return
    started = time.monotonic()
    try:
        state[key] = {"status": "更新中"}
        if key == "quotes":
            previous = cache()
            result = quotes.snapshot(previous)
            latest_check = market_clock.check(result, previous, now())
            if latest_check["reason"]:
                raise ValueError(latest_check["reason"])
            result["quality"] = latest_check
            if result == previous and (DATA / "market.json").exists():
                state[key] = {"status": "同步成功", "at": now().strftime("%m-%d %H:%M:%S")}
                if trading():
                    publish_market()
                return
            save(DATA / "market.json", result)
            if "09:30" <= result["asof"][11:16] < "13:00":
                morning = intranews.market(result)
                if morning:
                    save(DATA / "morning.json", morning)
            pool.submit(session_report, snapshot=result)
            if result["asof"][11:16] >= "15:00":
                pool.submit(close_review, "", False, result)
            if sum("openedDown" in s for s in result["stocks"]) > 3000:
                save(
                    DATA / ("touches-" + result["asof"][:10] + ".json"),
                    dict(
                        asof=result["asof"],
                        opened=[s for s in result["stocks"] if s.get("openedDown")],
                        st=[s for s in result["stocks"] if s.get("stPool")],
                    ),
                )
        else:
            rows = indicators.pull(feeds[key])
            if not rows or not store.import_rows(rows):
                raise ValueError("empty feed")
            generation = time.time_ns()
        state[key] = {"status": "同步成功", "at": now().strftime("%m-%d %H:%M:%S")}
    except Exception as error:
        state[key] = {"status": "更新失败", "error": type(error).__name__}
    finally:
        if key == "quotes":
            quote_poll.record(started, state[key]["status"] == "同步成功")
        locks[key].release()
    if state[key]["status"] == "同步成功":
        publish_market()


def refresh(include_quotes=True):
    jobs = [pool.submit(sync, key) for key, url in feeds.items() if url]
    if include_quotes:
        jobs.append(pool.submit(sync, "quotes"))
    return jobs


def schedule():
    last_sync = float("-inf")
    next_archive_check = next_review = 0
    full_job = None
    calendar_day = None
    while not restart_pending.is_set():
        tick = time.monotonic()
        if calendar_day != now().date():
            calendar_day = now().date()
            pool.submit(refresh_calendar)
        if tick - last_sync >= sync_seconds():
            refresh(include_quotes=False)
            last_sync = tick
        dt = now()
        if (full_job is None or full_job.done()) and not locks["quotes"].locked():
            action = quote_poll.due(dt, tick)
            if action == "full":
                full_job = pool.submit(sync, "quotes")
            elif action == "probe":
                quote_poll.last_probe = tick
                pool.submit(probe_quotes, tick)
        # Today's recap can gain news even when the closing prices are unchanged.
        if tick >= next_review and market_clock.phase(dt) == "收盘":
            next_review = tick + 600
            snap = cache()
            if snap["asof"] >= dt.strftime("%Y-%m-%d 15:00"):
                pool.submit(close_review, snapshot=snap, summarize=False)
        base = DATA / "concepts.json" if (DATA / "concepts.json").exists() else ROOT / "concepts.json"
        if not base.exists() or time.time() - base.stat().st_mtime > 86400:
            pool.submit(update_concepts)
        if time.monotonic() >= next_archive_check and not lab.job.get("running"):
            next_archive_check = time.monotonic() + 3600
            pool.submit(extend_formula_archive)
        time.sleep(max(0, tick + 5 - time.monotonic()))


def extend_formula_archive():
    # Only top up an established archive, never start a bulk download on first launch.
    snap = cache()
    if not snap["indices"]:
        return
    dates = sorted(d for d in snap["indices"][0].get("sessions", []) if d < snap["asof"][:10])
    with closing(lab.connect()) as db:
        ready = {r[0] for r in db.execute("SELECT day FROM sessions WHERE n>0")}
    if len(ready) < 37:
        return
    missing = [d for d in dates[-37:] if d not in ready]
    if 1 <= len(missing) <= 3:
        lab.start(dict(start=missing[0], end=missing[-1]))


def update_concepts():
    marker = DATA / "concepts.attempt"
    if marker.exists() and time.time() - marker.stat().st_mtime < 3600:
        return
    marker.touch()
    try:
        save(DATA / "concepts.json", research.concepts())
    except Exception as err:
        print("概念更新失败，保留原有分类", type(err).__name__, flush=True)


DETAIL_CODE = re.compile(r"(?:60|68|00|30)[0-9]{4}|920[0-9]{3}")


def f10(code, section, refresh=False):
    if not DETAIL_CODE.fullmatch(code) or section not in research.F10:
        raise ValueError("股票代码或栏目无效")
    path = DATA / f"f10-{code}-{section}.json"
    old = load(path, None)
    if old and not refresh and time.time() - path.stat().st_mtime < 21600:
        return old
    try:
        result = dict(items=research.fundamentals(code, section), at=now().strftime("%Y-%m-%d %H:%M"))
        save(path, result)
        return result
    except Exception:
        if old:
            return dict(old, stale=True)
        raise ValueError("暂无可用资料，请稍后重试")


def index_list():
    with index_lock:
        path = DATA / "indices.json"
        old = load(path, None)
        if old and time.time() - path.stat().st_mtime < live_ttl():
            return old
        try:
            result = dict(items=quotes.index_directory(), at=now().strftime("%Y-%m-%d %H:%M"))
            save(path, result)
            return result
        except quotes._ERRORS:
            if old:
                return dict(old, stale=True)
            raise ValueError("指数目录暂不可用，请稍后重试")


def articles(code):
    index = quotes.INDEX_CODE.fullmatch(code)
    if not index and not DETAIL_CODE.fullmatch(code):
        raise ValueError("股票代码无效")
    path = DATA / f"news-{code}.json"
    old = load(path, None)
    if old and time.time() - path.stat().st_mtime < 600:
        return old
    if index:
        source = index_list()["items"]
    else:
        snapshot = cache()
        source = snapshot["stocks"] + snapshot.get("listingExtra", [])
    name = next((s["name"] for s in source if s["code"] == code), "")
    try:
        result = dict(items=research.news(code, name), at=now().strftime("%Y-%m-%d %H:%M"))
        save(path, result)
        return result
    except Exception:
        if old:
            return dict(old, stale=True)
        raise ValueError("新闻源暂不可用，请稍后重试")


def history(code):
    if not quotes.INDEX_CODE.fullmatch(code) and not DETAIL_CODE.fullmatch(code):
        raise ValueError("股票代码无效")
    path = DATA / (code + ".json")
    old = load(path, [])
    if old and time.time() - path.stat().st_mtime < live_ttl():
        return old
    try:
        bars = quotes.history(code)
        if bars:
            save(path, bars)
            return bars
    except Exception:
        pass
    return old


def formula_bars(code):
    if not DETAIL_CODE.fullmatch(code) or code.startswith("920"):
        raise ValueError("本地公式仅支持沪深 A 股")
    path = DATA / f"raw-{code}.json"
    bars = load(path, [])
    snap = cache()
    day = snap["asof"][:10]
    if not bars or time.time() - path.stat().st_mtime > 900:
        try:
            fresh = quotes._daily(quotes._symbol(code), 250, adjust="")
            if fresh:
                bars = fresh
                save(path, bars)
        except quotes._ERRORS:
            pass
    # Prefer the same full-precision turnover used in market-wide rankings.
    with closing(lab.connect()) as db:
        archived = db.execute(
            "SELECT day AS date,prev,open,high,low,close,volume,amount FROM prices "
            "WHERE code=? AND day<? ORDER BY day DESC LIMIT 250",
            (code, day),
        )
        by_date = {b["date"]: b for b in bars if not day or b["date"] <= day}
        for r in archived:
            b = dict(r)
            if not code.startswith("68"):
                b["volume"] /= 100
            by_date[b["date"]] = b
        bars = [by_date[d] for d in sorted(by_date)[-250:]]
    current = next((s for s in snap["stocks"] if s["code"] == code and s.get("asof")), None)
    if current and formulas.valid(formulas.live_bar(current)) and (not bars or day >= bars[-1]["date"]):
        bars = [b for b in bars if b["date"] < day] + [formulas.live_bar(current)]
    return bars[-250:]


def formula_records(code):
    imported = [r for r in store.all_rows() if r["code"] == code]
    rows = formulas.series(code, formula_bars(code)) if not code.startswith("920") else []
    merged = sorted(formulas.merge(rows, imported), key=lambda r: r["date"])
    for i, row in enumerate(merged):
        for n in (3, 5):
            window = [r.get("dark") for r in merged[max(0, i + 1 - n) : i + 1]]
            if len(window) == n and None not in window:
                row[f"dark{n}"] = sum(window)
    return merged


def session_dates():
    return sorted({p.stem[15:] for p in DATA.glob("session-report-????-??-??.json")}, reverse=True)


def session_report(day="", snapshot=None):
    today = now().strftime("%Y-%m-%d")
    if day and day != today:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            raise ValueError("日期格式不正确")
        report = load(DATA / f"session-report-{day}.json", None)
        if not report:
            raise ValueError("该日没有盘中报告存档")
        return dict(report, dates=session_dates(), historical=True)
    snap = snapshot or cache()
    stamp = now().strftime("%Y-%m-%d %H:%M:%S")
    day = stamp[:10]
    result = dict(day=day, now=stamp, indices=[], morning=None, current=None, outlook=None)
    if snap["asof"][:10] != day or snap["asof"][11:16] < "09:30" or snap["asof"] > stamp:
        return dict(result, dates=session_dates(), historical=False)
    current = intranews.market(snap)
    morning = current if snap["asof"][11:16] < "13:00" else load(DATA / "morning.json", None)
    if morning and morning["asof"][:10] != day:
        morning = None
    indices = intranews.morning_indices(snap)
    sh = next((i for i in snap["indices"] if i["code"] == "sh000001"), None)
    if sh and sh.get("asof", "")[:10] == day and sh["asof"][11:16] >= "13:00":
        result["latestSh"] = dict(price=sh["price"], clock=sh["asof"][11:16])
    result.update(indices=indices, morning=morning, current=current, outlook=intranews.outlook(indices, morning))
    save(DATA / f"session-report-{day}.json", result)
    return dict(result, dates=session_dates(), historical=False)


def session_news(force, day=""):
    if day and day != now().strftime("%Y-%m-%d"):
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            raise ValueError("日期格式不正确")
        saved = load(DATA / f"session-headlines-{day}.json", None)
        if saved:
            return saved
        legacy = load(DATA / "session-news.json", {})
        if legacy.get("updated", "")[:10] == day:
            return legacy
        return dict(items=[], updated="", message="该日未留存新闻存档")
    with headlines_lock:
        stamp = now().strftime("%Y-%m-%d %H:%M")
        path = DATA / "session-news.json"
        old = load(path, {})
        old_day = old.get("updated", "")[:10]
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", old_day):
            save(DATA / f"session-headlines-{old_day}.json", old)
        if not force and old.get("updated", "")[:10] == stamp[:10] and time.time() - path.stat().st_mtime < live_ttl():
            return old
        result = intranews.headlines(stamp, old.get("items", []))
        save(path, result)
        save(DATA / f"session-headlines-{stamp[:10]}.json", result)
        return result


def close_review(day="", force=False, snapshot=None, summarize=True):
    with recap_lock:
        snap = snapshot or cache()
        current = snap["asof"][:10] if snap["asof"][11:16] >= "15:00" else ""
        dates = {p.stem[6:] for p in DATA.glob("close-????-??-??.json")}
        if current:
            dates.add(current)
        if not dates:
            return dict(dates=[], day="")
        day = day or max(dates)
        if day not in dates:
            raise ValueError("该交易日没有收盘存档")
        path = DATA / f"close-{day}.json"
        report = load(path, {})
        if day == current and (summarize or not report) and report.get("asof", "") <= snap["asof"]:
            report.update(recap.summarize(snap))
            save(path, report)
        stamp = now().strftime("%Y-%m-%d %H:%M")
        if (
            force
            or not report.get("updated")
            or (
                day == stamp[:10]
                and stamp
                >= (datetime.fromisoformat(report["updated"]) + timedelta(minutes=10)).strftime(
                    "%Y-%m-%d %H:%M"
                )
            )
        ):
            recap.enrich(report, load(DATA / f"limits-{day}.json", {}), stamp)
            save(path, report)
        return dict(report, dates=sorted(dates, reverse=True))


def outlook(day="", force=False):
    with brief_lock:
        index = DATA / "issues.json"
        dates = load(index, {})
        stale = False
        if force or not dates or time.time() - index.stat().st_mtime > 600:
            try:
                found = briefing.issues(now())
                if not found:
                    raise ValueError("暂无晨报")
                dates.update(found)
                save(index, dates)
            except Exception:
                stale = True
        if not dates:
            raise ValueError("晨报目录暂不可用")
        day = day or max(dates)
        if day not in dates:
            raise ValueError("该日暂无晨报")
        path = DATA / f"brief-{day}.json"
        issue = load(path, {})
        failures = []
        with futures.ThreadPoolExecutor(2) as workers:
            tasks = {
                k: workers.submit(fn, arg)
                for k, fn, arg in (
                    ("news", briefing.digest, dates[day]["url"]),
                    ("reports", briefing.brokers, day),
                )
                if force or k not in issue
            }
            for key, task in tasks.items():
                try:
                    issue[key] = task.result()
                except Exception:
                    failures.append("晨报" if key == "news" else "券商研报")
        if tasks and issue:
            save(path, issue)
        return dict(
            **dates[day], **issue, dates=sorted(dates, reverse=True), day=day, stale=stale, failures=failures
        )


def short_market(force=False):
    with limit_lock:
        snap = cache()
        day = snap["asof"][:10]
        if not day or not snap["indices"]:
            return []
        sessions = snap["indices"][0].get("sessions") or [r["date"] for r in history("sh000001")]
        days = [day] + sorted((d for d in sessions if d < day), reverse=True)[:2]
        result = []
        with futures.ThreadPoolExecutor(5) as workers:
            tasks = {}
            for i, d in enumerate(days):
                path = DATA / f"limits-{d}.json"
                row = load(path, {"day": d})
                result.append(row)
                fresh = row.get("at", "") >= d + " 15:05" or (
                    path.exists() and time.time() - path.stat().st_mtime < live_ttl()
                )
                for k in ["ZT"] if i == 2 else ["ZT", "ZB", "DT"]:
                    if k not in row or not fresh or (force and i == 0):
                        tasks[i, k] = workers.submit(limits.fetch, d, k)
            for (i, k), task in tasks.items():
                try:
                    result[i][k] = task.result()
                except Exception:
                    result[i].setdefault("failed", []).append(k)
            for i, row in enumerate(result):
                if i and row.get("ZT") and row["ZT"] == result[i - 1].get("ZT"):
                    row.pop("ZT")
                    row.setdefault("failed", []).append("ZT")
                if not row.get("failed") and any(j == i for j, k in tasks):
                    row["at"] = now().strftime("%Y-%m-%d %H:%M:%S")
                    save(DATA / f"limits-{row['day']}.json", row)
                touches = load(DATA / f"touches-{row['day']}.json", {})
                if touches and (not i or touches["asof"][11:] >= "15:00"):
                    row.update(touches)
        return result


def build_dashboard(selected=None):
    snap = cache()
    rows = store.all_rows()
    imported = len(rows)
    available = sorted({r["date"] for r in rows}, reverse=True)
    day = selected or snap["asof"][:10] or (available[0] if available else "")
    if selected and selected not in available:
        raise ValueError("未找到所选日期的指标")
    dates = [day]
    if rows:
        bars = history("sh000001")
        if bars:
            dates = sorted({r["date"] for r in bars if r["date"] <= day} | {day})
    formula_days, coverage = [], 0
    if day and not selected:
        local, formula_days, coverage = formulas.market(snap, lab)
        rows = formulas.merge(local, rows)
        dates = sorted(set(dates + formula_days))
    universe = snap["stocks"]
    if day != snap["asof"][:10]:
        # Historical rows can use current names, never current prices or volumes.
        snap.pop("listingExtra", None)
        present = {r["code"] for r in rows if r["date"] == day}
        universe = [dict(code=r["code"], name=r.get("name")) for r in universe if r["code"] in present]
    stocks = engine.screen(rows, universe, dates) if day else []
    for stock in stocks:
        stock["divergence"] = watcher.divergence(stock)
    return dict(
        snap,
        version=VERSION,
        stocks=stocks,
        feeds=state,
        rules=engine.RULES,
        strategies=engine.STRATEGIES,
        trading=trading(),
        imported=imported,
        formula=dict(
            days=len(formula_days),
            count=coverage,
            gs=sum(s["gs"] is not None for s in stocks),
            syncing=lab.job.get("running", False),
        ),
        day=day,
        dates=available,
        provider="腾讯行情、巨潮资讯、东方财富",
        scope="沪深 A 股成交样本",
        last={
            key: max(
                (
                    r["date"] + " " + r["dark_time" if key == "dark" else "gs_time"]
                    for r in rows
                    if r.get(key) is not None
                    and r.get("dark_source" if key == "dark" else "gs_source") != formulas.SOURCE
                ),
                default="",
            )
            for key in ("dark", "gs", "activity")
        },
    )


def current_view():
    path = DATA / "market.json"
    key = (path.stat().st_mtime_ns if path.exists() else 0, generation,
           lab.job.get("done"), lab.job.get("running"))
    return views.get(key, build_dashboard)


def research_us_market():
    # Avoid repeatedly loading the full US market while New York is closed.
    cache = DATA / 'usmarket.json'
    if cache.exists() and 0 <= time.time() - cache.stat().st_mtime < 3600 and 7 <= now().hour < 20:
        return
    usmarket.query(DATA)


research_desk = Desk(DATA, lab, now, current_view, (
    lambda: session_news(False), lambda: hongkong.query(DATA), research_us_market,
    lambda: disclosures.forward(DATA, now(), save), lambda: disclosures.institution(DATA, now(), save),
    lambda: disclosures.notices(DATA, now(), save), lambda: disclosures.financials(DATA, now(), save),
))


def publish_market():
    try:
        full, _ = current_view()
        monitor.scan(full, now())
    except Exception as exc:
        monitor.error = "本轮盯盘失败：" + type(exc).__name__


def dashboard(selected=None, since=None):
    if selected:
        return dict(build_dashboard(selected), **monitor.alert_summary())
    full, delta = current_view()
    if since == full["revision"]:
        response = dict(revision=since, base=since, changed={})
    elif delta and since == delta["base"]:
        response = delta
    else:
        response = full
    dt = now()
    return dict(response, feeds=state, trading=market_clock.trading(dt), calendar=market_clock.calendar(dt),
                delay=market_clock.delay(full["asof"], dt), lastCheck=latest_check,
                **monitor.alert_summary())


def backtest(body):
    rows = store.all_rows()
    codes = sorted({r["code"] for r in rows})
    local = body.get("local") is True
    if local and (not body.get("code") or body["strategy"] in ("sector", "hidden_in", "hidden_out")):
        raise ValueError("本地公式需要指定沪深股票，暂不支持明盘及板块共振")
    if body.get("code"):
        codes = [body["code"]]
        rows = [r for r in rows if r["code"] in codes]
    if not local and not rows:
        raise ValueError("尚无历史指标，请先导入收盘数据")
    if len(codes) > 80:
        raise ValueError("单次在线回测限 80 只股票，请指定股票代码")
    with futures.ThreadPoolExecutor(5) as executor:
        bars = dict(zip(codes, executor.map(formula_bars if local else history, codes)))
    if not all(bars.values()):
        raise ValueError("部分股票日线不可用，未计算回测")
    if local:
        rows = formulas.series(codes[0], bars[codes[0]], extra=False)
        if len(rows) < 2:
            raise ValueError("缺少可用的历史日线")
        if body["strategy"] in ("gs", "triple") and not any(r["gs"] is not None for r in rows):
            raise ValueError("日线不足，无法计算 GS")
    days = int(body["days"])
    if (
        days not in [1, 3, 5, 10, 20]
        or body["strategy"] not in engine.STRATEGIES
        or body["start"] > body["end"]
    ):
        raise ValueError("请检查策略、日期或持有天数")
    calendar = [bar["date"] for bar in history("sh000001")]
    if not calendar:
        raise ValueError("无法核对交易日历，请稍后重试")
    return engine.backtest(rows, bars, body["strategy"], days, body["start"], body["end"], calendar=calendar)


class Handler(BaseHTTPRequestHandler):
    def events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        revision = self.headers.get("Last-Event-ID", "")
        while True:
            latest = views.wait(revision)
            if latest and latest != revision:
                revision = latest
                data = f"id: {revision}\ndata: {revision}\n\n"
            else:
                data = ": heartbeat\n\n"
            self.wfile.write(data.encode())
            self.wfile.flush()

    def reply(self, data, status=200, mime="application/json"):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        self.send_response(status)
        if mime == "application/json" and len(data) >= 32768 and "gzip" in self.headers.get("Accept-Encoding", "").split(", "):
            data = gzip.compress(data, compresslevel=1)
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", mime if mime.startswith("image/") else mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store" if "json" in mime else "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(data)

    def dispatch(self):
        global generation
        host = self.headers.get("Host", "")
        allowed_hosts = {
            "localhost:" + str(self.server.server_port),
            "127.0.0.1:" + str(self.server.server_port),
        }
        allowed_hosts.update(
            item.strip()
            for item in os.getenv("RADAR_ALLOWED_HOSTS", "").split(",")
            if item.strip()
        )
        if (
            host not in allowed_hosts
            or self.headers.get("Origin", "http://" + host) != "http://" + host
        ):
            return self.reply({"error": "仅限本机访问"}, 403)
        route = urlsplit(self.path)
        p = route.path
        if self.command == "POST":
            if self.headers.get_content_type() != "application/json":
                raise ValueError("需要 JSON 格式")
            size = int(self.headers["Content-Length"])
            if not 0 < size <= 32 * 1024 * 1024:
                raise ValueError("请求大小须在 32 MB 内")
            if p == "/api/intelligence" and size > 8192:
                raise ValueError("研究请求过长")
            body = json.loads(self.rfile.read(size))
            if p == "/api/intelligence":
                return self.reply(research_desk.analyst.ask(body, self.headers.get("X-Radar-Access", "")))
            if p == "/api/import":
                count = store.import_rows(body["rows"])
                generation = time.time_ns()
                pool.submit(publish_market)
                return self.reply({"count": count})
            if p == "/api/update":
                with upgrade_lock:
                    if restart_pending.is_set():
                        raise ValueError("正在重启，请稍候")
                    if body.get("action") == "install":
                        if self.headers.get("Origin") != "http://" + host:
                            return self.reply({"error": "请在本机页面更新"}, 403)
                        if lab.job.get("running"):
                            raise ValueError("历史行情正在同步，请完成后再更新")
                        try:
                            result = installer.install(VERSION, body["tag"], self.server.server_port)
                        except OSError:
                            raise ValueError("无法准备更新，请检查安装目录权限和磁盘空间，或手动下载") from None
                        try:
                            return self.reply(result)
                        finally:
                            restart_pending.set()
                    return self.reply(updates.download(body["tag"], Path.home() / "Downloads"))
            if p == "/api/monitor":
                return self.reply(monitor.settings(body))
            if p == "/api/calibration":
                return self.reply(calibrate(body))
            if p == "/api/refresh":
                futures.wait(refresh(), timeout=15)
                return self.reply(dashboard(body.get("date")))
            if p == "/api/backtest":
                return self.reply(backtest(body))
            if p == "/api/lab":
                action = body["action"]
                if action == "sync":
                    return self.reply(lab.start(body))
                if action == "formulaSync":
                    end = now().date() - timedelta(days=1)
                    return self.reply(
                        lab.start({"start": (end - timedelta(days=69)).isoformat(), "end": end.isoformat()})
                    )
                if action == "stop":
                    lab.job["stop"] = True
                    return self.reply(lab.job.copy())
                if action == "run":
                    return self.reply(simulation.run(lab, body, store.all_rows()))
                if action in ("create", "step"):
                    return self.reply(simulation.paper(lab, body))
                raise ValueError("未知研究操作")
        elif p == "/api/intelligence":
            return self.reply(research_desk.query(parse_qs(route.query)))
        elif p == "/api/version":
            return self.reply({"name": "radar", "version": VERSION})
        elif p == "/api/update":
            return self.reply(check_updates("refresh" in parse_qs(route.query)))
        elif p == "/api/events":
            return self.events()
        elif p == "/api/monitor":
            full, _ = current_view()
            return self.reply(monitor.status(full["stocks"]))
        elif p == "/api/calibration":
            return self.reply(calibration.report(load(sample_path, []), lab, cache()))
        elif p == "/api/appearance":
            return self.reply({"theme": system_appearance()})
        elif p == "/api/lab":
            return self.reply(lab.status())
        elif p in ("/api/funds", "/api/pulse"):
            params = {k: v[0] for k, v in parse_qs(route.query).items()}
            return self.reply((funds if p == "/api/funds" else pulse).query(params, DATA, live_ttl()))
        elif p == "/api/usmarket/detail":
            params = parse_qs(route.query)
            return self.reply(usmarket.detail(DATA, params.get("code", [""])[0], "refresh" in params))
        elif p == "/api/usmarket":
            return self.reply(usmarket.query(DATA, "refresh" in parse_qs(route.query)))
        elif p == "/api/hongkong/detail":
            params = parse_qs(route.query)
            return self.reply(hongkong.detail(DATA, params.get("code", [""])[0], "refresh" in params))
        elif p == "/api/hongkong":
            return self.reply(hongkong.query(DATA, "refresh" in parse_qs(route.query)))
        elif p == "/api/market":
            query = parse_qs(route.query)
            return self.reply(dashboard(query.get("date", [None])[0], query.get("since", [None])[0]))
        elif p == "/api/session":
            return self.reply(session_report(parse_qs(route.query).get("date", [""])[0]))
        elif p == "/api/session-news":
            query = parse_qs(route.query)
            return self.reply(session_news("refresh" in query, query.get("date", [""])[0]))
        elif p == "/api/recap":
            query = parse_qs(route.query)
            return self.reply(close_review(query.get("date", [""])[0], "refresh" in query))
        elif p == "/api/outlook":
            query = parse_qs(route.query)
            return self.reply(outlook(query.get("date", [""])[0], "refresh" in query))
        elif p == "/api/short":
            return self.reply(short_market("refresh" in parse_qs(route.query)))
        elif p == "/api/concepts":
            return self.reply(
                load(DATA / "concepts.json", None) or load(ROOT / "concepts.json", {"groups": {}})
            )
        elif p == "/api/indices":
            code = parse_qs(route.query).get("code", [""])[0]
            if not code:
                return self.reply(index_list())
            if not quotes.INDEX_CODE.fullmatch(code):
                raise ValueError("指数代码无效")
            try:
                return self.reply(quotes._quotes([code])[code][1])
            except quotes._ERRORS:
                item = next((i for i in index_list()["items"] if i["code"] == code), None)
                return self.reply(item or {"error": "暂无指数行情"}, 200 if item else 404)
        elif p == "/api/beijing":
            code = parse_qs(route.query).get("code", [""])[0]
            if not re.fullmatch(r"920[0-9]{3}", code):
                raise ValueError("北交所代码无效")
            symbol = "bj" + code
            try:
                stamp, item = quotes._quotes([symbol])[symbol]
                return self.reply(dict(item, asof=stamp))
            except (OSError, KeyError, ValueError):
                return self.reply({"error": "北交所报价暂不可用"}, 502)
        elif p == "/api/f10":
            query = parse_qs(route.query)
            return self.reply(
                f10(query.get("code", [""])[0], query.get("section", [""])[0], "refresh" in query)
            )
        elif p == "/api/news":
            return self.reply(articles(parse_qs(route.query)["code"][0]))
        elif p == "/api/formulas":
            code = parse_qs(route.query).get("code", [""])[0]
            if not DETAIL_CODE.fullmatch(code):
                raise ValueError("股票代码无效")
            return self.reply({"rows": formula_records(code)})
        elif p == "/api/indicators":
            code = parse_qs(route.query).get("code", [""])[0]
            return self.reply({"rows": [r for r in store.all_rows() if not code or r["code"] == code]})
        elif p == "/api/series":
            query = parse_qs(route.query)
            try:
                bars = quotes.price_series(query["code"][0], query["unit"][0], query["adjust"][0])
            except quotes._ERRORS:
                return self.reply({"error": "该周期行情暂不可用"}, 502)
            return self.reply({"bars": bars})
        elif p == "/api/history":
            return self.reply({"bars": history(parse_qs(route.query)["code"][0])})
        elif p == "/api/intraday":
            code = parse_qs(route.query)["code"][0]
            if not quotes.INDEX_CODE.fullmatch(code) and not DETAIL_CODE.fullmatch(code):
                raise ValueError("股票代码无效")
            try:
                chart = (
                    quotes.latest_intraday(code, now())
                    if DETAIL_CODE.fullmatch(code)
                    else quotes.intraday(code)
                )
            except quotes._ERRORS:
                return self.reply({"error": "暂时无法获取分时行情"}, 502)
            return self.reply(chart)
        elif p == "/guide":
            return self.reply((ROOT / "数据接入.md").read_bytes(), mime="text/plain")
        elif p == "/signal.png":
            return self.reply((ROOT / "web" / "signal.png").read_bytes(), mime="image/png")
        elif re.fullmatch(r"/[\w.-]+\.(js|html|css)", p) or p == "/":
            file = ROOT / "web" / (p[1:] or "index.html")
            if file.is_file():
                return self.reply(
                    file.read_bytes(),
                    mime={".js": "text/javascript", ".css": "text/css", ".html": "text/html"}[file.suffix],
                )
        self.reply({"error": "未找到该资源"}, 404)

    def do_GET(self):
        try:
            self.dispatch()
        except (ValueError, KeyError, TypeError, IndexError) as exc:
            self.reply({"error": str(exc)[:220]}, 400)
        except (ConnectionResetError, BrokenPipeError):
            pass
        except Exception:
            import traceback

            traceback.print_exc()
            self.reply({"error": "本地服务处理失败，请检查运行日志"}, 500)

    do_POST = do_GET


class RadarServer(ThreadingHTTPServer):
    # A page reload can overlap chart, quote and four independent F10 requests.
    request_queue_size = 64
    allow_reuse_address = sys.platform != "win32"


def windows_tray(server, url):
    import webbrowser

    import pystray
    from PIL import Image

    def open_page(icon, item):
        webbrowser.open(url)

    def quit_app(icon, item):
        icon.stop()

    def ready(icon):
        icon.visible = True
        monitor.tray = icon
        if "--no-browser" not in sys.argv and "--updated" not in sys.argv:
            webbrowser.open(url)
        def watch_restart():
            restart_pending.wait()
            icon.stop()

        threading.Thread(target=watch_restart, daemon=True).start()

    menu = pystray.Menu(
        pystray.MenuItem("打开资金雷达", open_page, default=True),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("停止服务并退出", quit_app),
    )
    with Image.open(ROOT / "Radar.ico") as image:
        tray = pystray.Icon("AStockRadar", image.copy(), f"资金雷达 v{VERSION}", menu)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            tray.run(setup=ready)
        finally:
            server.shutdown()


def windows_existing(port):
    import ctypes
    import webbrowser
    from urllib.request import urlopen

    url = f"http://127.0.0.1:{port}"
    try:
        with urlopen(url + "/api/version", timeout=2) as response:
            info = json.load(response)
        if info == {"name": "radar", "version": VERSION}:
            webbrowser.open(url)
            return
    except (OSError, ValueError):
        pass
    ctypes.windll.user32.MessageBoxW(
        None, f"无法启动，请先退出旧版资金雷达或检查端口 {port} 是否已占用。", "资金雷达", 0x30
    )


def mac_window(server, url):
    import tkinter as tk
    import webbrowser

    window = tk.Tk()
    window.title(f"资金雷达 v{VERSION}")
    tk.Label(window, text=f"本机服务运行中\n{url}", padx=40, pady=16).pack()
    tk.Button(window, text="打开资金雷达", command=lambda: webbrowser.open(url)).pack()
    tk.Button(window, text="停止服务并退出", command=window.destroy).pack(pady=12)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if "--updated" not in sys.argv:
        window.after(200, lambda: webbrowser.open(url))

    def watch_restart():
        if restart_pending.is_set():
            window.destroy()
        else:
            window.after(250, watch_restart)

    watch_restart()
    try:
        window.mainloop()
    finally:
        server.shutdown()


if __name__ == "__main__":
    port = int(os.getenv("RADAR_PORT", "8765"))
    bind_host = os.getenv("RADAR_BIND", "127.0.0.1")
    try:
        server = RadarServer((bind_host, port), Handler)
    except OSError:
        if not PACKAGED or "--no-browser" in sys.argv:
            raise
        if sys.platform == "win32":
            windows_existing(port)
            sys.exit(0)
        if sys.platform == "darwin":
            from tkinter import messagebox

            messagebox.showerror("资金雷达", f"无法启动，请检查端口 {port} 是否已占用。")
        else:
            input(f"无法启动，请检查端口 {port} 是否已占用。按回车退出。")
        sys.exit(1)
    threading.Thread(target=schedule, daemon=True).start()
    threading.Thread(target=research_desk.run, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    print(f"资金雷达 v{VERSION} {url}", flush=True)
    if PACKAGED and (sys.platform == "win32" or "--no-browser" not in sys.argv):
        with server:
            if sys.platform == "win32":
                windows_tray(server, url)
            else:
                mac_window(server, url)
        sys.exit(0)
    with server:
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
