// Page-session cache shared by search, market views and detail pages.
// Keep old values visible during revalidation; never persist quotes as live data.
function createMarketCache(ttl, limit = 100) {
  const entries = new Map();
  return {
    peek(key) { return entries.get(key)?.value || null; },
    get(key, path, force = false) {
      let entry = entries.get(key);
      if (entry?.request) return entry.request;
      if (!force && entry?.value && Date.now() < entry.expires) return Promise.resolve(entry.value);
      if (!entry) { entry = {}; entries.set(key, entry); }
      entry.request = api(path + (force ? (path.includes('?') ? '&' : '?') + 'refresh=1' : ''))
        .then(value => {
          if (value.error) throw Error(value.error);
          // Do not discard a usable snapshot for an empty failed backend response.
          if (entry.value?.items?.length && value.stale && !value.items?.length) throw Error(value.message || '行情更新失败');
          entry.value = value;
          entry.expires = Date.now() + (value.stale || value.quoteStale || value.minute?.stale || value.daily?.stale ? 5000 : ttl);
          return value;
        }).finally(() => {
          entry.request = null;
          for (const [oldKey, old] of entries) {
            if (entries.size <= limit) break;
            if (oldKey !== key && !old.request) entries.delete(oldKey);
          }
        });
      return entry.request;
    },
  };
}
const hkMarketCache = createMarketCache(30000);
function fetchHongKong(force = false) {
  return hkMarketCache.get('market', 'hongkong', force);
}
const hkMinuteSlots = [[570, 720], [780, 970]].flatMap(([start, end]) =>
  Array.from({length:end - start + 1}, (_, i) => new Date((start + i) * 60000).toISOString().slice(11, 16)),
);
const hkMinuteTicks = new Set(['09:30', '10:30', '12:00', '14:00', '15:00', '16:00', '16:10']);
const hongKongMarket = {
  props: { auto: Boolean, backToWatch: Boolean, initialCode: {type:String, default:''}, favorites: {type:Array, default:()=>[]} },
  data: () => ({ detailData: null, detailBusy: false, detailError: '', chartMode: 'minute', activePeriod: 60, detailSequence: 0, result: { items: [], indices: [] }, busy: false, error: '', query: '', board: '', currency: '', sector: '', metric: '涨跌幅', sort: 'amount', dir: -1, page: 1 }),
  computed: {
    detailQuote() { return this.detailData?.quote || {}; },
    detailIsIndex() { return !!this.initialCode && !/^\d{5}$/.test(this.initialCode); },
    detailFields() {
      const prices = [['open','今开'],['high','最高'],['low','最低']];
      return this.detailIsIndex ? prices : [...prices, ['amount','成交额'], ['turnover','换手率']];
    },
    detailPoint() { return this.detailData?.minute?.points?.slice(-1)[0]; },
    detailBar() { return this.detailData?.daily?.bars?.slice(-1)[0]; },
    detailChart() {
      if (this.chartMode === 'minute') return this.lineChart(this.detailData?.minute);
      const bars = this.detailData?.daily?.bars || [];
      return {animation:false, tooltip:{...tooltip,trigger:'axis'}, grid:{left:65,right:24,top:25,bottom:65},
        xAxis:{...axis,type:'category',data:bars.map(r=>r.date)}, yAxis:{...axis,scale:true},
        dataZoom:[{type:'inside',start:Math.max(0,100*(1-this.activePeriod/Math.max(1,bars.length))),end:100},{type:'slider',height:20,bottom:12,start:Math.max(0,100*(1-this.activePeriod/Math.max(1,bars.length))),end:100}],
        series:[{type:'candlestick',data:bars.map(r=>[r.open,r.close,r.low,r.high]),itemStyle:{color:red,color0:green,borderColor:red,borderColor0:green}}]};
    },
    detailHasChart() { return this.chartMode === 'minute' ? !!this.detailData?.minute?.points?.length : !!this.detailData?.daily?.bars?.length; },

    available() { return this.result.items.filter((r) => !r.missing); },
    breadth() {
      const rows = this.available.filter((r) => Number.isFinite(r.pct));
      return [rows.filter((r) => r.pct > 0).length, rows.filter((r) => r.pct < 0).length, rows.filter((r) => r.pct === 0).length];
    },
    traded() { return this.available.filter((r) => r.amount > 0 && Number.isFinite(r.pct)); },
    tradedBreadth() { return [1, 0, -1].map((n) => this.traded.filter((r) => Math.sign(r.pct) === n).length); },
    medianChange() {
      const changes = this.traded.map((r) => r.pct).sort((a, b) => a - b);
      if (!changes.length) return null;
      const mid = Math.floor(changes.length / 2);
      return changes.length % 2 ? changes[mid] : (changes[mid - 1] + changes[mid]) / 2;
    },
    heatRows() {
      const groups = new Map();
      for (const r of this.traded.filter((r) => r.currency === 'HKD')) {
        const name = r.sector || '未分类';
        if (!groups.has(name)) groups.set(name, {name, amount:0, totalPct:0, count:0});
        const group = groups.get(name);
        group.amount += r.amount; group.totalPct += r.pct; group.count++;
      }
      return [...groups.values()].map((g) => ({...g, pct:g.totalPct/g.count})).sort((a,b) => b.amount-a.amount);
    },
    sectors() { return [...new Set(this.result.items.map((r) => r.sector || '未分类'))].sort((a,b) => a.localeCompare(b, 'zh')); },
    hkdAmount() { return this.traded.filter((r) => r.currency === 'HKD').reduce((n, r) => n + r.amount, 0); },
    heatmap() {
      const metric = this.metric;
      return {
        animation: false,
        tooltip: { ...tooltip, formatter: ({data:d}) => `${d.name} · ${d.count} 个柜台\n等权平均涨跌幅 ${pct(d.pct)}\n成交额 ${money(d.value)} 港元` },
        series: [{ type: 'treemap', animation: false, width: '100%', height: '100%', roam: false,
          nodeClick: false, breadcrumb: {show:false}, sort:'desc', squareRatio:1.15,
          itemStyle: {gapWidth:3, borderWidth:0, borderColor:'#fff', borderRadius:3},
          label: { show:true, position:'inside', formatter: ({data:d}) => `${d.name}\n${metric === '涨跌幅' ? pct(d.pct) : money(d.value)}`, fontSize:12 },
          data: this.heatRows.map((r) => ({name:r.name, count:r.count, value:r.amount, pct:r.pct,
            itemStyle:{color:sectorHeatStyle(r.pct).color}, label:{color:sectorHeatStyle(r.pct).text}})),
        }],
      };
    },
    histogram() {
      const counts = Array(9).fill(0);
      for (const {pct:x} of this.traded) counts[x<=-7?0:x<=-5?1:x<=-3?2:x<0?3:x===0?4:x<3?5:x<5?6:x<7?7:8]++;
      return {
        animation:false, grid:{top:32,left:5,right:5,bottom:28},
        tooltip:{...tooltip,formatter:(p)=>`${p.name}%：${p.value} 个柜台`},
        xAxis:{...axis,type:'category',data:['≤-7','-7~-5','-5~-3','-3~0','0','0~3','3~5','5~7','≥7'],
          axisLabel:{...axis.axisLabel,interval:0,fontSize:10}},
        yAxis:{...axis,axisLabel:{show:false},splitNumber:5,splitLine:{lineStyle:{type:'dashed',color:'#e9edf1'}}},
        series:[{type:'bar',barWidth:'64%',barMinHeight:2,
          data:counts.map((value,i)=>({value,itemStyle:{color:i===4?gray:i>4?red:green,borderRadius:[3,3,0,0]}})),
          label:{show:true,position:'top',color:'#546275',fontSize:11}}],
      };
    },
    rows() {
      const q = this.query.trim().toLowerCase().replace(/^hk/, '').replace(/\.hk$/, '');
      return this.result.items.filter((r) => (!q || (r.code + ' ' + r.name).toLowerCase().includes(q)) &&
        (!this.sector || (r.sector || '未分类') === this.sector) && (!this.board || r.board.includes(this.board)) && (!this.currency || r.currency === this.currency))
        .sort((a, b) => {
          const x = a[this.sort], y = b[this.sort];
          if (x == null || y == null) return x == null ? y == null ? a.code.localeCompare(b.code) : 1 : -1;
          return this.dir * (typeof x === 'string' ? x.localeCompare(y) : x - y) || a.code.localeCompare(b.code);
        });
    },
    pages() { return Math.max(1, Math.ceil(this.rows.length / 50)); },
    visible() { return this.rows.slice((this.page - 1) * 50, this.page * 50); },
  },
  watch: {
    initialCode(code) { this.loadDetail(code); if (!code) this.refresh(); }, sector() { this.page = 1; },
    query() { this.page = 1; }, board() { this.page = 1; }, currency() { this.page = 1; },
  },
  mounted() {
    this.refresh();
    // HK trades past the A-share close and follows a different holiday calendar.
    this.timer = setInterval(() => { if (this.auto && !document.hidden) { if (this.initialCode) this.loadDetail(this.initialCode); else this.refresh(); } }, 30000);
  },
  beforeUnmount() { clearInterval(this.timer); ++this.detailSequence; },
  methods: {
    openStock(code) { location.hash = '#/hongkong/' + code; },
    async loadDetail(code, force = false) {
      const sequence = ++this.detailSequence;
      if (!code || this.detailData?.quote?.code !== code) this.detailData = hkMarketCache.peek('detail:' + code);
      this.detailError = ''; this.detailBusy = !!code;
      if (!code) return;
      try {
        const result = await hkMarketCache.get('detail:' + code, 'hongkong/detail?code=' + encodeURIComponent(code), force);
        if (sequence === this.detailSequence) this.detailData = Vue.markRaw(result);
      } catch (e) { if (sequence === this.detailSequence) this.detailError = e.message || '港股详情读取失败'; }
      finally { if (sequence === this.detailSequence) this.detailBusy = false; }
    },
    lineChart(chart, compact = false) {
      const points = chart?.points || [], previous = chart?.previous;
      const color = !points.length || !(previous > 0) ? gray : points.at(-1).price >= previous ? red : green;
      const priceByTime = new Map(points.map(p => [p.time, p.price]));
      // Reserve the full continuous session and show the closing auction when the feed has prints.
      const end = points.some(p => p.time > '16:00' && p.time <= '16:10') ? '16:10' : '16:00';
      const times = hkMinuteSlots.filter(t => t <= end);
      const values = times.map(t => priceByTime.get(t) ?? null);
      return {animation:false, tooltip:{...tooltip,trigger:'axis',
          formatter: compact ? undefined : ([p]) => values[p?.dataIndex] == null ? '' : `${p.axisValue}\n分时价  ${p.value.toFixed(3)}`},
        grid:compact?{left:1,right:1,top:4,bottom:4}:{left:65,right:25,top:25,bottom:35},
        xAxis:{...axis,type:'category',data:times,boundaryGap:false,show:!compact,
          axisLabel:{...axis.axisLabel,interval:(_, t) => hkMinuteTicks.has(t),
            formatter:t => t === '12:00' ? '12:00/13:00' : t,hideOverlap:true},
          splitLine:{show:!compact,interval:(_, t) => hkMinuteTicks.has(t) && t !== '09:30' && t !== end}},
        yAxis:{...axis,scale:true,show:!compact},
        series:[{type:'line',data:values,connectNulls:true,showSymbol:!compact && points.length === 1,itemStyle:{color},
          ...(compact ? indexSparkStyle(color) : {lineStyle:{width:2,color}}),
          markLine: !compact && previous>0 ? {silent:true,symbol:'none',data:[{yAxis:previous}],label:{formatter:'昨收 {c}'},lineStyle:{color:gray,type:'dashed'}} : undefined}]};
    },
    async refresh(force = false) {
      if (this.initialCode) return this.loadDetail(this.initialCode, force);
      if (this.busy) return;
      const cached = hkMarketCache.peek('market');
      if (cached) this.result = Vue.markRaw(cached);
      this.busy = true;
      try {
        this.result = Vue.markRaw(await fetchHongKong(force));
        this.$emit('quotes', this.result.items);
        this.page = Math.min(this.page, this.pages);
        this.error = '';
      } catch {
        this.error = this.result.items.length ? '请求失败，保留上次港股数据。' : '港股数据读取失败，请重试。';
      } finally { this.busy = false; }
    },
    signed: (v) => signed(v),
    indexTitle(r) {
      return '行情时间：'+(r.asof||'—')+' · 分时日期：'+(r.minute?.date||'—')+(r.minute?.stale?' · 缓存':'');
    },
    pct: (v) => pct(v),
    money: (v) => money(v),
    heatColor: (v) => sectorHeatStyle(v).color,
    selectCode(code) { this.loadDetail(code); },
    pickHeat({data}) { if (data?.name) { this.sector = data.name; this.query = this.board = this.currency = ''; this.$nextTick(() => this.$refs.list?.scrollIntoView({behavior:'smooth', block:'start'})); } },
    rank(key) { this.dir = this.sort === key ? -this.dir : -1; this.sort = key; this.page = 1; },
    tone(n) { return n > 0 ? 'up' : n < 0 ? 'down' : ''; },
    value(row, key) {
      const n = row[key];
      if (n == null) return '—';
      if (['amount', 'volume', 'totalCap'].includes(key)) return money(n);
      if (key === 'pct') return pct(n);
      if (key === 'turnover') return num(n, '%');
      return Number(n).toFixed(3);
    },
  },
  template: `
    <div class="hk-market">
      <div v-if="initialCode" class="stock-page hk-detail">
        <div class="line stock-nav">
          <a :href="backToWatch?'#/watch':'#/hongkong'" @click.prevent="$emit('back')"><i-c n="ChevronLeft"></i-c>{{backToWatch?'返回自选列表':'返回港股市场'}}</a><span>/</span>{{detailIsIndex?'指数详情':'个股详情'}}
        </div>
        <p v-if="detailError" class="warning" role="alert">{{detailError}}</p>
        <section class="profile" :aria-busy="detailBusy">
          <div class="line flex">
            <h1>{{detailQuote.name||initialCode}}</h1>
            <div class="listing-meta"><small>{{initialCode}}{{detailIsIndex?'':'.HK'}}{{detailQuote.sector?' · '+detailQuote.sector:''}}</small><span>{{detailIsIndex?'港股指数':'港股'}}</span><span v-if="detailQuote.board">{{detailQuote.board.includes('GEM')?'GEM':'主板'}}</span><span v-if="detailQuote.stockConnect" class="connect-badge" :title="detailQuote.connectSource+' · 名单日期 '+(detailQuote.connectDates||[]).join(' / ')+(detailQuote.connectStale?' · 缓存名单，更新失败':'')">港股通{{detailQuote.connectStale?'（缓存）':''}}</span></div>
            <div class="push"></div>
            <button v-if="!detailIsIndex" class="box" :aria-pressed="favorites.includes(initialCode)" @click="$emit('favorite',initialCode)"><i-c n="Star" :class="{gold:favorites.includes(initialCode)}"></i-c>{{favorites.includes(initialCode)?'已自选':'加自选'}}</button>
            <button class="box" @click="loadDetail(initialCode,true)" :disabled="detailBusy"><i-c n="RefreshCw" :class="{spin:detailBusy}" :s="15"></i-c>{{detailBusy?'加载中…':'刷新行情'}}</button>
          </div>
          <p v-if="detailBusy&&!detailData" class="sample-scope" role="status">正在获取港股报价及图表…</p>
          <template v-if="detailData">
            <div class="overview-line">
              <div class="line flex" :class="tone(detailQuote.pct)"><strong>{{value(detailQuote,'price')}}</strong>{{pct(detailQuote.pct)}}<small>{{detailQuote.asof||'暂无报价时间'}}</small></div>
              <div class="quote-fields"><span v-for="[key,label] in detailFields" :key="key">{{label}}<b>{{value(detailQuote,key)}}</b></span></div>
            </div>
            <div class="tags hk-quote-meta">
              <small>{{detailIsIndex?'单位 点位':'币种 '+(detailQuote.currency||'—')}}</small><small>昨收 {{value(detailQuote,'previous')}}</small>
              <template v-if="!detailIsIndex"><small>成交量 {{value(detailQuote,'volume')}} 股</small><small>总市值 {{value(detailQuote,'totalCap')}}</small><small>每手 {{detailQuote.lot||'—'}} 股</small></template>
            </div>
          </template>
        </section>
        <div class="warning" v-if="detailData&&(detailData.quoteStale||detailQuote.missing)">{{detailQuote.missing?'当前暂无有效报价。':'报价更新失败，显示缓存行情，请留意行情时间。'}}</div>
        <div v-if="detailData" class="charts-row single">
          <section class="price-chart">
            <div class="chart-tabs" role="group" aria-label="港股详情图表周期">
              <button :aria-pressed="chartMode==='minute'" @click="chartMode='minute'">分时</button><button :aria-pressed="chartMode==='daily'" @click="chartMode='daily'">日K</button>
              <span v-if="chartMode==='daily'&&!detailIsIndex" class="hk-adjust-note">不复权</span>
              <div v-if="chartMode==='daily'" class="segments k-periods" role="group" aria-label="港股日K显示范围"><button v-for="n in [5,10,15,30,60,120,250]" :key="n" :class="{on:activePeriod===n}" :aria-pressed="activePeriod===n" @click="activePeriod=n">{{n}}日</button></div>
              <button v-if="chartMode==='minute'" title="刷新分时" :disabled="detailBusy" @click="loadDetail(initialCode,true)"><i-c n="RefreshCw" :class="{spin:detailBusy}" :s="15"></i-c>刷新分时</button>
            </div>
            <div class="plot">
              <div v-if="chartMode==='minute'&&detailPoint" class="minute-key hk-minute-key"><span :class="tone(detailQuote.pct)">分时价 {{detailPoint.price.toFixed(3)}}</span><span>昨收 {{value({previous:detailData.minute.previous},'previous')}}</span><small>{{detailData.minute.date}} {{detailPoint.time}}</small></div>
              <div v-else-if="chartMode==='daily'&&detailBar" class="ma-key"><span>{{detailBar.date}}</span><span v-for="[key,label] in [['open','开'],['high','高'],['low','低'],['close','收']]">{{label}} {{value(detailBar,key)}}</span><small v-if="!detailIsIndex">· 不复权</small></div>
              <p class="warning" v-if="(chartMode==='minute'?detailData.minute:detailData.daily)?.stale">{{(chartMode==='minute'?detailData.minute:detailData.daily)?.message}}</p>
              <chart v-if="detailHasChart" class="hk-detail-chart" :option="detailChart"></chart><p v-else class="hk-chart-empty">暂无可用图表数据，请稍后刷新。</p>
            </div>
          </section>
        </div>
        <footer v-if="detailData">{{detailData.source}} · {{detailData.message}}<br>分时与报价可能不同步，请以各自时间为准。<template v-if="!detailIsIndex">金额、市值以柜台原币展示。</template>仅供本地研究。</footer>
      </div>
      <template v-else>
      <div class="warning" v-if="error||result.stale||result.directoryStale">{{error|| (result.stale?result.message:'股票名录更新失败，暂用已缓存名录。')}}</div>
      <div class="indices">
        <index-card v-for="r in result.indices" :key="r.code" :quote="r" :href="'#/hongkong/index/'+r.code"
          :display-code="r.code" :title="indexTitle(r)"
          :chart-option="r.minute?.points?.length>1 ? lineChart(r.minute,true) : null"
          @open="$emit('stock',r.code)"></index-card>
        <section class="idx hk-coverage" :title="busy?'同步中…':'最近获取 '+(result.at||'—')"><div><div class="idxname">港股市场 <small>股票柜台</small></div>
          <strong>{{result.total??'—'}}</strong><div class="quote">可用报价 {{result.quoted??'—'}} · 无报价 {{result.items.filter(r=>r.missing).length}}</div>
        </div></section>
      </div>
      <div class="visuals" v-if="traded.length">
        <section class="heat">
          <div class="cap line"><h2><button class="heatmap-entry" @click="$emit('view','cloud/hk/all')" title="查看全部港股行业板块" aria-label="港股热力图，查看全部">港股热力图<span class="heatmap-entry-hint">查看全部<i-c n="ChevronRight" :s="14"></i-c></span></button></h2><small>行业板块 {{heatRows.length}} 个 · 港元柜台</small><div class="push"></div><div class="segments" role="group" aria-label="港股热力图显示指标">
            <button v-for="m in ['涨跌幅','成交额']" :key="m" :class="{on:metric===m}" :aria-pressed="metric===m" @click="metric=m">{{m}}</button>
          </div></div>
          <chart class="map" :option="heatmap" @choose="pickHeat"></chart>
          <div class="heat-color-guide"><span title="方块面积始终按港元成交额决定，颜色始终表示等权涨跌幅；切换按钮仅改变方块内显示的数值。">等权涨跌幅</span><div class="heat-color-scale">
            <div class="heat-color-swatches"><i v-for="v in [-5,-3,-2,-1,-0.5,-0.1,0,0.1,0.5,1,2,3,5]" :style="{background:heatColor(v)}"></i></div>
            <div class="heat-color-ticks"><span>≤−5%</span><span>−2%</span><span>0</span><span>+2%</span><span>≥+5%</span></div>
          </div><span>深色更强</span></div>
        </section>
        <section>
          <div class="cap line"><h2 class="distribution-heading">涨跌分布<span class="median-change" :class="tone(medianChange)">（涨跌中位数：{{pct(medianChange)}}）</span></h2><div class="push"></div><small class="market-sample-count">港股 {{result.total}} 个柜台</small></div>
          <div class="sample-scope">参与统计 {{traded.length}} 个 · 无成交 / 报价不可用 {{result.items.length-traded.length}} 个（不计涨跌）</div>
          <div class="breadth"><b class="up">上涨 {{tradedBreadth[0]}}</b><span>平盘 {{tradedBreadth[1]}}</span><b class="down">下跌 {{tradedBreadth[2]}}</b></div>
          <div class="track"><span v-for="n in tradedBreadth" :style="{flex:n}"></span></div>
          <chart class="hist" :option="histogram"></chart>
          <div class="market-flow">
            <div><span>港元柜台成交额合计</span><strong>{{money(hkdAmount)}}港元</strong></div>
            <div><span>其他币种柜台</span><strong>{{traded.filter(r=>r.currency!=='HKD').length}} 个</strong></div>
            <div><span>统计口径</span><strong>有成交柜台</strong></div>
          </div>
        </section>
      </div>
      <section ref="list">
        <div class="cap line flex tablebar"><h2>个股行情</h2><small>{{rows.length}} 个柜台</small><small class="list-scope">港股 · 含无成交股票</small><div class="push"></div>
          <select class="sector-select" v-model="sector" aria-label="港股行业"><option value="">全部行业</option><option v-for="s in sectors" :key="s">{{s}}</option></select>
          <select class="board-select" v-model="board" aria-label="港股板块"><option value="">全部股票</option><option value="Main Board">主板</option><option value="GEM">GEM</option></select>
          <select class="sector-select" v-model="currency" aria-label="报价币种"><option value="">全部币种</option><option>HKD</option><option>CNY</option><option>USD</option></select>
          <label class="search"><i-c n="Search"></i-c><input type="search" v-model="query" placeholder="名称 / 五位代码" aria-label="搜索港股"></label>
          <button class="box" @click="refresh(true)" :disabled="busy" title="刷新港股"><i-c n="RefreshCw" :class="{spin:busy}"></i-c></button>
        </div>
        <div class="scroll mobile-quote-scroll"><table class="mobile-hk-quotes"><colgroup><col class="quote-name"><col v-for="key in ['price','pct','change','amount','volume','turnover','totalCap','sector','lot','asof']" :key="key" :class="'quote-'+key"></colgroup><thead><tr>
          <th class="left"><button @click="rank('code')">股票名称<i-c :s="13" n="ArrowUpDown"></i-c></button></th>
          <th v-for="[key,label] in [['price','最新价'],['pct','涨跌幅'],['change','涨跌额'],['amount','成交额（原币）'],['volume','成交量（股）'],['turnover','换手率'],['totalCap','总市值（原币）']]" ><button @click="rank(key)">{{label}}<i-c :s="13" :n="sort===key?(dir<0?'ArrowDown':'ArrowUp'):'ArrowUpDown'" :class="{selected:sort===key}"></i-c></button></th>
          <th>行业 / 板块 / 币种</th><th>每手股数</th><th>行情时间 / 状态</th>
        </tr></thead><tbody><tr v-for="r in visible" :key="r.code">
          <td class="left"><button class="hk-list-star" :class="{gold:favorites.includes(r.code)}" :aria-label="(favorites.includes(r.code)?'移出自选 ':'加入自选 ')+r.name" :aria-pressed="favorites.includes(r.code)" @click.stop="$emit('favorite',r.code)"><i-c n="Star" :s="15" :class="{gold:favorites.includes(r.code)}"></i-c></button><a :href="'#/hongkong/'+r.code" :aria-label="'查看港股详情 '+r.name" @click.prevent="$emit('stock',r.code)"><b>{{r.name}}</b><small>{{r.code}}</small></a></td>
          <td v-for="key in ['price','pct','change','amount','volume','turnover','totalCap']" :class="['pct','change'].includes(key)?tone(r[key]):''">{{value(r,key)}}</td>
          <td>{{r.sector||'未分类'}} / {{r.board.includes('GEM')?'GEM':r.board.includes('Main Board')?'主板':r.board}} / {{r.currency||'—'}}</td>
          <td>{{r.lot||'—'}}</td><td>{{r.missing?'暂无报价（停牌或接口缺失等）':r.asof}}</td>
        </tr></tbody></table></div>
        <p v-if="!rows.length">{{busy?'正在同步港股数据…':'暂无匹配的港股数据'}}</p>
        <div class="pager line"><small>共 {{rows.length}} 个柜台 · 每页 50 个</small><div class="push"></div>
          <button title="上一页" :disabled="page<=1" @click="page--"><i-c n="ChevronLeft"></i-c></button>{{page}} / {{pages}}<button title="下一页" :disabled="page>=pages" @click="page++"><i-c n="ChevronRight"></i-c></button>
        </div>
      </section>
      <footer>{{result.source||'港交所股票名录 · 腾讯公开行情'}} · 最近获取 {{result.at||'—'}} · {{result.message||'首次加载正在同步，请稍候。'}}<br>
        行业来源：{{result.sectorSource||'东方财富公司行业分类'}}，已分类 {{result.sectorCovered||0}} / {{result.total||0}} 个柜台{{result.sectorStale?'（分类更新失败）':''}}；未匹配项保留为未分类。热力图面积为港元成交额、颜色为有成交柜台等权平均涨跌幅（非官方行业指数）。<br>股票柜台范围（多币种分别计数），不含 ETF、窝轮、牛熊证、债券和 REIT。金额、市值按柜台原币展示，不跨币种合计。港股详情支持分时及不复权日K，暂不提供资金流及 GS 指标。仅供本地研究。</footer>
      </template>
    </div>`,
};

// Hong Kong favorites intentionally stay separate from A-share indicator/monitor APIs.
const hongKongFavorites = {
  props: { codes: {type:Array, default:()=>[]}, items: {type:Array, default:()=>[]}, busy: Boolean },
  computed: {
    rows() {
      const quotes = new Map(this.items.map(row => [row.code, row]));
      return this.codes.map(code => quotes.get(code) || {code, name:code});
    },
  },
  methods: {
    tone: v => tone(v),
    value(row, key) {
      const n = row[key];
      if (!Number.isFinite(n)) return '—';
      if (['amount','volume','floatCap','totalCap'].includes(key)) return money(n);
      if (key === 'pct') return pct(n);
      if (key === 'turnover') return num(n, '%');
      return n.toFixed(3);
    },
  },
  template: `<section class="hk-favorites" aria-label="港股自选">
    <div class="cap line flex"><h2>港股自选</h2><small>{{codes.length}} 只 · 港元 / 柜台原币</small><div class="push"></div><button class="box" :disabled="busy" @click="$emit('refresh')"><i-c n="RefreshCw" :s="14" :class="{spin:busy}"></i-c>刷新港股</button></div>
    <p class="sample-scope">港股独立展示，不参与 A 股资金指标和智能盯盘。{{busy?'正在更新行情…':'报价时间以各股票为准，未获取到报价时显示 —。'}}</p>
    <div class="scroll"><table><thead><tr><th class="left">名称/代码</th><th>最新价</th><th>涨跌幅</th><th>涨跌额</th><th>成交额</th><th>成交量（股）</th><th>换手率</th><th>流通市值</th><th>总市值</th><th>所属板块</th><th>今开</th><th>最高</th><th>最低</th><th>昨收</th><th>币种</th><th>行情时间</th></tr></thead>
      <tbody><tr v-for="r in rows" :key="r.code" @click="$emit('stock',r.code)"><td class="left"><a :href="'#/hongkong/'+r.code" @click.prevent.stop="$emit('stock',r.code)"><b>{{r.name}}</b><small>{{r.code}}.HK</small></a><button class="watch-star" :aria-label="'移出自选 '+r.name" @click.stop="$emit('favorite',r.code)"><i-c n="Star" :s="14" class="gold"></i-c></button></td><td v-for="key in ['price','pct','change','amount','volume','turnover','floatCap','totalCap']" :key="key" :class="['pct','change'].includes(key)?tone(r[key]):''">{{value(r,key)}}</td><td>{{r.sector||'—'}}</td><td v-for="key in ['open','high','low','previous']" :key="key">{{value(r,key)}}</td><td>{{r.currency||'—'}}</td><td>{{r.asof||'暂无报价'}}</td></tr></tbody></table></div>
  </section>`,
};
