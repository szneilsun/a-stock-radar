const tradeLab = {
  props: ['mode', 'strategies', 'watchlist'],
  emits: ['switch', 'stock'],
  data: () => ({
    days: [],
    job: {},
    error: '',
    busy: false,
    account: null,
    result: null,
    previous: null,
    start: '',
    end: '',
    scope: 'all',
    code: '',
    strategy: 'liquid',
    local: true,
    slots: 5,
    interval: 3,
    costs: { capital: 100000, commission: 2.5, tax: 5, slip: 5 },
    fields: { capital: '初始资金（元）', commission: '佣金（万分）', tax: '卖出印花税（万分）', slip: '滑点（基点）' },
    rules: { liquid: '成交额前列', strong: '当日涨幅前列', weak: '当日跌幅前列' },
    order: { code: '', qty: 100, side: 'buy' },
    queue: [],
    creating: false,
  }),
  computed: {
    ready() {
      return this.days.filter((d) => d.n);
    },
    paper() {
      return this.mode === 'paper';
    },
    report() {
      return this.paper ? this.account : this.result;
    },
    latest() {
      return this.report?.curve.at(-1);
    },
    nextDay() {
      return this.days.find((r) => r.day > this.account?.day)?.day;
    },
    chart() {
      const series = [
        ['组合收益', darkTheme.value ? '#57dfbf' : '#087b6a', this.report.curve.map((r) => r.pct)],
        ['沪深300', darkTheme.value ? '#b7c5df' : '#627599', this.report.curve.map((r) => r.benchmark)],
      ];
      if (!this.paper && this.previous) series.push(['上次回测', '#ce852b', this.previous.curve.map((r) => r.pct)]);
      return {
        animation: false,
        tooltip: { ...tooltip, trigger: 'axis', valueFormatter: (n) => num(n, '%') },
        legend: { top: 4 },
        grid: { top: 48, left: 65, right: 26, bottom: 30 },
        xAxis: { type: 'category', data: this.report.curve.map((r) => r.day.slice(2)), boundaryGap: false },
        yAxis: { type: 'value', axisLabel: { formatter: '{value}%' }, splitLine: { lineStyle: { color: '#edf0f4' } } },
        series: series.map(([name, color, data]) => ({
          name,
          color,
          data,
          type: 'line',
          showSymbol: data.length < 20,
        })),
      };
    },
  },
  watch: {
    mode() {
      this.error = '';
      this.status();
    },
  },
  mounted() {
    this.status();
  },
  beforeUnmount() {
    this.closed = true;
    clearTimeout(this.timer);
  },
  methods: {
    num: (v, s) => num(v, s),
    pct: (v) => pct(v),
    tone: (v) => tone(v),
    async status() {
      const request = (this.request = Symbol());
      clearTimeout(this.timer);
      try {
        const data = await api('lab');
        if (this.request !== request || this.closed) return;
        this.days = data.days;
        this.job = data.job;
        this.account = data.account;
        if (!this.start)
          this.start = this.ready[0]?.day || new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
        if (!this.end) this.end = this.ready.at(-1)?.day || today();
        if (this.job.running) this.timer = setTimeout(() => this.status(), 2000);
      } catch (e) {
        this.error = e.message;
      }
    },
    async submit(action) {
      if (this.busy) return;
      this.error = '';
      try {
        this.busy = true;
        const p = { action, start: this.start, end: this.end, ...this.costs };
        if (action === 'run') {
          p.strategy = this.strategy;
          p.local = this.local && !!this.strategies[this.strategy];
          p.slots = this.slots;
          p.interval = this.interval;
          p.codes =
            this.scope === 'all'
              ? []
              : this.scope === 'watch'
                ? this.watchlist
                : this.code.split(/[,，\s]+/).filter(Boolean);
          if (this.scope !== 'all' && !p.codes.length) throw Error('股票范围为空');
        }
        if (action === 'step') Object.assign(p, { orders: this.queue, day: this.account.day, id: this.account.id });
        const r = await api('lab', p);
        if (action === 'run') {
          this.previous =
            this.result?.curve.map((x) => x.day).join() === r.curve.map((x) => x.day).join() ? this.result : null;
          r.label =
            (p.local?'本地公式 · 待核验 · ':'') +
            (this.rules[p.strategy] || this.strategies[p.strategy]) +
            ' · ' +
            p.slots +
            ' 个仓位 · ' +
            p.interval +
            ' 日调仓';
          this.result = r;
        } else {
          if (this.paper) {
            this.account = r;
            this.queue = [];
            this.creating = false;
          }
          await this.status();
        }
      } catch (e) {
        this.error = e.message;
      } finally {
        this.busy = false;
      }
    },
    addOrder() {
      this.queue.push({ ...this.order });
      this.order.code = '';
    },
  },
  template: `
  <div class="lab">
    <section v-if="mode==='archive'" class="back">
      <div class="line flex"><h2>沪深全市场日线</h2><small>通达信盘后包 · 原始价格 · {{ready.length}} 个交易日</small></div>
      <form class="line flex" @submit.prevent="submit('sync')">
        <label>开始日期<input type="date" required v-model="start"></label>
        <label>结束日期<input type="date" required v-model="end"></label>
        <button class="primary" :disabled="busy||job.running"><i-c n="Download"></i-c>同步缺失日期</button>
        <button type="button" class="box" v-if="job.running" :disabled="busy||job.stop" @click="submit('stop')">停止</button>
      </form>
      <p>每个交易日下载约 3 MB，每批最多一年。以沪深 300 交易日核对完整性，未发布或失败的日期可重试。</p>
      <p v-if="job.total!=null">{{job.running?'同步中':job.stop?'已停止':'已结束'}} {{job.done}} / {{job.total}} {{job.current}}</p>
      <div v-if="job.error||job.failed?.length" class="warning">{{job.error||job.failed.join('，')}}</div>
      <div class="scroll"><table><thead><tr><th>交易日</th><th>有效股票</th><th>沪深 300 收盘</th></tr></thead>
        <tbody><tr v-for="d in days.slice().reverse()"><td>{{d.day}}</td><td>{{d.n||'待补齐'}}</td><td>{{num(d.benchmark)}}</td></tr></tbody>
      </table></div>
    </section>
    <section v-else-if="!paper||creating||!account" class="back">
      <div class="line flex"><h2>{{paper?'新建模拟账户':'组合设置'}}</h2>
        <button class="push" @click="$emit('switch','archive')">历史库 {{ready.length}} 日<i-c n="ChevronRight"></i-c></button>
      </div>
      <form @submit.prevent="submit(paper?'create':'run')">
        <div class="line flex">
          <template v-if="!paper">
            <label>收盘选股<select v-model="strategy">
              <option v-for="(n,k) in rules" :value="k">{{n}}</option>
              <optgroup label="收盘指标"><option v-for="(n,k) in strategies" :value="k">{{n}}</option></optgroup>
            </select></label>
            <label v-if="strategies[strategy]">指标来源<select v-model="local">
              <option :value="true">本地公式 · 待核验</option><option :value="false">导入指标</option>
            </select></label>
            <small v-if="strategies[strategy]&&local">限自选或指定股票，最多 80 只</small>
            <label>范围<select v-model="scope"><option value="all">沪深全市场</option><option value="watch">我的自选</option><option value="codes">指定股票</option></select></label>
            <label v-if="scope==='codes'">股票代码<input required placeholder="逗号分隔" v-model="code"></label>
            <label>持仓上限<input required type="number" min="1" max="30" v-model.number="slots"></label>
            <label>调仓间隔（日）<input required type="number" min="1" max="60" v-model.number="interval"></label>
          </template>
          <label>{{paper?'起始收盘日':'开始日期'}}<input type="date" required v-model="start"></label>
          <label v-if="!paper">结束日期<input type="date" required v-model="end"></label>
        </div>
        <div class="line flex">
          <label v-for="(label,k) in fields">{{label}}<input type="number" step="any" min="0" required v-model.number="costs[k]"></label>
          <button class="primary" :disabled="busy||!ready.length"><i-c n="Play"></i-c>{{busy?'处理中':paper?'建立账户':'运行组合回测'}}</button>
          <button class="box" type="button" v-if="creating&&account" @click="creating=false">取消</button>
        </div>
      </form>
      <p v-if="!ready.length">尚无可用日线，请先同步历史库。</p>
      <p>仅模拟 · 收盘选股，次日开盘撮合，T+1，买入不含 ST，整百股，科创板买入至少 200 股。佣金最低 5 元，涨停不买、跌停不卖。未处理分红送转、特殊涨跌幅和撮合深度，期末持仓按收盘价计。</p>
    </section>
    <section v-else class="back">
      <div class="line flex"><h2>模拟账户 #{{account.id}}</h2><small>历史回放 · {{account.day}} 收盘 · 仅本地</small>
        <button class="push box" @click="creating=true">新建账户</button>
      </div>
      <form class="line flex" @submit.prevent="addOrder">
        <label>方向<select v-model="order.side"><option value="buy">买入</option><option value="sell">卖出</option></select></label>
        <label>股票代码<input v-model.trim="order.code" required pattern="(60|68|00|30)[0-9]{4}" maxlength="6"></label>
        <label>股数<input type="number" min="100" step="100" v-model.number="order.qty" required></label>
        <button class="box" :disabled="busy||!nextDay">加入委托</button>
        <button type="button" class="primary push" @click="submit('step')" :disabled="busy||!nextDay">推进到 {{nextDay||'最后交易日'}}</button>
      </form>
      <div class="line flex tags" v-if="queue.length"><button v-for="(r,i) in queue" @click="queue.splice(i,1)" :disabled="busy" title="撤销委托">{{r.side==='buy'?'买':'卖'}} {{r.code}} × {{r.qty}} <i-c n="X"></i-c></button></div>
      <p>{{nextDay?'下一交易日开盘按委托顺序模拟撮合。未提交委托仅在当前页面保留。':'已到历史末日，请同步更多日线。'}} 佣金 {{num(account.commission*10000)}} ‱ · 印花税 {{num(account.tax*10000)}} ‱ · 滑点 {{num(account.slip*10000)}} 基点</p>
    </section>
    <div class="warning" v-if="error">{{error}}</div>
    <section v-if="report&&mode!=='archive'&&!creating" class="lab-results">
      <div class="line cap flex"><h2>{{report.label||'模拟账户净值'}}</h2><small>{{report.curve[0].day}} 至 {{report.day}}</small>
        <small v-if="previous&&!paper">上次：{{previous.label}}</small>
      </div>
      <div class="pulse-grid">
        <div v-for="[label,v] in [['总资产',num(report.nav)],['可用现金',num(report.cash)],['累计收益',pct(latest.pct)],['沪深300',pct(latest.benchmark)],['最大回撤',num(report.drawdown,'%')],['年化夏普',num(report.sharpe)],['卖出胜率',num(report.winRate,'%')],['税费合计',num(report.fees)]]">{{label}}<strong>{{v}}</strong></div>
      </div>
      <chart class="lab-chart" :option="chart"></chart>
      <div class="cap line"><h2>持仓</h2><small>{{Object.keys(report.positions).length}} 只</small></div>
      <div class="scroll" v-if="Object.keys(report.positions).length"><table><thead><tr><th>股票</th><th>股数</th><th>含费成本</th><th>最新收盘</th><th>市值</th><th>浮动盈亏</th></tr></thead>
        <tbody><tr v-for="r in report.positions" @click="$emit('stock',r.code)"><td>{{r.name}} {{r.code}}</td><td>{{r.qty}}</td><td>{{num(r.cost/r.qty)}}</td><td>{{num(r.last)}}</td><td>{{num(r.value)}}</td><td :class="tone(r.profit)">{{num(r.profit)}}</td></tr></tbody></table></div>
      <div class="cap line"><h2>委托记录</h2><small>卖出 {{report.trades}} 笔 · 未成交 {{report.blocked}} 笔</small></div>
      <div class="scroll"><table><thead><tr><th>交易日</th><th>股票</th><th>方向</th><th>状态</th><th>成交价</th><th>成交股数</th><th>税费</th><th>已实现盈亏</th></tr></thead>
        <tbody><tr v-for="r in report.orders.slice().reverse()" @click="$emit('stock',r.code)">
          <td>{{r.day}}</td><td>{{r.name}} {{r.code}}</td><td>{{r.side==='buy'?'买入':'卖出'}}</td><td>{{r.status}}</td><td>{{num(r.price)}}</td><td>{{r.qty}}</td><td>{{num(r.fee)}}</td><td :class="tone(r.profit)">{{num(r.profit)}}</td>
        </tr></tbody></table></div>
    </section>
  </div>`,
};
