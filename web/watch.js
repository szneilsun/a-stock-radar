function watchDarkHistory(rows, sessions, day) {
  const dates = [...new Set(sessions)].filter(d => d < day).sort().slice(-4);
  const byDate = new Map(rows.map(r => [r.date, r]));
  const prior = [];
  for (const date of dates.reverse()) {
    const r = byDate.get(date);
    if (!Number.isFinite(r?.dark) || !(r.dark_time >= '15:00:00')) break;
    prior.push({ dark: r.dark, source: r.dark_source });
  }
  return prior;
}

const watchViews = {
  data: () => ({ watchMode: 'stocks', watchExtra: {}, watchSerial: 0, watchLoading: false, watchTimer: null }),
  computed: {
    watchKey() {
      if (this.tab !== 4 || this.code || !this.data.day) return '';
      return this.data.day + ':' + this.watch.join(',');
    },
    watchTopics() {
      const groups = new Map();
      for (const row of this.filtered) {
        if (!this.watch.includes(row.code)) continue;
        for (const name of this.groupsByCode[row.code] || []) {
          if (!groups.has(name)) groups.set(name, []);
          groups.get(name).push(row);
        }
      }
      return [...groups]
        .map(([name, rows]) => {
          const up = rows.filter((s) => s.pct > 0).length;
          const leader = rows.reduce((a, b) => (a.pct > b.pct ? a : b));
          return {
            name,
            count: rows.length,
            up,
            leader,
            pct: rows.reduce((v, s) => v + s.pct, 0) / rows.length,
            amount: rows.reduce((v, s) => v + s.amount, 0),
            main: rows.every((s) => s.main != null) ? rows.reduce((v, s) => v + s.main, 0) : null,
          };
        })
        .sort((a, b) => b.count - a.count || b.pct - a.pct);
    },
    watchSources() {
      return [...new Set(this.watch.map(c => this.watchExtra[c])
        .filter(x => x?.day === this.data.day && x.source).map(x => x.source + (x.stale ? '（缓存）' : '')))].join('、');
    },
  },
  watch: {
    watchKey: 'loadWatchOnChange',
  },
  methods: {
    loadWatchOnChange() {
      this.loadWatchQuotes();
    },
    watchQuote(row) {
      const extra = this.watchExtra[row.code];
      if (!extra || extra.day !== this.data.day) return row;
      const change = (base) => (base > 0 && row.price > 0 ? (row.price / base - 1) * 100 : null);
      const result = { ...row, main: extra.main, mainTitle: extra.mainTitle + (extra.stale ? '（缓存）' : ''),
        pct5: change(extra.base5), pct10: change(extra.base10) };
      for (const n of [3, 5]) {
        const key = 'dark' + n;
        if (row[key] != null || !Number.isFinite(row.dark) || (extra.prior?.length || 0) < n - 1) continue;
        const prior = extra.prior.slice(0, n - 1);
        result[key] = prior.reduce((sum, r) => sum + r.dark, row.dark);
        result[key + '_source'] = [...new Set([row.dark_source, ...prior.map(r => r.source)].filter(Boolean))].join('、');
      }
      return result;
    },
    async loadWatchQuotes(force = false) {
      const serial = ++this.watchSerial;
      this.watchLoading = false;
      if (!this.watchKey || !this.watch.length) return;
      const day = this.data.day;
      const queue = [...this.watch];
      this.watchLoading = !!queue.length;
      const stocks = new Map(this.data.stocks.map(r => [r.code, r]));
      const sessions = this.data.indices?.[0]?.sessions || [];
      const flows = new Map();
      for (let i = 0; i < queue.length; i += 50) {
        const batch = await api('funds?kind=watch&codes=' + queue.slice(i, i + 50).join(',')).catch(() => null);
        if (serial !== this.watchSerial) return;
        for (const r of batch?.items || []) {
          if (r.time.slice(0, 10) === day && Number.isFinite(r.main))
            flows.set(r.code, { main: r.main, source: batch.source, mainTitle: batch.source + ' ' + r.time + ' · 主力净额（大单＋超大单）', stale: false });
        }
      }
      const worker = async () => {
        while (queue.length && serial === this.watchSerial) {
          const code = queue.shift();
          const old = this.watchExtra[code]?.day === day ? this.watchExtra[code] : {};
          const live = flows.get(code);
          const stock = stocks.get(code);
          const needDark = stock?.dark != null && (stock.dark3 == null || stock.dark5 == null);
          const refreshDark = force || !old.darkAt || Date.now() - old.darkAt > (old.prior?.length === 4 ? 900000 : 60000);
          if (live) this.watchExtra[code] = { ...old, day, ...live };
          const [history, flow, records] = await Promise.all([
            !force && old.base10 ? null : api('history?code=' + code).catch(() => null),
            live ? null : api('funds?kind=history&code=' + code + (force ? '&refresh=1' : '')).catch(() => null),
            needDark && refreshDark ? api('formulas?code=' + code).catch(() => null) : null,
          ]);
          if (serial !== this.watchSerial) return;
          const bars = history?.bars || [];
          const current = bars.at(-1)?.date === day;
          const main = flow?.items?.find(s => s.time === day)?.main;
          let funding = live;
          if (!funding && main != null)
            funding = { main, source: flow.source, mainTitle: flow.source + ' ' + day + (flow.source === '新浪财经' ? ' · 主力净额（新浪口径）' : ' · 主力净额（大单＋超大单）'), stale: flow.stale };
          if (!funding && !code.startsWith('92')) {
            const backup = await api('funds?kind=main&code=' + code + (force ? '&refresh=1' : '')).catch(() => null);
            if (serial !== this.watchSerial) return;
            const tick = backup?.items?.find(r => r.time.startsWith(day + ' ') && Number.isFinite(r.main));
            if (tick) funding = { main: tick.main, source: backup.source,
              mainTitle: backup.source + ' ' + tick.time + ' · 主力净额（新浪口径）', stale: backup.stale };
          }
          if (!funding && old.main != null)
            funding = { main: old.main, source: old.source, mainTitle: old.mainTitle, stale: true };
          this.watchExtra[code] = {
            day,
            mainTitle: '暂无同日主力资金数据',
            ...funding,
            prior: records ? watchDarkHistory(records.rows, sessions, day) : old.prior,
            darkAt: needDark && refreshDark ? Date.now() : old.darkAt,
            base5: current ? bars.at(-6)?.close : old.base5,
            base10: current ? bars.at(-11)?.close : old.base10,
          };
        }
      };
      await Promise.all(Array.from({ length: 3 }, worker));
      if (serial === this.watchSerial) this.watchLoading = false;
    },
    viewWatchTopic(name) {
      this.watchMode = 'stocks';
      this.q = '';
      this.chooseConcept(name);
      this.page = 1;
    },
    watchCanMove(code, direction) {
      const visible = this.filtered.filter(row => this.watch.includes(row.code)).map(row => row.code);
      const index = visible.indexOf(code);
      return index >= 0 && index + direction >= 0 && index + direction < visible.length;
    },
    moveWatch(code, direction) {
      const visible = this.filtered.filter(row => this.watch.includes(row.code)).map(row => row.code);
      const index = visible.indexOf(code);
      const target = visible[index + direction];
      if (index < 0 || !target) return;
      const next = [...this.watch];
      const from = next.indexOf(code);
      const to = next.indexOf(target);
      [next[from], next[to]] = [next[to], next[from]];
      this.watch = next;
      localStorage.radarWatch = JSON.stringify(next);
    },
  },
  mounted() {
    this.watchTimer = marketTimer(() => {
      if (this.auto && this.watchKey && !this.watchLoading)
        this.loadWatchQuotes();
    });
  },
  beforeUnmount() {
    clearInterval(this.watchTimer);
  },
};
