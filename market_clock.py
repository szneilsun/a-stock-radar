"""Shanghai session clock and safeguards for whole-market snapshots."""

import re
from datetime import date, datetime, timedelta
from html.parser import HTMLParser

CALENDAR_URL = "https://www.sse.com.cn/disclosure/dealinstruc/closed/"
# SSE annual notice, retained offline in both desktop packages.
HOLIDAYS = {2026: [(101, 103), (215, 223), (404, 406), (501, 505),
                   (619, 621), (925, 927), (1001, 1007)]}


class CalendarParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.year = None
        self.ranges = []

    def handle_data(self, data):
        title = re.fullmatch(r"(\d{4})年休市安排", data.strip())
        if title:
            self.year = int(title[1])
        match = re.match(r"(\d+)月(\d+)日(?:（[^）]+）)?(?:至(?:(\d+)月)?(\d+)日(?:（[^）]+）)?)?休市", data.strip())
        if self.year and match:
            m, d, m2, d2 = match.groups()
            try:
                start = date(self.year, int(m), int(d))
                end = date(self.year, int(m2 or m), int(d2 or d))
            except ValueError:
                return
            if start <= end:
                self.ranges.append((100*start.month+start.day, 100*end.month+end.day))

    def install(self):
        if self.year and len(set(self.ranges)) >= 7:
            HOLIDAYS[self.year] = sorted(set(self.ranges))


def holiday(day):
    key = day.month * 100 + day.day
    return any(a <= key <= b for a, b in HOLIDAYS.get(day.year, []))


def phase(dt):
    clock = dt.strftime("%H:%M")
    if dt.weekday() >= 5 or holiday(dt):
        return "休市"
    if clock < "09:30":
        return "盘前"
    if clock < "11:30":
        return "早盘"
    if clock < "13:00":
        return "午休"
    return "午盘" if clock < "15:00" else "收盘"


def trading(dt):
    return phase(dt) in ("早盘", "午盘")


def quote_seconds(dt):
    """Full-market polling only, including the opening auction (Shanghai time)."""
    if dt.weekday() >= 5 or holiday(dt):
        return 3600
    clock = dt.strftime("%H:%M")
    for end, seconds in (("08:30", 3600), ("09:15", 300), ("11:30", 5),
                         ("12:55", 300), ("13:00", 30), ("15:00", 5),
                         ("15:15", 30), ("16:30", 180)):
        if clock < end:
            return seconds
    return 1800


class QuotePoll:
    def __init__(self):
        self.last_full = self.last_probe = float("-inf")
        self.failures = 0

    def due(self, dt, tick):
        interval = quote_seconds(dt)
        if self.failures:
            interval = min(interval, 30 * 2 ** min(self.failures - 1, 5))
        if tick - self.last_full >= interval:
            return "full"
        if interval >= 1800 and tick - self.last_probe >= 600:
            return "probe"
        return None

    def record(self, started, success):
        self.last_full = self.last_probe = started
        self.failures = 0 if success else self.failures + 1


def calendar(dt):
    start = dt.date()
    days = [start + timedelta(days=n) for n in range(32)]
    return dict(phase=phase(dt), day=str(start), verified=start.year in HOLIDAYS,
                closed=[str(d) for d in days if holiday(d)],
                next=next(str(d) for d in days[1:] if d.weekday() < 5 and not holiday(d)))


def check(snapshot, previous, dt):
    """A degraded response may never replace a more complete accepted snapshot."""
    stamp = snapshot["asof"]
    rows = snapshot["stocks"]
    received = len(rows) + len(snapshot.get("listingExtra", []))
    baseline = len(previous["stocks"])
    expected = max(snapshot.get("expected", received), baseline + len(previous.get("listingExtra", [])))
    reason = ""
    if not rows or not snapshot["indices"] or stamp < previous["asof"]:
        reason = "行情为空或时间倒退"
    elif datetime.fromisoformat(stamp) > dt.replace(tzinfo=None) + timedelta(seconds=60):
        reason = "行情时间超前"
    elif not expected or received < expected * 0.95 or len(rows) < baseline * 0.95:
        reason = "行情覆盖不足 95%"
    elif trading(dt) and stamp[:10] != dt.date().isoformat():
        reason = "未收到当日行情"
    return dict(received=received, expected=expected, active=len(rows), cached=bool(snapshot.get("directoryFallback")),
                coverage=round(100 * received / expected, 2) if expected else 0, reason=reason)


def delay(stamp, dt):
    if not stamp or not trading(dt):
        return None
    return max(0, int((dt.replace(tzinfo=None) - datetime.fromisoformat(stamp)).total_seconds()))
