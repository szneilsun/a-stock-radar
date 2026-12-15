"""Shared immutable market views; keep just one incremental patch for slow clients."""

import threading
import time


def patch(old, new):
    changes = {k: v for k, v in new.items() if k != "stocks" and v != old.get(k)}
    before = {s["code"]: s for s in old["stocks"]}
    rows = {}
    for stock in new["stocks"]:
        code = stock["code"]
        previous = before.get(code, {})
        if stock != previous:
            rows[code] = {k: v for k, v in stock.items() if k not in previous or previous[k] != v}
    order = [s["code"] for s in new["stocks"]]
    if order != list(before):
        changes["order"] = order
    changes["changed"] = rows
    changes["base"] = old["revision"]
    return changes


class Views:
    def __init__(self):
        self.lock = threading.Lock()
        self.changed = threading.Condition()
        self.current = self.delta = self.key = None

    def get(self, key, build):
        with self.lock:
            if key != self.key:
                data = build()
                data["revision"] = str(time.time_ns())
                delta = patch(self.current, data) if self.current else None
                with self.changed:
                    self.key, self.current, self.delta = key, data, delta
                    self.changed.notify_all()
            return self.current, self.delta

    def wait(self, revision, seconds=15):
        with self.changed:
            self.changed.wait_for(lambda: self.current and self.current["revision"] != revision, seconds)
            return self.current["revision"] if self.current else ""
