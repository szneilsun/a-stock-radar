const pulseDesk = {
  props: ['stocks', 'auto', 'watchlist', 'pools'],
  emits: ['stock'],
  data: () => ({
    tabs: { reasons: '涨停原因 / 板型', radar: '盘中异动雷达', dragon: '龙虎榜及席位', hot: '人气榜' },
    fields: {
      reasons: { name: '股票', board: '板型', level: '涨停统计', breaks: '开板次数', reason: '涨停原因' },
      radar: { time: '时间', name: '股票', event: '异动', price: '成交价', pct: '涨跌幅' },
      dragon: {
        name: '股票',
        seats: '明细',
        net: '净买入',
        buy: '买入',
        sell: '卖出',
        pct: '涨跌幅',
        reason: '上榜原因',
      },
      hot: { rank: '排名', name: '股票', move: '排名变化', price: '最新价', pct: '涨跌幅', sector: '行业' },
      seats: { side: '榜别', name: '营业部', net: '净买入', buy: '买入', sell: '卖出' },
    },
    kind: 'reasons',
    feed: {},
    selection: null,
    filter: '',
    onlyWatch: false,
    category: '',
    busy: false,
    request: 0,
    timer: null,
  }),
  computed: {
    quotes() {
      return new Map((this.stocks || []).map((s) => [s.code, s]));
    },
    categoryKey() {
      return this.kind === 'radar' ? 'event' : this.kind === 'reasons' ? 'board' : '';
    },
    categories() {
      return [...new Set(this.items.map((r) => r[this.categoryKey]).filter(Boolean))];
    },
    items() {
      const rows = this.feed.items || [];
      if (this.selection) return rows.filter((r) => r.trade === this.selection.trade);
      if (this.kind === 'hot') return rows.map((r) => ({ ...this.quotes.get(r.code), ...r }));
      if (this.kind !== 'reasons') return rows;
      const pool = this.pools?.find((p) => p.day === this.feed.day);
      const limits = new Map((pool?.ZT || []).map((r) => [r.code, r]));
      return rows.map((r) => ({ ...r, sector: limits.get(r.code)?.sector }));
    },
    visible() {
      if (this.selection) return this.items;
      const watch = new Set(this.watchlist || []);
      return this.items.filter(
        (r) =>
          (!this.onlyWatch || watch.has(r.code)) &&
          (!this.category || r[this.categoryKey] === this.category) &&
          stockMatch(r, this.filter, r.reason, r.sector, r.event, r.board),
      );
    },
  },
  mounted() {
    this.load();
    this.timer = marketTimer(() => {
      if (this.auto && !this.busy) this.load(true);
    });
  },
  beforeUnmount() {
    clearInterval(this.timer);
    this.request++;
  },
  methods: {
    switchView(kind, row = null) {
      this.selection = row ? { ...row, day: this.feed.day } : null;
      this.kind = kind;
      this.category = this.filter = '';
      this.feed = {};
      this.load();
    },
    async load(refresh = false) {
      const id = ++this.request;
      this.busy = true;
      const params = new URLSearchParams({ kind: this.kind });
      if (this.selection) {
        params.set('day', this.selection.day);
        params.set('code', this.selection.code);
      }
      if (refresh) params.set('refresh', '1');
      try {
        const data = await api('pulse?' + params);
        if (id !== this.request) return;
        if (data.error && !data.items.length && this.feed.items?.length) throw Error();
        this.feed = data;
        if (!this.categories.includes(this.category)) this.category = '';
      } catch {
        if (id === this.request)
          this.feed = { ...this.feed, error: this.feed.items?.length ? '更新失败，显示上次快照' : '暂时无法获取数据' };
      } finally {
        if (id === this.request) this.busy = false;
      }
    },
    tone(key, v) {
      if (!['pct', 'move', 'net'].includes(key)) return '';
      return v > 0 ? 'up' : v < 0 ? 'down' : '';
    },
    stockTone(row) {
      return this.tone('pct', this.quotes.get(row.code)?.pct ?? row.pct);
    },
    value(key, v) {
      if (v == null || v === '') return '—';
      if (key === 'side') return v === 'BUY' ? '买榜' : '卖榜';
      if (key === 'pct') return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
      if (key === 'move') return v > 0 ? '↑ ' + v : v < 0 ? '↓ ' + -v : '持平';
      if (key === 'price') return Number(v).toFixed(2);
      if (['buy', 'sell', 'net'].includes(key))
        return Math.abs(v) >= 1e8 ? (v / 1e8).toFixed(2) + '亿' : (v / 1e4).toFixed(2) + '万';
      return v;
    },
  },
  template: `<section class="pulse-desk">
    <div class="cap line flex">
      <div class="segments"><button v-for="(label,k) in tabs" :class="{on:k===kind||(selection&&k==='dragon')}"
        @click="switchView(k)">{{label}}</button></div>
      <template v-if="!selection">
        <select v-if="categoryKey" v-model="category" aria-label="类型筛选">
          <option value="">{{kind==='radar'?'全部异动':'全部板型'}}</option>
          <option v-for="c in categories">{{c}}</option>
        </select>
        <input type="search" placeholder="名称、代码或关键词" v-model.trim="filter">
        <label class="auto"><input type="checkbox" v-model="onlyWatch"><span></span>自选</label>
      </template>
      <button class="push" title="刷新榜单" aria-label="刷新榜单" @click="load(true)" :disabled="busy">
        <i-c n="RefreshCw" :class="{spin:busy}" :s="16"></i-c>
      </button>
    </div>
    <div class="pulse-meta line flex">
      <template v-if="selection">
        <button @click="switchView('dragon')"><i-c n="ChevronLeft" :s="14"></i-c>返回龙虎榜</button>
        <button @click="$emit('stock',selection.code)">{{selection.name}}</button>{{selection.reason}}
      </template>
      <span>{{kind==='reasons'?'同花顺':'东方财富'}} {{feed.day||''}}</span>
      <span v-if="feed.at">获取于 {{feed.at}}</span>
      <span v-if="feed.error" class="up">{{feed.error}}</span>
      <span v-if="feed.items">{{visible.length}} 条</span>
    </div>
    <div class="pulse-scroll" :key="kind" v-if="visible.length">
      <table><thead><tr><th v-for="(label,k) in fields[kind]" :class="{left:['name','reason'].includes(k)}">{{label}}</th></tr></thead>
      <tbody><tr v-for="r in visible">
        <td v-for="(_,k) in fields[kind]" :class="[tone(k,r[k]),{left:['name','reason'].includes(k),'pulse-wrap':k==='reason'||(selection&&k==='name')}]">
          <button v-if="k==='name'&&!selection" @click="$emit('stock',r.code)"><b :class="stockTone(r)">{{r.name||r.code}}</b><small v-if="r.name">{{r.code}}</small></button>
          <button v-else-if="k==='seats'" @click="switchView('seats',r)">席位<i-c n="ChevronRight" :s="14"></i-c></button>
          <span v-else-if="k==='name'"><b :class="stockTone(r)">{{r.name||r.code}}</b></span>
          <template v-else>{{value(k,r[k])}}</template>
        </td>
      </tr></tbody></table>
    </div>
    <p v-else>{{busy?'正在更新':feed.error?'暂无可用快照':items.length?'没有匹配的股票':'暂无记录'}}</p>
  </section>`,
};
