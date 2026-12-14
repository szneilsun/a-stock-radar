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
      return [...new Set(this.watch.map((c) => this.watchExtra[c]?.source).filter(Boolean))].join('、');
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
      return { ...row, main: extra.main, pct5: change(extra.base5), pct10: change(extra.base10) };
    },
    async loadWatchQuotes(force = false) {
      const serial = ++this.watchSerial;
      this.watchLoading = false;
      if (!this.watchKey || !this.watch.length) return;
      const day = this.data.day;
      const queue = this.watch.filter(
        (code) => force || this.watchExtra[code]?.day !== day || Date.now() - this.watchExtra[code].at >= 90000,
      );
      this.watchLoading = !!queue.length;
      const worker = async () => {
        while (queue.length && serial === this.watchSerial) {
          const code = queue.shift();
          const [history, flow] = await Promise.all([
            api('history?code=' + code).catch(() => null),
            api('funds?kind=history&code=' + code + (force ? '&refresh=1' : '')).catch(() => null),
          ]);
          if (serial !== this.watchSerial) return;
          const bars = history?.bars || [];
          const current = bars.at(-1)?.date === day;
          const main = flow?.items?.find((s) => s.time === day)?.main;
          this.watchExtra[code] = {
            day,
            at: Date.now(),
            main,
            source: main != null ? flow.source : '',
            base5: current ? bars.at(-6)?.close : null,
            base10: current ? bars.at(-11)?.close : null,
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
  },
  mounted() {
    this.watchTimer = setInterval(() => {
      if (this.auto && !document.hidden && this.watchKey && this.data.trading && !this.watchLoading)
        this.loadWatchQuotes();
    }, 90000);
  },
  beforeUnmount() {
    clearInterval(this.watchTimer);
  },
};
