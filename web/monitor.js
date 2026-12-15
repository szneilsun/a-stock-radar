const monitorDesk = {
  props: ['market', 'watchlist', 'auto'],
  emits: ['stock', 'saved', 'refresh'],
  data: () => ({
    tabs: { scan: '资金背离', events: '提醒记录', settings: '预警设置', samples: '指标校准' },
    tab: 'scan', state: null, draft: null, busy: false, error: '', notice: '',
    filter: '', source: '', category: '', favorites: false, limit: 100,
    categories: ['价跌资金流入', '价涨资金流出', '横盘连续流入'],
    params: { move: '5 分钟涨跌幅 (%)', multiple: '量比 (倍)', peers: '板块拉升家数',
      strong: '活跃度强势线', bull: '活跃度大牛线', cooldown: '同股同规则间隔 (分钟)' },
    metrics: { dark: '当日暗盘', dark3: '3 日暗盘', dark5: '5 日暗盘', activity: '机构活跃度', power: '资金威力值' },
    metric: 'dark', day: '', report: null, sampleBusy: false, sampleError: '',
  }),
  computed: {
    status() {
      if (!this.state) return '连接中';
      if (!this.state.config.enabled) return '后台未开启';
      if (this.state.config.scope === 'watch' && !this.state.config.codes.length) return '自选股为空';
      if (this.market.trading == null) return '等待行情';
      if (!this.market.trading) return '后台待机 · ' + (this.market.calendar?.phase || '等待开盘');
      if (this.market.delay > 60 || this.market.lastCheck?.reason) return '行情异常';
      return this.state.size ? `监测中 · ${this.state.size} 只` : '等待有效行情';
    },
    visible() {
      const favorites = new Set(this.watchlist);
      const scan = this.tab === 'scan';
      const rows = scan ? this.market.stocks : this.state?.events;
      const filtered = (rows || []).filter(r => {
        if (scan && !r.divergence) return false;
        if (this.favorites && !favorites.has(r.code)) return false;
        if (this.category && this.category !== (scan ? r.divergence : r.rule)) return false;
        if (this.source && (r.dark_source === this.state?.localSource ? 'local' : 'import') !== this.source) return false;
        return stockMatch(r, this.filter, r.sector, r.detail);
      });
      return scan ? filtered.sort((a, b) => Math.abs(b.dark) - Math.abs(a.dark)) : filtered;
    },
    comparisons() {
      return (this.report?.records || []).filter(({reference: r}) =>
        r[this.metric] != null && (!this.day || r.date === this.day) && r.code.includes(this.filter)
      ).map(({reference: r, local, baseline}) => {
        const a = r[this.metric], b = local[this.metric];
        return { r, a, b, original: baseline?.[this.metric], diff: Number.isFinite(b) ? b - a : null };
      });
    },
    stats() {
      const matched = this.comparisons.filter(s => s.diff != null);
      const count = matched.length;
      const same = matched.filter(s => Math.sign(s.a) === Math.sign(s.b)).length;
      const comparable = matched.filter(s => Number.isFinite(s.original));
      const baseline = comparable.reduce((v,s) => v + Math.abs(s.original - s.a), 0);
      const current = comparable.reduce((v,s) => v + Math.abs(s.diff), 0);
      return { count, same: count ? num(same * 100 / count, '%') : '—',
        reduction: baseline ? num((baseline - current) * 100 / baseline, '%') : null,
        mae: count ? num(matched.reduce((v, s) => v + Math.abs(s.diff), 0) / count) : '—' };
    },
  },
  mounted() {
    this.load();
    this.timer = marketTimer(() => {
      if (this.auto && this.tab !== 'samples') this.load();
    });
  },
  beforeUnmount() { clearInterval(this.timer); },
  methods: {
    num: x => num(x), pct: x => pct(x), money: x => money(x), tone: x => tone(x),
    change(tab) {
      this.tab = tab;
      this.category = this.filter = this.source = this.notice = '';
      this.limit = 100;
      if (tab === 'samples') this.samples();
      else this.load();
    },
    async load(save = false) {
      if (this.busy) return;
      this.busy = true;
      this.error = '';
      try {
        if (save) {
          await api('monitor', { ...this.draft, codes: this.watchlist });
          this.$emit('saved');
          this.notice = '设置已保存';
        }
        this.state = await api('monitor');
        if (!this.draft || save) this.draft = JSON.parse(JSON.stringify(this.state.config));
      } catch (e) { this.error = e.message; }
      finally { this.busy = false; }
    },
    async samples(body) {
      if (this.sampleBusy) return;
      this.sampleBusy = true;
      this.sampleError = '';
      try {
        this.report = await api('calibration', body);
        if (body?.rows) {
          this.day = this.filter = '';
          this.metric = this.report.fields.find(k => body.rows.some(r => r[k] != null));
        }
      } catch (e) { this.sampleError = e.message; }
      finally { this.sampleBusy = false; }
    },
    async upload(event) {
      const file = event.target.files[0];
      if (!file) return;
      event.target.value = '';
      try {
        const data = JSON.parse(await file.text());
        await this.samples({ rows: Array.isArray(data) ? data : data?.rows });
      } catch { this.sampleError = '无法读取文件，请检查 JSON 格式'; }
    },
    remove(r) {
      if (confirm('删除 ' + r.code + ' 在 ' + r.date + ' ' + r.time + ' 的全部参考指标？'))
        this.samples({remove: [r.date, r.time, r.code]});
    },
    templateFile() {
      const fields = ['code', 'date', 'time', ...Object.keys(this.metrics), 'open', 'high', 'low', 'close', 'prev', 'amount'];
      const row = Object.fromEntries(fields.map(k => [k, null]));
      row.time = '15:00:00';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify([row], null, 2)], { type: 'application/json' }));
      link.download = '指标校准模板.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  },
  template: `<main class="wrap monitor">
    <div class="title line flex">
      <h1>智能盯盘</h1>
      <span class="status" :class="{live:status.startsWith('监测中')}"><b></b>{{status}}</span>
      <small v-if="state?.at">最近扫描 {{state.at}}</small>
      <button class="box push" title="刷新行情与提醒" :disabled="busy||sampleBusy"
        @click="tab==='samples'?samples():($emit('refresh'),load())"><i-c n="RefreshCw" :class="{spin:busy||sampleBusy}"></i-c>刷新</button>
    </div>
    <div v-if="error||state?.error" class="warning" role="alert">{{error||state.error}}</div>
    <div v-if="market.lastCheck?.reason||market.delay>60||market.feeds?.quotes?.status==='更新失败'" class="warning">
      {{market.lastCheck?.reason|| (market.delay>60?'行情延迟超过 60 秒':'行情同步失败')}}，当前显示最近有效快照。
    </div>
    <section>
      <div class="cap line flex">
        <div class="segments"><button v-for="(label,k) in tabs" :class="{on:tab===k}" @click="change(k)">{{label}}</button></div>
        <template v-if="tab==='scan'||tab==='events'">
          <select v-model="category" aria-label="筛选信号">
            <option value="">全部信号</option>
            <template v-if="tab==='scan'"><option v-for="label in categories">{{label}}</option></template>
            <template v-else><option v-for="(label,k) in state?.rules" :value="k">{{label}}</option></template>
          </select>
          <select v-if="tab==='scan'" v-model="source" aria-label="指标来源">
            <option value="">全部来源</option><option value="import">外部导入</option><option value="local">本地公式</option>
          </select>
          <input type="search" placeholder="名称、代码或拼音" v-model.trim="filter">
          <label class="auto"><input type="checkbox" v-model="favorites"><span></span>仅自选</label>
        </template>
      </div>
      <template v-if="tab==='scan'||tab==='events'">
        <div class="monitor-meta line flex">
          <b>{{visible.length}} 条</b>
          <template v-if="tab==='scan'">{{market.asof||'暂无行情'}} · 按当日暗盘绝对值排序
            <span class="monitor-note">本地公式待核验，不代表同花顺原值</span>
          </template>
          <template v-else>最近 500 条 · {{state?.config.scope==='all'?'沪深全市场':'自选股'}} · {{state?.config.local?'含本地公式':'不含本地公式'}}</template>
        </div>
        <div class="monitor-scroll" :key="tab" v-if="visible.length">
          <table><thead><tr><th class="left">股票</th>
            <template v-if="tab==='scan'"><th>背离类型</th><th>最新价</th><th>涨跌幅</th><th>当日暗盘</th><th>3 日暗盘</th><th>连续流入</th><th>所属板块</th><th>指标时间</th></template>
            <template v-else><th>触发时间</th><th>预警规则</th><th>触发值</th><th>触发价</th><th>最新价</th><th>触发后涨跌</th></template>
            <th>来源</th>
          </tr></thead><tbody><tr v-for="r in visible.slice(0,limit)" :key="r.code+(r.rule||'')+(r.time||'')">
            <td class="left"><button @click="$emit('stock',r.code)"><b>{{r.name||r.code}}</b><small>{{r.code}}</small></button></td>
            <template v-if="tab==='scan'">
              <td>{{r.divergence}}</td><td>{{num(r.price)}}</td><td :class="tone(r.pct)">{{pct(r.pct)}}</td>
              <td :class="tone(r.dark)"><b>{{money(r.dark)}}</b></td><td :class="tone(r.dark3)">{{money(r.dark3)}}</td>
              <td>{{r.streak??'—'}}</td><td>{{r.sector||'—'}}</td><td>{{r.dark_time||r.time||'—'}}</td><td>{{r.dark_source||'—'}}</td>
            </template>
            <template v-else>
              <td>{{r.time}}</td><td>{{state.rules[r.rule]}}</td><td>{{r.detail}}</td><td>{{num(r.price)}}</td><td>{{num(r.latest)}}</td>
              <td :class="r.latest?tone(r.latest-r.price):''">{{r.latest?pct((r.latest/r.price-1)*100):'—'}}</td><td>{{r.source}}</td>
            </template>
          </tr></tbody></table>
          <button class="monitor-more" v-if="visible.length>limit" @click="limit+=100">更多记录 <i-c n="ChevronDown"></i-c></button>
        </div>
        <p v-else class="monitor-empty">{{!state?'正在读取':tab==='events'&&!state.config.enabled?'后台盯盘未开启':'暂无匹配记录'}}
          <button v-if="tab==='events'" @click="change('settings')"><i-c n="SlidersHorizontal"></i-c>预警设置</button>
        </p>
      </template>
      <form v-else-if="tab==='settings'&&draft" @submit.prevent="load(true)" @input="notice=''">
        <div class="line flex">
          <label class="auto"><input type="checkbox" v-model="draft.enabled"><span></span>后台盯盘</label>
          <select v-model="draft.scope" aria-label="监测范围">
            <option value="watch">自选股 ({{watchlist.length}})</option><option value="all">沪深全市场</option>
          </select>
          <label class="auto"><input type="checkbox" v-model="draft.desktop"><span></span>桌面通知</label>
          <label class="auto"><input type="checkbox" v-model="draft.sound"><span></span>提示音</label>
          <label class="auto"><input type="checkbox" v-model="draft.local"><span></span>允许本地公式（待核验）</label>
        </div>
        <p class="monitor-note" v-if="draft.scope==='watch'&&!watchlist.length">自选列表为空，暂无监测对象。</p>
        <h3>预警规则 <small>{{draft.rules.length}} / {{Object.keys(state.rules).length}}</small></h3>
        <div class="monitor-rules">
          <label v-for="(label,k) in state.rules"><input type="checkbox" :value="k" v-model="draft.rules">{{label}}</label>
        </div>
        <h3>触发条件</h3>
        <div class="monitor-params">
          <label v-for="(label,k) in params">{{label}}
            <input type="number" required :min="state.limits[k][0]" :max="state.limits[k][1]"
              :step="k==='peers'||k==='cooldown'?1:0.1" v-model.number="draft[k]">
          </label>
        </div>
        <div class="line flex monitor-actions">
          <small>后台依赖本机服务运行。桌面通知需系统授权，Windows 需使用托盘版。</small>
          <b class="push" role="status">{{notice}}</b>
          <button class="primary" :disabled="busy"><i-c n="Check"></i-c>保存设置</button>
        </div>
      </form>
      <template v-else-if="tab==='samples'">
        <div class="monitor-meta line flex">
          <select v-model="metric" aria-label="校准指标"><option v-for="(label,k) in metrics" :value="k">{{label}}</option></select>
          <input type="date" v-model="day" aria-label="样本日期">
          <input type="search" v-model.trim="filter" placeholder="股票代码">
          <button class="box push" @click="templateFile"><i-c n="Download"></i-c>JSON 模板</button>
          <input hidden type="file" ref="sampleFile" accept=".json" @change="upload">
          <button class="primary" :disabled="sampleBusy" @click="$refs.sampleFile.click()"><i-c n="Upload"></i-c>导入参考值</button>
        </div>
        <p v-if="sampleError" class="warning" role="alert">{{sampleError}}</p>
        <div class="monitor-meta line flex" v-if="report">
          <span>{{report.formula}} · 待核验</span><b>已匹配 {{stats.count}} / {{comparisons.length}}</b>
          <span>平均绝对误差 {{stats.mae}}{{metric.startsWith('dark')?' 元':''}}</span>
          <span v-if="metric.startsWith('dark')">方向一致率 {{stats.same}}</span>
          <span v-if="stats.reduction!=null">较 HXF 误差降幅 {{stats.reduction}}</span>
        </div>
        <div class="monitor-scroll" v-if="comparisons.length">
          <table><thead><tr><th class="left">代码</th><th>参考时间</th><th>参考值</th><th v-if="metric.startsWith('dark')">原 HXF</th><th>本地计算</th><th>差值（本地 − 参考）</th><th>操作</th></tr></thead>
          <tbody><tr v-for="s in comparisons" :key="s.r.date+s.r.time+s.r.code">
            <td class="left"><button @click="$emit('stock',s.r.code)">{{s.r.code}}</button></td>
            <td>{{s.r.date}} {{s.r.time}}</td><td>{{num(s.a)}}</td><td v-if="metric.startsWith('dark')">{{num(s.original)}}</td><td>{{num(s.b)}}</td>
            <td>{{s.diff==null?'缺同一时点行情或历史数据':num(s.diff)}}</td>
            <td><button title="删除该时点样本" aria-label="删除该时点样本" :disabled="sampleBusy" @click="remove(s.r)"><i-c n="X"></i-c></button></td>
          </tr></tbody></table>
        </div>
        <p v-else class="monitor-empty">{{sampleBusy?'正在计算':'暂无匹配样本'}}</p>
        <p class="monitor-meta">金额单位：元。参考样本独立存储，不参与行情、选股或预警。</p>
      </template>
    </section>
  </main>`,
};
