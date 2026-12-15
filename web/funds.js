const fundLabels = {
  price: '最新价',
  change: '涨跌幅',
  main: '主力',
  super: '超大单',
  large: '大单',
  medium: '中单',
  small: '小单',
  retail: '散户',
  net: '总净额',
  inflow: '流入',
  outflow: '流出',
};
const fundKeys = ['main', 'super', 'large', 'medium', 'small'];
const fundCommon = {
  data: () => ({ results: {}, loading: {}, labels: fundLabels, serial: 0 }),
  mounted() {
    this.refresh();
    this.timer = marketTimer(() => {
      if (this.auto) this.refresh();
    });
  },
  beforeUnmount() {
    clearInterval(this.timer);
    this.serial++;
  },
  methods: {
    async request(kind, force = false) {
      if (this.loading[kind]) return;
      const id = this.serial;
      this.loading[kind] = true;
      try {
        const r = await api(
          `funds?kind=${kind}` + (this.code ? `&code=${this.code}` : '') + (force ? '&refresh=1' : ''),
        );
        if (id === this.serial) this.results[kind] = Vue.markRaw(r);
      } catch {
        if (id === this.serial) {
          const old = this.results[kind];
          this.results[kind] = old?.items.length
            ? { ...old, stale: true, message: '请求失败，显示上次数据' }
            : { items: [], message: '资金接口暂不可用' };
        }
      } finally {
        if (id === this.serial) this.loading[kind] = false;
      }
    },
    status(k) {
      const r = this.results[k];
      return [
        r?.source,
        r?.at && (r.fetchTimeOnly ? '获取于 ' : '') + r.at,
        r?.message,
        r?.partial ? `部分数据 ${r.items.length}/${r.total}` : '',
        this.loading[k] ? '更新中…' : '',
      ]
        .filter(Boolean)
        .join(' · ');
    },
    tone(n) {
      return n > 0 ? 'up' : n < 0 ? 'down' : '';
    },
    format(n, key) {
      if (n == null) return '—';
      if (key === 'price') return n.toFixed(2);
      if (key === 'change') return n.toFixed(2) + '%';
      return Math.abs(n) >= 1e8
        ? (n / 1e8).toFixed(2) + '亿'
        : Math.abs(n) >= 1e4
          ? (n / 1e4).toFixed(2) + '万'
          : n.toLocaleString('zh-CN');
    },
  },
};

const fundsCenter = {
  props: ['stocks', 'auto'],
  emits: ['stock', 'cloud'],
  mixins: [fundCommon],
  data: () => ({
    kind: 'stocks',
    tabs: { stocks: '个股', industry: '行业', concept: '概念' },
    search: '',
    sort: '',
    asc: false,
    page: 1,
  }),
  computed: {
    current() {
      return this.results[this.kind];
    },
    items() {
      return this.current?.items || [];
    },
    columns() {
      return Object.keys(this.labels).filter((k) => this.items.some((r) => r[k] != null));
    },
    field() {
      return this.columns.includes(this.sort) ? this.sort : this.current?.metric || 'main';
    },
    ranked() {
      const q = this.search.trim().toLowerCase(),
        k = this.field;
      return this.items
        .filter((r) => (this.kind === 'stocks' ? stockMatch(r, q) : (r.name + r.code).toLowerCase().includes(q)))
        .sort((a, b) => (a[k] == null ? +(b[k] != null) : b[k] == null ? -1 : (a[k] - b[k]) * (this.asc ? 1 : -1)));
    },
    pages() {
      return Math.max(1, Math.ceil(this.ranked.length / 30));
    },
    rows() {
      return this.ranked.slice((this.page - 1) * 30, this.page * 30);
    },
    plot() {
      const k = this.field,
        rows = this.ranked.filter((r) => r[k] != null).slice(0, 10);
      if (['price', 'change'].includes(k) || !rows.length) return null;
      return {
        animation: false,
        grid: { left: 58, right: 18, top: 25, bottom: 58 },
        tooltip: { trigger: 'axis', confine: true, renderMode: 'richText', valueFormatter: (v) => this.format(v) },
        xAxis: {
          type: 'category',
          data: rows.map((r) => r.name),
          axisLabel: { rotate: 32, width: 76, overflow: 'truncate' },
        },
        yAxis: {
          type: 'value',
          axisLabel: { formatter: (v) => this.format(v) },
          splitLine: { lineStyle: { color: '#edf0f4' } },
        },
        series: [
          {
            type: 'bar',
            name: this.labels[k],
            barMaxWidth: 40,
            data: rows.map((r) => ({ value: r[k], itemStyle: { color: r[k] < 0 ? '#008b67' : '#de3c46' } })),
          },
        ],
      };
    },
  },
  watch: {
    search() {
      this.page = 1;
    },
    pages(n) {
      this.page = Math.min(n, this.page);
    },
  },
  methods: {
    refresh(force = false) {
      this.request(this.kind, force);
    },
    choose(k) {
      this.kind = k;
      this.search = this.sort = '';
      this.asc = false;
      this.page = 1;
      this.refresh();
    },
    order(k) {
      this.asc = this.field === k ? !this.asc : false;
      this.sort = k;
      this.page = 1;
    },
  },
  template: `<section class="fund-center">
    <div class="cap line flex">
      <h2>资金排行</h2>
      <div class="segments"><button v-for="(label,k) in tabs" :class="{on:kind===k}" @click="choose(k)">{{label}}</button></div>
      <input v-model="search" type="search" placeholder="名称 / 代码" aria-label="筛选资金排行">
      <button class="box" @click="$emit('cloud')">资金云图</button>
      <button class="box" title="刷新资金排行" :disabled="loading[kind]" @click="refresh(true)"><i-c n="RefreshCw"/></button>
    </div>
    <div class="fund-note">{{status(kind)}}<span v-if="items.length"> · {{ranked.length}} 条 · 金额单位：元</span></div>
    <template v-if="items.length">
      <div v-if="plot" class="fund-heading">{{labels[field]}}{{field==='net'?'':'净额'}} · {{asc?'升序':'降序'}}前 {{plot.series[0].data.length}}</div>
      <chart class="fund-plot" v-if="plot" :option="plot"/>
      <div class="scroll"><table><thead><tr><th class="left">名称</th>
        <th v-for="k in columns"><button :class="{selected:field===k}" @click="order(k)">{{labels[k]}}{{field===k?(asc?' ↑':' ↓'):''}}</button></th>
      </tr></thead><tbody>
        <tr v-for="r in rows" :key="r.code"><td class="left">
          <button v-if="kind==='stocks'" @click="$emit('stock',r.code)">{{r.name}}<small>{{r.code}}</small></button>
          <b v-else>{{r.name}}</b></td>
          <td v-for="k in columns" :class="tone(k==='price'?r.change:r[k])">{{format(r[k],k)}}</td>
        </tr>
      </tbody></table></div>
      <div class="cap line" v-if="rows.length"><button class="box" :disabled="page===1" title="上一页" @click="page--"><i-c n="ChevronLeft"/></button>
        {{page}} / {{pages}}<button class="box" :disabled="page>=pages" title="下一页" @click="page++"><i-c n="ChevronRight"/></button></div>
      <p class="fund-note" v-else>没有匹配结果</p>
    </template>
  </section>`,
};

const stockFunds = {
  props: ['code', 'auto', 'daily'],
  emits: ['flows'],
  mixins: [fundCommon],
  data: () => ({ kind: 'minute', ticks: false, fundKeys }),
  watch: {
    daily(value) {
      if (value && !this.results.history?.items.length) this.request('history');
    },
    dailyFlows(result) {
      this.$emit('flows', result);
    },
    code() {
      this.serial++;
      this.results = {};
      this.loading = {};
      this.refresh();
    },
  },
  computed: {
    dailyFlows() {
      const flows = Object.fromEntries((this.results.history?.items || []).map(r => [r.time, r.main]));
      const latest = this.results.minute?.items.at(-1);
      if (latest?.main != null) flows[latest.time.slice(0, 10)] ??= latest.main;
      return flows;
    },
    rows() {
      return this.results[this.kind]?.items || [];
    },
    keys() {
      return [...fundKeys, 'net', 'inflow', 'outflow'].filter((k) => this.rows.some((r) => r[k] != null));
    },
    sums() {
      return [3, 5, 10, 20].map((days) => {
        const rows = this.rows.slice(-days);
        const value =
          rows.length === days && rows.every((r) => r.main != null)
            ? rows.reduce((total, r) => total + r.main, 0)
            : null;
        return { days, value };
      });
    },
    levels() {
      const rows = this.results.book?.items || [];
      return [...rows.filter((r) => r.side === 'ask').reverse(), ...rows.filter((r) => r.side === 'bid')];
    },
    plot() {
      const minute = this.kind === 'minute';
      return {
        animation: false,
        color: darkTheme.value
          ? ['#ff737e', '#ffbd61', '#c49aff', '#72baff', '#49dfaa']
          : ['#c22c3c', '#aa6500', '#7760bd', '#3378bd', '#007956'],
        legend: { type: 'scroll', top: 4, itemWidth: 14, itemHeight: 8 },
        tooltip: { trigger: 'axis', confine: true, renderMode: 'richText', valueFormatter: (v) => this.format(v) },
        grid: { left: 10, right: 18, top: 48, bottom: minute ? 12 : 52, containLabel: true },
        dataZoom: minute
          ? []
          : [{ type: 'slider', bottom: 6, height: 20, startValue: Math.max(0, this.rows.length - 30) }],
        xAxis: {
          type: 'category',
          boundaryGap: !minute,
          data: this.rows.map((r) => (minute ? r.time.slice(11) : r.time)),
          axisLabel: { hideOverlap: true },
        },
        yAxis: {
          type: 'value',
          axisLabel: { formatter: (v) => this.format(v) },
          splitLine: { lineStyle: { color: '#edf0f4' } },
        },
        series: this.keys.map((k) => ({
          name: this.labels[k],
          type: !minute && k === 'main' ? 'bar' : 'line',
          showSymbol: false,
          lineStyle: { width: k === 'main' ? 2 : 1.3 },
          data: this.rows.map((r) => r[k]),
        })),
      };
    },
  },
  methods: {
    refresh(force = false) {
      if (this.code) {
        this.request(this.kind, force);
        if (this.daily && this.kind !== 'history') this.request('history', force);
        this.request(this.ticks ? 'ticks' : 'book', force);
      }
    },
    choose(k) {
      this.kind = k;
      this.request(k);
    },
  },
  template: `<div class="fund-detail">
    <section>
      <div class="cap line flex"><h2>资金流向</h2>
        <div class="segments"><button :class="{on:kind==='minute'}" @click="choose('minute')">分时累计</button>
          <button :class="{on:kind==='history'}" @click="choose('history')">历史每日</button></div>
        <button class="box" title="刷新资金与盘口" :disabled="loading[kind]||loading.book" @click="refresh(true)"><i-c n="RefreshCw"/></button>
      </div>
      <div class="fund-note">{{status(kind)}}</div>
      <template v-if="rows.length">
        <div class="fund-totals"><div v-for="k in keys">{{labels[k]}}{{fundKeys.includes(k)?'净额':''}}<b :class="tone(rows.at(-1)[k])">{{format(rows.at(-1)[k],k)}}</b></div>
          <div v-if="rows.at(-1).rate!=null">主力净流入率<b :class="tone(rows.at(-1).rate)">{{format(rows.at(-1).rate,'change')}}</b></div>
        </div>
        <chart class="fund-plot" :option="plot"/>
        <div class="fund-totals" v-if="kind==='history'"><div v-for="r in sums">{{r.days}} 日主力累计<b :class="tone(r.value)">{{format(r.value)}}</b></div></div>
        <div class="fund-note">单位：元 · {{results[kind].source}}资金分类，非暗盘或明盘指标</div>
      </template>
    </section>
    <section>
      <div class="cap line flex"><div class="segments">
        <button :class="{on:!ticks}" @click="ticks=false;request('book')">五档盘口</button>
        <button :class="{on:ticks}" @click="ticks=true;request('ticks')">成交明细</button>
      </div><small>价格（元） / 数量（手）</small></div>
      <template v-if="ticks">
        <div class="fund-note">{{status('ticks')}} · 最近分笔，非逐笔委托</div>
        <div class="scroll" style="max-height:330px">
          <div v-for="r in results.ticks?.items" class="fund-book">
            <span>{{r.time}}</span><b>{{format(r.price,'price')}}</b>
            <span :class="r.side==='B'?'up':r.side==='S'?'down':''">{{r.lots}} {{r.side==='B'?'买':r.side==='S'?'卖':'中性'}}</span>
          </div>
        </div>
      </template>
      <template v-else>
      <div class="fund-note">{{status('book')}}</div>
      <div class="fund-book" v-for="r in levels" :class="{bid:r.side==='bid'&&r.level===1}">
        <span>{{r.side==='ask'?'卖':'买'}}{{r.level}}</span>
        <b :class="results.book.previous&&r.price?tone(r.price-results.book.previous):''">{{format(r.price,'price')}}</b>
        <span>{{r.lots?.toLocaleString()||'—'}}</span>
      </div>
      </template>
    </section>
  </div>`,
};
