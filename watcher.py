"""Local quote-driven alerts. No browser session or order execution is required."""

import re
import subprocess
import sys
import threading
from collections import Counter, defaultdict
from contextlib import closing
from datetime import datetime

import formulas
import market_clock


RULES = {
    "rise": "5 分钟拉升", "fall": "5 分钟跳水", "volume": "量比放大",
    "breakout": "突破 20 日高点", "support": "跌破 20 日低点",
    "ma5": "上穿 MA5", "ma10": "上穿 MA10", "ma20": "上穿 MA20",
    "sector": "板块异动", "dark": "暗盘转正", "strong": "活跃度上穿强势线",
    "bull": "活跃度上穿大牛线", "gs": "GS 变化", "divergence": "资金背离",
}
LIMITS = {"move": (0.1, 30), "multiple": (1.1, 50), "peers": (2, 100),
          "strong": (0.1, 100), "bull": (0.1, 100), "cooldown": (1, 1440)}
DEFAULT = dict(enabled=True, scope="all", codes=[], desktop=False, sound=False, local=False,
               move=3, multiple=3, peers=3, strong=3, bull=6, cooldown=15,
               rules=["rise", "fall", "dark", "strong", "bull", "gs", "divergence"])


def validate(raw):
    if not isinstance(raw, dict):
        raise ValueError("预警设置无效")
    config = {k: raw.get(k, v) for k, v in DEFAULT.items()}
    for key in ("enabled", "desktop", "sound", "local"):
        if type(config[key]) is not bool:
            raise ValueError("开关参数无效")
    for key, (low, high) in LIMITS.items():
        value = config[key]
        if type(value) not in (float, int) or not low <= value <= high:
            raise ValueError(f"{key} 应在 {low} 至 {high} 之间")
    if config["strong"] >= config["bull"] or not float(config["peers"]).is_integer():
        raise ValueError("强势线须低于大牛线，板块家数须为整数")
    if config["scope"] not in ("watch", "all"):
        raise ValueError("盯盘范围无效")
    codes = config["codes"]
    if not isinstance(codes, list) or len(codes) > 6000 or not all(
        isinstance(c, str) and re.fullmatch(r"[0-9]{6}", c) for c in codes
    ):
        raise ValueError("自选代码无效")
    if not isinstance(config["rules"], list) or not all(isinstance(k, str) and k in RULES for k in config["rules"]):
        raise ValueError("预警规则无效")
    if config["enabled"] and not config["rules"]:
        raise ValueError("至少选择一条预警规则")
    config["codes"] = sorted(set(codes))
    return config


def divergence(row):
    pct, dark = row.get("pct"), row.get("dark")
    if dark is None or pct is None:
        return ""
    if abs(pct) <= 0.5 and dark > 0 and (row.get("streak") or 0) >= 3:
        return "横盘连续流入"
    if pct < 0 and dark > 0:
        return "价跌资金流入"
    if pct > 0 and dark < 0:
        return "价涨资金流出"
    return ""


def levels(archive, dates):
    if not dates:
        return {}
    history = defaultdict(list)
    with closing(archive.connect()) as db:
        for row in db.execute("SELECT day,code,high,low,close FROM prices WHERE day BETWEEN ? AND ? ORDER BY day",
                              (dates[0], dates[-1])):
            if row["day"] in dates:
                history[row["code"]].append(row)
    result = {}
    for code, bars in history.items():
        limits = {}
        if len(bars) == 20:
            limits.update(breakout=max(b["high"] for b in bars), support=min(b["low"] for b in bars))
        for n in (5, 10, 20):
            if len(bars) >= n-1 and len(dates) >= n-1 and bars[1-n]["day"] == dates[1-n]:
                # Price crosses today's MA when it crosses the mean of n-1 previous closes.
                limits[f"ma{n}"] = sum(b["close"] for b in bars[1-n:]) / (n-1)
        result[code] = limits
    return result


def notify(message, desktop, sound, tray=None):
    if sys.platform == "darwin":
        if desktop:
            script = 'on run argv\ndisplay notification (item 1 of argv) with title "资金雷达"\nend run'
            subprocess.run(["/usr/bin/osascript", "-e", script, message], timeout=5, check=True)
        if sound:
            subprocess.run(["/usr/bin/afplay", "/System/Library/Sounds/Glass.aiff"], timeout=5, check=True)
    elif sys.platform == "win32":
        if sound:
            import winsound
            winsound.MessageBeep()
        if desktop:
            if tray is None:
                raise RuntimeError("需要 Windows 托盘版")
            tray.notify(message, "资金雷达")
    else:
        raise RuntimeError("仅 Windows 托盘版和 macOS 支持")


class Watcher:
    def __init__(self, archive, stored, persist):
        self.lock = threading.RLock()
        self.archive, self.persist = archive, persist
        self.config = validate(stored.get("config", {}))
        self.events = stored.get("events", [])
        self.last = {(e["code"], e["rule"]): e["time"] for e in reversed(self.events)}
        self.previous, self.samples, self.history = {}, {}, {}
        self.sessions = ()
        self.day = self.at = self.error = ""
        self.size = 0
        self.tray = None

    def save(self):
        self.persist(dict(config=self.config, events=self.events))

    def settings(self, raw):
        with self.lock:
            if isinstance(raw, dict) and "watchlist" in raw:
                raw = dict(self.config, codes=raw["watchlist"])
            config = validate(raw)
            if config != self.config:
                self.persist(dict(config=config, events=self.events))
                # Editing favorites does not change the universe of an all-market scan.
                keep_scan = config["scope"] == "all" and config == dict(self.config, codes=config["codes"])
                self.config = config
                if keep_scan:
                    return self.config
                self.previous.clear()
                self.samples.clear()
                self.size = 0
                self.at = self.error = ""
            return self.config

    def status(self, stocks):
        with self.lock:
            prices = {s["code"]: s["price"] for s in stocks}
            return dict(config=self.config, rules=RULES, limits=LIMITS, localSource=formulas.SOURCE,
                        size=self.size, at=self.at, error=self.error,
                        events=[dict(e, latest=prices.get(e["code"])) for e in self.events])

    def alert_summary(self):
        return dict(monitoring=self.config["enabled"], latestAlert=[
            dict(event, label=RULES.get(event["rule"], event["rule"]))
            for event in self.events[:30]
        ])

    def send(self, message, config):
        try:
            notify(message, config["desktop"], config["sound"], self.tray)
            self.error = ""
        except (OSError, subprocess.SubprocessError, RuntimeError):
            self.error = "桌面通知或声音不可用，请检查系统权限和应用版本"

    def scan(self, view, now):
        with self.lock:
            cfg = self.config
            if not cfg["enabled"] or not market_clock.trading(now) or not view["asof"]:
                return
            stamp = view["asof"]
            if stamp < self.at or market_clock.delay(stamp, now) > 60 or stamp[:10] != now.date().isoformat():
                return
            day = stamp[:10]
            sessions = [d for d in view["indices"][0].get("sessions", []) if d < day][-20:]
            if self.day != day:
                self.previous.clear()
                self.samples.clear()
                self.history = {}
                self.sessions = ()
                self.day = day
            if tuple(sessions) != self.sessions:
                self.history = levels(self.archive, sessions)
                self.sessions = tuple(sessions)
            allowed = set(cfg["codes"])
            rows = [r for r in view["stocks"] if r.get("price") and r.get("asof") and
                    r["asof"][:10] == day and market_clock.delay(r["asof"], now) <= 60]
            self.at = stamp
            minute = int(stamp[11:13])*60 + int(stamp[14:16])
            samples = self.samples
            samples[minute, int(stamp[-2:])//5] = {r["code"]: r["price"] for r in rows}
            for old in list(samples):
                if old[0] < minute - 5:
                    del samples[old]
            target = minute * 60 + int(stamp[-2:]) - 300
            slot = min(samples, key=lambda s: abs(s[0]*60 + s[1]*5 - target))
            baseline = samples[slot] if abs(slot[0]*60 + slot[1]*5 - target) <= 10 else {}
            moves = {r["code"]: (r["price"]/baseline[r["code"]]-1)*100 for r in rows if r["code"] in baseline}
            sectors = Counter(r["sector"] for r in rows if moves.get(r["code"], 0) >= cfg["move"]
                              and r.get("sector") not in (None, "", "未分类", "未知"))
            events, current = [], {}
            for r in rows:
                code = r["code"]
                if cfg["scope"] == "watch" and code not in allowed:
                    continue
                move = moves.get(code, 0)
                hits = {}
                if abs(move) >= cfg["move"]:
                    hits["rise" if move > 0 else "fall"] = f"{move:+.2f}%"
                if move >= cfg["move"] and sectors[r.get("sector")] >= cfg["peers"]:
                    hits["sector"] = f'{r["sector"]} {sectors[r["sector"]]} 只拉升'
                for key, level in self.history.get(code, {}).items():
                    if (r["price"] < level if key == "support" else r["price"] > level):
                        hits[key] = f"{level:.2f}"
                old = self.previous.get(code)
                if self.accepts(r, "dark", now):
                    if (r.get("dark") or 0) > 0:
                        hits["dark"] = "净流入"
                    label = divergence(r)
                    if label:
                        hits["divergence"] = label
                if self.accepts(r, "gs", now):
                    if r.get("gs") in ("G", "S"):
                        hits["gs"] = r["gs"]
                    for k in ("strong", "bull"):
                        if (r.get("activity") or 0) >= cfg[k]:
                            hits[k] = f'{r["activity"]:.2f}'
                multiple = r.get("volumeMultiple")
                if multiple and multiple >= cfg["multiple"]:
                    hits["volume"] = f"{multiple:.2f} 倍"
                current[code] = (r, hits)
                if not old:
                    continue
                before, prior = old
                for rule, text in hits.items():
                    if rule not in cfg["rules"] or (rule in prior and
                            (rule not in ("gs", "divergence") or prior[rule] == text)):
                        continue
                    group = "dark" if rule in ("dark", "divergence") else "gs" if rule in ("gs", "strong", "bull") else None
                    if rule == "volume" and before.get("volumeMultiple") is None:
                        continue
                    if group and (not self.accepts(before, group, now) or
                                  before.get(group+"_source") != r.get(group+"_source") or
                                  before.get("activity" if rule in ("strong", "bull") else group) is None):
                        continue
                    last = self.last.get((code, rule))
                    if last and (datetime.fromisoformat(stamp)-datetime.fromisoformat(last)).total_seconds() < cfg["cooldown"]*60:
                        continue
                    self.last[code, rule] = stamp
                    events.append(dict(time=stamp, code=code, name=r["name"], rule=rule, detail=text,
                                       price=r["price"], source=r.get(group+"_source") if group else "行情"))
            self.previous = current
            self.size = len(current)
            if not events:
                return
            self.events = (events + self.events)[:500]
            self.save()
            if cfg["desktop"] or cfg["sound"]:
                first = events[0]
                summary = f'{first["name"]} {RULES[first["rule"]]} {first["detail"]}'
                if len(events) > 1:
                    summary += f" 等 {len(events)} 条提醒"
                threading.Thread(target=self.send, args=(summary, cfg), daemon=True).start()

    def accepts(self, row, group, now):
        source, clock = row.get(group + "_source"), row.get(group + "_time")
        if not source or not clock or (source == formulas.SOURCE and not self.config["local"]):
            return False
        # Separately imported indicator groups may lag the price or one another.
        stamp = datetime.fromisoformat(row["date"] + " " + clock)
        return -5 <= (now.replace(tzinfo=None) - stamp).total_seconds() <= 180
