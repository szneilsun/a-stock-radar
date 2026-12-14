const f10Columns = {
  counts: {
    END_DATE: '截止日',
    HOLDER_NUM: '股东户数',
    HOLDER_NUM_CHANGE: '较上期增减（户）',
    HOLDER_NUM_RATIO: '变化率',
    AVG_HOLD_NUM: '户均持股（股）',
    HOLD_NOTICE_DATE: '公告日',
  },
  unlock: {
    FREE_DATE: '解禁日',
    FREE_SHARES_TYPE: '股份类型',
    ABLE_FREE_SHARES: '可解禁（万股）',
    CURRENT_FREE_SHARES: '实际解禁（万股）',
    TOTAL_RATIO: '占总股本',
  },
  dividend: {
    REPORT_DATE: '报告期',
    IMPL_PLAN_PROFILE: '分配方案',
    ASSIGN_PROGRESS: '进度',
    EQUITY_RECORD_DATE: '股权登记日',
    EX_DIVIDEND_DATE: '除权除息日',
  },
  survey: {
    RECEIVE_START_DATE: '调研日',
    RECEIVE_WAY_EXPLAIN: '方式',
    RECEIVE_OBJECT: '接待对象',
    RECEIVE_PLACE: '地点',
    NOTICE_DATE: '公告日',
  },
  changes: {
    END_DATE: '截止日',
    HOLDER_NAME: '股东',
    DIRECTION: '方向',
    CHANGE_NUM: '变动（万股）',
    TRADE_AVERAGE_PRICE: '均价（元）',
    NOTICE_DATE: '公告日',
  },
  buyback: {
    UPDATEDATE: '更新日',
    REPURSTARTDATE: '开始日',
    REPURAMOUNTLIMIT: '金额上限（元）',
    REPURNUM: '已回购（股）',
    REPURAMOUNT: '已回购金额（元）',
    FINISHDATE: '完成日',
  },
  margin: {
    DATE: '交易日',
    RZYE: '融资余额（元）',
    RZMRE: '融资买入（元）',
    RZCHE: '融资偿还（元）',
    RZJME: '融资净买入（元）',
    RQYE: '融券余额（元）',
    RZRQYE: '两融余额（元）',
  },
  block: {
    TRADE_DATE: '交易日',
    DEAL_PRICE: '成交价（元）',
    DEAL_VOLUME: '成交量（股）',
    DEAL_AMT: '成交额（元）',
    BUYER_NAME: '买方营业部',
    SELLER_NAME: '卖方营业部',
  },
  notices: { notice_date: '公告日', title: '公告标题' },
};

const stockF10 = {
  props: ['stock', 'code', 'concepts'],
  emits: ['back', 'concept'],
  data: () => ({
    tab: 'profile',
    kind: '2',
    results: {},
    busy: {},
    errors: {},
    tabs: {
      profile: '公司概况',
      business: '主营构成',
      finance: '财务指标',
      holders: '十大股东',
      counts: '股东人数',
      unlock: '限售解禁',
      dividend: '分红送转',
      survey: '机构调研',
      changes: '增减持',
      buyback: '回购',
      notices: '公告',
      margin: '融资融券',
      block: '大宗交易',
    },
    types: { 1: '行业', 2: '产品', 3: '地区' },
    fields: {
      TRADE_MARKETT: '上市市场',
      LISTING_DATE: '上市日期',
      FOUND_DATE: '成立日期',
      BOARD_NAME_LEVEL: '所属行业',
      CHAIRMAN: '董事长',
      LEGAL_PERSON: '法定代表人',
      PRESIDENT: '总经理',
      SECRETARY: '董秘',
      ACTUAL_HOLDER: '实际控制人',
      REG_CAPITAL: '注册资本',
      EMP_NUM: '员工人数',
      ORG_WEB: '公司网站',
      ORG_TEL: '联系电话',
      ORG_EMAIL: '电子邮箱',
      REG_ADDRESS: '注册地址',
    },
    metrics: {
      TOTAL_OPERATE_INCOME: '营业收入',
      YSTZ: '营收同比',
      PARENT_NETPROFIT: '归母净利润',
      SJLTZ: '净利润同比',
      BASIC_EPS: '每股收益',
      BPS: '每股净资产',
      WEIGHTAVG_ROE: '加权 ROE',
      XSMLL: '毛利率',
      MGJYXJJE: '每股经营现金流',
    },
  }),
  computed: {
    company() {
      return this.results.profile?.items[0] || {};
    },
    current() {
      return this.results[this.tab];
    },
    columns() {
      return f10Columns[this.tab];
    },
    rows() {
      return this.current?.items || [];
    },
    latest() {
      return this.results.finance?.items[0];
    },
    source() {
      return (
        'https://www.cls.cn/stock?code=' +
        (this.code.startsWith('920') ? 'bj' : this.code.startsWith('6') ? 'sh' : 'sz') +
        this.code
      );
    },
    parts() {
      return this.rows.filter((r) => String(r.MAINOP_TYPE) === this.kind);
    },
  },
  mounted() {
    this.load('profile');
    this.load('finance');
  },
  watch: {
    tab(k) {
      this.load(k);
    },
  },
  methods: {
    async load(k, force = false) {
      if (this.busy[k] || (!force && this.results[k])) return;
      this.busy[k] = true;
      this.errors[k] = '';
      try {
        const result = await api(`f10?code=${this.code}&section=${k}${force ? '&refresh=1' : ''}`);
        this.results[k] = result;
        if (k === 'business' && result.items.length && !result.items.some((r) => String(r.MAINOP_TYPE) === this.kind))
          this.kind = String(result.items[0].MAINOP_TYPE);
      } catch (e) {
        this.errors[k] = e.message;
      } finally {
        this.busy[k] = false;
      }
    },
    cell(k, v) {
      if (v == null || v === '') return '—';
      if (k.toUpperCase().endsWith('DATE')) return v.slice(0, 10);
      if (k === 'TOTAL_RATIO') return (100 * v).toFixed(4) + '%';
      if (k === 'HOLDER_NUM_RATIO') return pct(v);
      if (
        ['RZYE', 'RZMRE', 'RZCHE', 'RZJME', 'RQYE', 'RZRQYE', 'DEAL_AMT', 'REPURAMOUNTLIMIT', 'REPURAMOUNT'].includes(k)
      )
        return money(v);
      return v.toLocaleString('zh-CN', { maximumFractionDigits: 4 });
    },
    textColumn: (k) =>
      [
        'title',
        'HOLDER_NAME',
        'IMPL_PLAN_PROFILE',
        'RECEIVE_OBJECT',
        'RECEIVE_PLACE',
        'BUYER_NAME',
        'SELLER_NAME',
        'FREE_SHARES_TYPE',
      ].includes(k),
    display(k, v) {
      if (v == null || v === '') return '—';
      if (k.endsWith('_DATE')) return v.slice(0, 10);
      if (k === 'REG_CAPITAL') return v.toLocaleString('zh-CN') + ' 万元';
      if (k === 'EMP_NUM') return v.toLocaleString('zh-CN') + ' 人';
      return v;
    },
    metric(k, v) {
      if (v == null) return '—';
      if (['YSTZ', 'SJLTZ'].includes(k)) return pct(v);
      if (['WEIGHTAVG_ROE', 'XSMLL'].includes(k)) return num(v, '%');
      if (['TOTAL_OPERATE_INCOME', 'PARENT_NETPROFIT'].includes(k)) return money(v) + '元';
      return num(v, '元');
    },
    ratio: (v) => (v == null ? '—' : num(v * 100, '%')),
    money: (v) => money(v),
    num: (v, s) => num(v, s),
    tone: (v) => tone(v),
  },
  template: `
  <main class="wrap f10">
    <div class="line stock-nav">
      <button @click="$emit('back')"><i-c n="ChevronLeft"></i-c>返回个股详情</button> / 简况 F10
      <a class="push" :href="source" target="_blank" rel="noopener">财联社原页<i-c n="ArrowUpRight" :s="15"></i-c></a>
    </div>
    <section class="profile">
      <div class="line flex"><h1>{{stock.name||company.SECURITY_NAME_ABBR||code}}</h1><small>{{code}}</small>
        <span>{{company.ORG_NAME}}</span>
        <small class="push" v-if="latest">{{latest.DATATYPE}} · 累计</small>
      </div>
      <div class="f10-figures" v-if="latest">
        <div v-for="k in Object.keys(metrics).slice(0,6)"><small>{{metrics[k]}}</small>
          <b :class="['YSTZ','SJLTZ'].includes(k)?tone(latest[k]):''">{{metric(k,latest[k])}}</b>
        </div>
      </div>
    </section>
    <section class="f10-content">
      <div class="f10-tabs">
        <button v-for="(name,k) in tabs" :class="{active:k===tab}" @click="tab=k">{{name}}</button>
        <button class="push" :disabled="busy[tab]" @click="load(tab,true)" title="刷新本栏"><i-c n="RefreshCw" :class="{spin:busy[tab]}"></i-c></button>
      </div>
      <div class="cap line" v-if="errors[tab]||current?.stale||!current">
        {{errors[tab]||(current?.stale?'更新失败，显示缓存资料':'正在读取资料…')}}
      </div>
      <template v-if="current">
        <div v-if="!rows.length" class="cap">本栏暂无公开记录</div>
        <div v-else-if="columns" class="scroll">
          <table class="f10-events">
            <thead><tr><th v-for="(label,k) in columns" :class="{left:textColumn(k)}">{{label}}</th></tr></thead>
            <tbody><tr v-for="r in rows">
              <td v-for="(_,k) in columns" :class="{left:textColumn(k)}">
                <a v-if="k==='title'" :href="r.url" target="_blank" rel="noopener">{{r.title}}</a>
                <span v-else :class="['HOLDER_NUM_CHANGE','HOLDER_NUM_RATIO','RZJME'].includes(k)?tone(r[k]):''">{{cell(k,r[k])}}</span>
              </td>
            </tr></tbody>
          </table>
        </div>
        <div v-else-if="tab==='profile'" class="f10-profile">
          <h2>主营业务</h2><p>{{company.MAIN_BUSINESS||'暂无披露'}}</p>
          <div class="tags" v-if="concepts.length"><button v-for="name in concepts" @click="$emit('concept',name)">{{name}}</button></div>
          <dl><div v-for="(label,k) in fields"><dt>{{label}}</dt><dd>{{display(k,company[k])}}</dd></div></dl>
          <h2>公司简介</h2><p>{{company.ORG_PROFILE||'暂无披露'}}</p>
          <details v-if="company.BUSINESS_SCOPE"><summary>经营范围</summary><p>{{company.BUSINESS_SCOPE}}</p></details>
        </div>
        <template v-else-if="tab==='business'">
          <div class="line cap flex"><div class="segments">
            <button v-for="(label,k) in types" :class="{on:kind===k}" :disabled="!rows.some(r=>String(r.MAINOP_TYPE)===k)" @click="kind=k">{{label}}</button>
          </div><small>{{rows[0].REPORT_DATE.slice(0,10)}}</small></div>
          <div class="scroll"><table><thead><tr><th class="left">{{types[kind]}}</th><th>收入</th><th>收入占比</th><th>毛利率</th></tr></thead>
            <tbody><tr v-for="r in parts"><td class="left">{{r.ITEM_NAME}}</td><td>{{money(r.MAIN_BUSINESS_INCOME)}}</td>
              <td><meter v-if="r.MBI_RATIO!=null" min="0" max="1" :value="r.MBI_RATIO"></meter>{{ratio(r.MBI_RATIO)}}</td>
              <td>{{ratio(r.GROSS_RPOFIT_RATIO)}}</td></tr></tbody>
          </table></div>
        </template>
        <div class="scroll" v-else-if="tab==='finance'">
          <table><thead><tr><th class="left">报告期（累计）</th><th v-for="name in metrics">{{name}}</th><th>公告日期</th></tr></thead>
            <tbody><tr v-for="r in rows"><td class="left">{{r.DATATYPE||r.REPORTDATE.slice(0,10)}}</td>
              <td v-for="(_,k) in metrics" :class="['YSTZ','SJLTZ'].includes(k)?tone(r[k]):''">{{metric(k,r[k])}}</td>
              <td>{{display('NOTICE_DATE',r.NOTICE_DATE)}}</td></tr></tbody>
          </table>
        </div>
        <template v-else>
          <div class="cap line flex"><b>截至 {{rows[0].END_DATE.slice(0,10)}}</b><small>总股本 {{money(rows[0].TOTAL_SHARES_NUM)}} 股</small></div>
          <div class="scroll"><table><thead><tr><th>排名</th><th class="left">股东名称</th><th>持股数（股）</th><th>持股比例</th><th>较上期变化（股）</th></tr></thead>
            <tbody><tr v-for="r in rows"><td>{{r.HOLDER_RANK}}</td><td class="left">{{r.HOLDER_NAME}}</td>
              <td>{{r.HOLD_NUM?.toLocaleString('zh-CN')??'—'}}</td><td>{{num(r.HOLD_NUM_RATIO,'%')}}</td><td>{{r.HOLD_NUM_CHANGE??'—'}}</td></tr></tbody>
          </table></div>
        </template>
      </template>
    </section>
    <footer>东方财富公开资料 · {{columns?'按日期倒序，最多 30 条':'最新披露口径'}} <span v-if="current">· 本栏获取于 {{current.at}}</span></footer>
  </main>`,
};

function estimateChips(bars) {
  const days = (bars || []).slice(-250),
    last = days.at(-1);
  if (!Number.isFinite(last?.close) || last.close <= 0) return null;
  const close = Math.round(last.close * 100),
    lots = [];
  let total = 0,
    cost = 0;
  days.forEach(({ low, high, volume }, i) => {
    if (![low, high, volume].every(Number.isFinite) || low <= 0 || high < low || volume <= 0) return;
    const a = Math.round(low * 100),
      b = Math.round(high * 100);
    const weight = volume * 2 ** ((i + 1 - days.length) / 60);
    lots.push({ a, b, unit: weight / (b - a + 1) });
    total += weight;
    cost += (weight * (a + b)) / 2;
  });
  if (!total) return null;
  // Cumulative volume through a cent tick, independent of the display bins.
  const through = (p) => lots.reduce((s, { a, b, unit }) => s + Math.max(0, Math.min(p, b) - a + 1) * unit, 0) / total;
  const min = Math.min(...lots.map((l) => l.a)),
    max = Math.max(...lots.map((l) => l.b));
  function quantile(q) {
    let lo = min,
      hi = max;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (through(mid) >= q) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
  const low = quantile(0.15),
    high = quantile(0.85);
  const step = Math.ceil((max - min + 1) / 80),
    bins = [];
  for (let a = min; a <= max; a += step) {
    const b = Math.min(max, a + step - 1),
      before = through(a - 1),
      after = through(b);
    const profit = through(Math.min(b, Math.max(a - 1, close - 1)));
    const price = (p) => (p / 100).toFixed(2);
    bins.push({
      label: price(Math.round((a + b) / 2)),
      range: a === b ? price(a) : price(a) + ' ~ ' + price(b),
      win: 100 * Math.max(0, profit - before),
      rest: 100 * Math.max(0, after - profit),
    });
  }
  return {
    bins,
    date: last.date,
    count: lots.length,
    close: close / 100,
    avg: cost / total / 100,
    profit: 100 * through(close - 1),
    low: low / 100,
    high: high / 100,
    concentration: (100 * (high - low)) / (high + low),
  };
}

const chipPanel = {
  props: ['bars', 'code'],
  computed: {
    model() {
      return estimateChips(this.bars);
    },
    dark: () => darkTheme.value,
  },
  watch: {
    model: {
      flush: 'post',
      handler() {
        this.draw();
      },
    },
    dark: 'draw',
  },
  mounted() {
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(this.$refs.plot);
    this.draw();
  },
  beforeUnmount() {
    this.observer.disconnect();
    echarts.getInstanceByDom(this.$refs.plot)?.dispose();
  },
  methods: {
    num: (v, s) => num(v, s),
    draw() {
      const el = this.$refs.plot;
      if (!el?.clientWidth || !this.model) return;
      const chart = echarts.getInstanceByDom(el) || echarts.init(el);
      chart.resize();
      const { bins } = this.model;
      chart.setOption(
        chartAppearance({
          animation: false,
          grid: { left: 8, right: 24, top: 12, bottom: 6, containLabel: true },
          tooltip: {
            trigger: 'axis',
            confine: true,
            renderMode: 'richText',
            formatter: (items) => {
              const b = bins[items[0].dataIndex];
              return b.range + ' 元\n获利 ' + num(b.win, '%') + '  未获利 ' + num(b.rest, '%');
            },
          },
          xAxis: {
            type: 'value',
            splitNumber: 3,
            axisLabel: { formatter: '{value}%' },
            splitLine: { lineStyle: { color: '#edf1f6' } },
          },
          yAxis: {
            type: 'category',
            data: bins.map((b) => b.label),
            axisTick: { show: false },
            axisLabel: { interval: Math.max(0, Math.ceil(bins.length / 9) - 1) },
          },
          series: ['win', 'rest'].map((key, i) => ({
            type: 'bar',
            stack: 'chips',
            barMaxWidth: 18,
            itemStyle: { color: i ? '#079b79' : '#e74850' },
            data: bins.map((b) => b[key]),
          })),
        }),
        true,
      );
    },
  },
  template: `
    <section class="chip-panel">
      <div class="line flex"><h2>筹码分布 · 估算</h2><small v-if="model">{{code}} · {{model.date}} 收盘 {{num(model.close)}} 元</small></div>
      <div v-if="model" class="chip-stats">
        <div><small>获利比例</small><b>{{num(model.profit,'%')}}</b></div>
        <div><small>平均成本（元）</small><b>{{num(model.avg)}}</b></div>
        <div><small>70% 成本区间（元）</small><b>{{num(model.low)}} ~ {{num(model.high)}}</b></div>
        <div><small>70% 集中度</small><b>{{num(model.concentration,'%')}}</b></div>
      </div>
      <div v-show="model" ref="plot" class="chip-plot" role="img" aria-label="各成本价位的估算筹码占比"></div>
      <small v-if="model"><span class="up">红：低于收盘价</span> · <span class="down">绿：持平或高于收盘价</span>。近 250 根日线内有效 {{model.count}} 根，沿用日线复权口径。成交量在当日高低价间按分均摊，权重每 60 根减半。集中度为区间上下限之差除以两者之和，越小越集中。未计实际换手与持仓，仅为成交量估算。</small>
      <small v-else>暂无有效日线成交量，无法估算。</small>
    </section>`,
};
