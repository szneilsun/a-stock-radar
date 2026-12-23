const marketViews = {
  data: () => ({
    shortView: false,
    usMarketView: false,
    usSelectedCode: '',
    hongKong: false,
    hkSelectedCode: '',
    hkReturnToWatch: false,
    pools: [],
    reasons: {},
    poolError: '',
    poolBusy: false,
    excludeST: true,
    levelFilter: 0,
    poolNames: { ZT: '涨停', ZB: '炸板', DT: '跌停', opened: '跌停打开' },
    metricNames: ['涨停板', '涨停打开', '涨停封板率', '最高板', '跌停板', '跌停打开', '跌停封板率', '连板晋级率'],
    poolType: 'ZT',
    poolQuery: '',
    poolSort: 'streak',
    poolDir: -1,
    reading: false,
    issue: { dates: [] },
    issueError: '',
    issueBusy: false,
    issueRequest: 0,
    category: '全部',
    storyQuery: '',
    watchOnly: false,
    calendar: false,
    monthIndex: 0,
    showTop: false,
  }),
  computed: {
    filteredPools() {
      return this.pools.map((day) =>
        Object.fromEntries(
          Object.keys(this.poolNames).map((k) => {
            const rows = day[k]?.filter((s) => !this.excludeST || !/ST/i.test(s.name));
            if (rows && !this.excludeST) {
              for (const s of day.st || []) if (s.stPool === k && !rows.some((x) => x.code === s.code)) rows.push(s);
            }
            return [k, rows];
          }),
        ),
      );
    },
    currentPools() {
      return this.filteredPools[0] || {};
    },
    poolMetrics() {
      const rate = (n, d) => (d && n != null ? ((100 * n) / d).toFixed(1) + '%' : null);
      return this.filteredPools.slice(0, 2).map(({ ZT, ZB, DT, opened }, i) => {
        const prior = this.filteredPools[i + 1]?.ZT;
        const promoted = ZT?.filter((s) => prior?.some((p) => p.code === s.code)).length;
        const high = ZT?.length ? Math.max(...ZT.map((s) => s.streak || 0)) : 0;
        return [
          ZT?.length,
          ZB?.length,
          rate(ZT?.length, ZT?.length + ZB?.length),
          high ? high + '板' : null,
          DT?.length,
          opened?.length,
          rate(DT?.length, DT?.length + opened?.length),
          rate(promoted, prior?.length),
        ];
      });
    },
    ladder() {
      const levels = {};
      for (const s of this.currentPools.ZT || []) (levels[s.streak || -1] ??= []).push(s);
      return Object.keys(levels)
        .map(Number)
        .sort((a, b) => b - a)
        .map((n) => [n, levels[n]]);
    },
    poolCols() {
      const columns = {
        price: '最新价',
        pct: '涨跌幅',
        streak: '连板',
        stats: '几天几板',
        first: '首次封板',
        last: '最后封板',
        breaks: '开板次数',
        fund: '封单金额',
        turnover: '换手率',
        amount: '成交额',
      };
      return Object.fromEntries(
        Object.entries(columns).filter(([k]) => this.currentPools[this.poolType]?.some((s) => s[k] != null)),
      );
    },
    poolRows() {
      const value = (s) => (this.poolSort === 'stats' ? s.stats?.ct : s[this.poolSort]);
      return (this.currentPools[this.poolType] || [])
        .filter(
          (s) =>
            (!this.levelFilter || (s.streak || -1) === this.levelFilter) &&
            stockMatch(s, this.poolQuery, s.sector, this.reasons[s.code]),
        )
        .sort((a, b) => this.poolDir * ((value(a) ?? 0) - (value(b) ?? 0)));
    },
    months() {
      return [...new Set(this.issue.dates.map((d) => d.slice(0, 7)))];
    },
    monthDays() {
      const month = this.months[this.monthIndex];
      if (!month) return [];
      const start = new Date(month + '-01T00:00:00Z');
      const days = Array((start.getUTCDay() + 6) % 7).fill('');
      while (start.toISOString().startsWith(month)) {
        days.push(start.toISOString().slice(0, 10));
        start.setUTCDate(start.getUTCDate() + 1);
      }
      return days;
    },
    allStories() {
      const names = new Map(this.data.stocks.map((s) => [s.name, s.code]));
      const topics = Object.keys(this.conceptCounts)
        .filter((t) => t.length >= 2)
        .sort((a, b) => b.length - a.length);
      return [...(this.issue.news || []), ...(this.issue.reports || [])].map((r, id) => {
        const tags = topics.filter((t) => (r.title + r.text).includes(t)).slice(0, 3);
        return { ...r, id, tags, code: r.code || names.get(r.title) };
      });
    },
    highlights() {
      return ['每日精选', '热点题材', '公司新闻']
        .map((k) => this.allStories.find((r) => r.section === k))
        .filter(Boolean);
    },
    issueTitle() {
      return this.highlights.map((r) => r.title).join(' · ');
    },
    sections() {
      return ['全部', ...new Set(this.allStories.map((r) => r.section))];
    },
    stories() {
      return this.allStories.filter(
        (r) =>
          (this.category === '全部' || r.section === this.category) &&
          (!this.watchOnly || this.watch.includes(r.code)) &&
          stockMatch(r, this.storyQuery, r.title, r.text, r.source, r.rating),
      );
    },
  },
  watch: {
    excludeST() {
      this.levelFilter = 0;
    },
  },
  methods: {
    openUSStock(code) {
      const path = /^\^(DJI|IXIC|GSPC)$/.test(code) ? '#/usmarket/index/' + code.slice(1) : '#/usmarket/' + code;
      if (location.hash === path) return this.$refs.usmarket?.loadDetail(code);
      const fromUSList = location.hash === '#/usmarket' || (this.usMarketView && !!history.state?.fromUSList);
      history.replaceState({...history.state, scroll:window.scrollY}, '', location.href);
      history.pushState({fromUSList}, '', path);
      this.route();
    },
    backUSMarket() {
      if (history.state?.fromUSList) history.back();
      else location.hash = '#/usmarket';
    },
    openHongKongStock(code) {
      const path = '#/hongkong/' + (/^\d{5}$/.test(code) ? code : 'index/' + code);
      if (location.hash === path) return this.$refs.hongkong?.loadDetail(code);
      const fromWatch = location.hash === '#/watch' || (this.hongKong && !!history.state?.fromWatch);
      const fromHkList = !fromWatch && (location.hash === '#/hongkong' || (this.hongKong && !!history.state?.fromHkList));
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState({ fromHkList, fromWatch }, '', path);
      this.route();
    },
    backHongKong() {
      if (history.state?.fromHkList || history.state?.fromWatch) history.back();
      else { location.hash = '#/hongkong'; }
    },
    boardName(n) {
      return n < 0 ? '板数待核' : n === 1 ? '首板' : n + ' 板';
    },
    refreshIssue() {
      this.getIssue(location.hash.split('/')[2] || '', true);
    },
    routeMarket() {
      this.calendar = false;
      const usRoute = location.hash.match(/^#\/usmarket(?:\/([A-Za-z][A-Za-z0-9.\-]{0,14}))?$/);
      const usIndexRoute = location.hash.match(/^#\/usmarket\/index\/(DJI|IXIC|GSPC)$/);
      this.usMarketView = !!(usRoute || usIndexRoute);
      this.usSelectedCode = usIndexRoute ? '^' + usIndexRoute[1] : (usRoute?.[1] || '').toUpperCase();
      const hkRoute = location.hash.match(/^#\/hongkong(?:\/(?:(\d{5})|index\/(HSI|HSCEI|HSTECH)))?$/);
      this.hongKong = !!hkRoute;
      this.hkSelectedCode = hkRoute?.[1] || hkRoute?.[2] || '';
      this.shortView = location.hash === '#/short';
      const cloud = location.hash.match(/^#\/cloud(?:\/([^/]+))?$/);
      const externalClouds = {
        '#/cloud/a/all': ['a', 'https://dpyt.org/a/all?period=day&size=marketCap'],
        '#/cloud/hk/capital': ['hk', 'https://dpyt.org/hk?size=capital'],
        '#/cloud/hk/all': ['hk', 'https://dpyt.org/hk'],
        '#/cloud/us/all': ['us', 'https://dpyt.org/us'],
      };
      this.externalCloud = !!externalClouds[location.hash];
      this.cloudMarket = externalClouds[location.hash]?.[0] || 'a';
      this.cloudUrl = externalClouds[location.hash]?.[1] || '';
      this.cloud = this.externalCloud || !!cloud;
      try {
        this.cloudSector = decodeURIComponent(cloud?.[1] || '');
      } catch {
        this.cloudSector = '';
      }
      const report = location.hash.match(/^#\/outlook(?:\/(\d{4}-\d{2}-\d{2}))?$/);
      this.reading = !!report;
      const path = this.usMarketView ? 'usmarket' : this.hongKong ? 'hongkong' : location.hash.slice(2);
      if (path === 'watch') {
        if (this.tab !== 4) {
          this.q = this.sector = this.concept = '';
          this.board = 'all';
          this.watchMode = 'stocks';
          this.page = 1;
          this.sort = 'amount';
          this.dir = -1;
        }
        this.tab = 4;
        if (this.selected) {
          this.selected = '';
          this.load();
        }
        document.title = '自选监控 · 资金雷达';
        return;
      }
      const channels = { usmarket: 0, hongkong: 0, funds: 6, recap: 7, session: 8, monitor: 9, intelligence: 10 };
      if (/^intelligence\/\d{6}$/.test(path)) channels[path] = 10;
      if (Object.hasOwn(this.labTabs, path) || Object.hasOwn(channels, path)) {
        this.tab = channels[path] ?? 5;
        if (this.tab === 5) this.labMode = path;
        if (this.selected) {
          this.selected = '';
          this.load();
        }
        document.title = (this.usMarketView ? '美股市场' : this.hongKong ? '港股市场' : this.tabs[this.tab][0]) + ' · 资金雷达';
        return;
      }
      if (!path && this.tab >= 4) this.tab = 0;
      if (this.reading || this.shortView || this.cloud) {
        this.tab = 0;
        if (this.selected) {
          this.selected = '';
          this.load();
        }
      }
      if (this.shortView) this.loadPools();
      if (report) this.getIssue(report[1]);
      document.title =
        (this.cloud
          ? this.externalCloud ? ({hk:'港股云图',us:'美股云图'}[this.cloudMarket] || '大盘云图') : (this.cloudSector || '沪深') + '云图'
          : this.reading
            ? '盘前研报'
            : this.shortView
              ? '短线'
              : 'A股研究台') + ' · 资金雷达';
    },
    openView(view) {
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState(null, '', '#/' + view);
      this.route();
      if (view.startsWith('intelligence/')) this.$nextTick(() => this.$refs.researchDesk?.route());
    },
    async loadPools(force = false) {
      if (this.poolBusy) return;
      this.poolBusy = true;
      try {
        if (force) await this.load(true);
        this.pools = markRaw(await api('short' + (force ? '?refresh=1' : '')));
        const day = this.pools[0]?.day;
        if (day)
          api('pulse?kind=reasons&day=' + day)
            .then((r) => {
              if (this.pools[0]?.day === day)
                this.reasons = r.day === day ? Object.fromEntries(r.items.map((s) => [s.code, s.reason])) : {};
            })
            .catch(() => {
              this.reasons = {};
            });
        this.poolError = this.pools.some((r) => r.failed) ? '部分股池更新失败，保留可用快照' : '';
      } catch {
        this.poolError = '股池更新失败，请稍后刷新';
      } finally {
        this.poolBusy = false;
      }
    },
    clock(n) {
      return n ? String(n).padStart(6, '0').match(/../g).join(':') : '—';
    },
    poolValue(s, k) {
      const x = s[k];
      if (x == null) return '—';
      switch (k) {
        case 'stats':
          return x.ct ? `${x.days}天${x.ct}板` : '—';
        case 'first':
        case 'last':
          return this.clock(x);
        case 'amount':
        case 'fund':
          return money(x);
        case 'pct':
          return pct(x);
        case 'price':
          return num(x);
        case 'turnover':
          return num(x, '%');
        default:
          return x;
      }
    },
    rankPool(k) {
      this.poolDir = this.poolSort === k ? -this.poolDir : -1;
      this.poolSort = k;
    },
    pickPool(k, n = 0) {
      this.poolType = k;
      this.levelFilter = n;
      this.poolQuery = '';
      this.poolSort = k === 'ZT' ? 'streak' : 'amount';
      this.poolDir = -1;
      document.getElementById('pools').scrollIntoView({ block: 'start' });
    },
    async getIssue(date = '', force = false) {
      const request = ++this.issueRequest;
      this.issueBusy = true;
      try {
        const r = await api('outlook?date=' + date + (force ? '&refresh=1' : ''));
        if (request !== this.issueRequest) return;
        if (this.issue.day !== r.day) this.resetStories();
        this.issue = markRaw(r);
        this.monthIndex = this.months.indexOf(r.day.slice(0, 7));
        this.issueError = [r.stale ? '目录更新失败，显示已缓存日期' : '', ...r.failures.map((k) => k + '更新失败')]
          .filter(Boolean)
          .join(' · ');
      } catch (e) {
        if (request === this.issueRequest) this.issueError = e.message + '，请刷新重试';
      } finally {
        if (request === this.issueRequest) this.issueBusy = false;
      }
    },
    resetStories() {
      this.category = '全部';
      this.storyQuery = '';
      this.watchOnly = false;
    },
    changeIssue(d) {
      this.openView('outlook/' + d);
    },
    jumpStory(item) {
      this.resetStories();
      this.$nextTick(() => document.getElementById('story-' + item.id)?.scrollIntoView({ block: 'center' }));
    },
    openTopic(tag) {
      history.replaceState({ scroll: window.scrollY }, '', location.href);
      history.pushState(null, '', location.pathname);
      this.related(tag);
    },
    toTop() {
      window.scrollTo(0, 0);
    },
  },
};
