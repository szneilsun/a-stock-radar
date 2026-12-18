const sessionNews = {
  props: ['auto'],
  emits: ['stock', 'index'],
  data: () => ({
    day: '', serial: 0, report: null, news: null, topic: '', search: '', morningOnly: false, side: 'up',
    loading: false, fetching: false, marketError: '', newsError: '',
  }),
  mounted() {
    this.refresh();
    this.timer = marketTimer(() => {
      if (this.auto && !this.day) this.refresh();
    });
  },
  beforeUnmount() { ++this.serial; clearInterval(this.timer); },
  computed: {
    current() { return this.report?.current; },
    morning() { return this.report?.morning; },
    outlook() { return this.report?.outlook; },
    afternoon() { return this.current?.asof.slice(11,16) >= '13:00'; },
    sample() { return this.morningOnly && this.afternoon && this.morning ? this.morning : this.current; },
    indices() { return this.report?.indices || []; },
    sh() { return this.indices.find(i => i.code === 'sh000001'); },
    check() {
      const latest = this.report?.latestSh;
      if (!latest || !this.outlook) return '';
      const state = latest.price > this.outlook.high ? '高于早盘区间上沿' :
        latest.price < this.outlook.low ? '低于早盘区间下沿' : '处于早盘区间内';
      return `${latest.clock} 上证指数报 ${num(latest.price)} 点，${state}。`;
    },
    headline() {
      const sorted = [...this.indices].sort((a,b) => b.pct-a.pct);
      if (!sorted.length) return '早盘指数数据待更新';
      const n = sorted.filter(i => i.pct > 0).length;
      const direction = n === sorted.length ? '主要指数全线上涨' :
        sorted.every(i => i.pct < 0) ? '主要指数全线下跌' : `主要指数 ${n} 涨 ${sorted.filter(i => i.pct < 0).length} 跌`;
      return sorted.length === 1 ? `${sorted[0].name} ${pct(sorted[0].pct)}` :
        `${direction}，${sorted[0].name}表现最强`;
    },
    items() {
      return (this.news?.items || []).filter(e => !this.report || e.time.slice(0,10) === this.report.day);
    },
    topics() { return [...new Set(this.items.map(e => e.topic))]; },
    highlights() {
      return ['市场', '监管', '货币', '政策', '产业', '公司'].map(topic =>
        this.items.find(e => e.topic === topic && !/港股|恒生|恒指|美股/.test(e.title))
      ).filter(Boolean).slice(0, 4);
    },
    filtered() {
      const q = this.search.trim().toLowerCase();
      return this.items.filter(e => (!this.topic || e.topic === this.topic) && (e.title + e.source).toLowerCase().includes(q));
    },
  },
  methods: {
    num: v => num(v),
    pct: v => pct(v),
    money: v => money(v),
    tone: v => tone(v),
    changeDay(day) {
      this.day = day;
      ++this.serial;
      this.loading = this.fetching = false;
      this.report = this.news = null;
      this.topic = this.search = '';
      this.refresh();
    },
    refresh(force = false) {
      this.loadMarket();
      this.loadNews(force);
    },
    async loadMarket() {
      if (this.loading) return;
      const serial = this.serial;
      this.loading = true;
      try {
        const report = await api('session' + (this.day ? '?date=' + this.day : ''));
        if (serial !== this.serial) return;
        this.report = report;
        this.marketError = '';
      } catch (e) { if (serial === this.serial) this.marketError = '行情更新失败：' + e.message; }
      finally { if (serial === this.serial) this.loading = false; }
    },
    async loadNews(force) {
      if (this.fetching) return;
      const serial = this.serial;
      this.fetching = true;
      try {
        const params = new URLSearchParams();
        if (this.day) params.set('date', this.day);
        if (force && !this.day) params.set('refresh', '1');
        const news = await api('session-news' + (params.size ? '?' + params : ''));
        if (serial !== this.serial) return;
        this.news = news;
        if (!this.topics.includes(this.topic)) this.topic = '';
        this.newsError = '';
      } catch (e) { if (serial === this.serial) this.newsError = '新闻更新失败：' + e.message; }
      finally { if (serial === this.serial) this.fetching = false; }
    },
  },
  template: `<main class="wrap recap session">
    <div class="title line flex">
      <h1>盘中新闻</h1>
      <select :value="day" @change="changeDay($event.target.value)" aria-label="选择盘中报告日期">
        <option value="">最新{{!day&&report?.day?' · '+report.day:''}}</option>
        <option v-for="date in report?.dates||[]" :key="date" :value="date">{{date}}</option>
        <option v-if="day&&!report?.dates?.includes(day)" :value="day">{{day}}</option>
      </select>
      <div class="push"></div><small v-if="current">行情截至 {{current.asof.slice(11)}}</small>
      <button class="box" title="刷新盘中新闻" aria-label="刷新盘中新闻" :disabled="loading||fetching" @click="refresh(true)">
        <i-c n="RefreshCw" :class="{spin:loading||fetching}"></i-c>刷新
      </button>
    </div>
    <p v-if="day" class="sample-scope">历史存档 · 仅展示当日实际留存的数据，不随实时行情更新。</p>
    <div class="warning" v-if="marketError">{{marketError}}</div>
    <p v-if="news?.message" class="sample-scope">{{news.message}}</p>
    <section class="recap-sheet">
      <div class="recap-intro">
        <h2>{{headline}}</h2>
        <p v-if="indices.length">
          <template v-if="sh && sh.count>1">上证指数从 {{sh.start}} 的 {{num(sh.first)}} 点{{sh.price>sh.first?'升至':sh.price<sh.first?'回落至':'持平于'}} {{sh.clock}} 的 {{num(sh.price)}} 点，较昨收 {{pct(sh.pct)}}。</template>
          <template v-if="morning">截至 {{morning.asof.slice(11,16)}}，沪深样本中 {{morning.up}} 只上涨、{{morning.down}} 只下跌，涨跌幅中位数 {{pct(morning.median)}}。
          <template v-if="morning.strong.length">{{morning.strong.map(s=>s.name).join('、')}}领涨。</template></template>
          <template v-else>按上午指数分时汇总，未留存早盘个股快照。</template>
        </p>
        <p v-else>{{loading?'正在获取行情…':'暂无该日早盘分时，新闻单独更新。'}}</p>
      </div>
      <div class="recap-indices" v-if="indices.length">
        <button v-for="i in indices" :key="i.code" @click="$emit('index',i.code)">
          <span>{{i.name}} <small>{{i.clock}}</small></span>
          <b :class="tone(i.pct)">{{num(i.price)}}</b><span :class="tone(i.pct)">{{pct(i.pct)}}</span>
        </button>
      </div>
      <div class="recap-columns">
        <div>
          <article v-if="highlights.length" class="session-top">
            <h2>要闻摘要</h2>
            <a v-for="e in highlights" :key="e.url" :href="e.url" target="_blank" rel="noopener noreferrer">
              <b>{{e.topic}}</b><span>{{e.title}}</span>
            </a>
          </article>
          <article>
            <h2>今日要闻 <small>{{news?.updated?.slice(11)}} · {{filtered.length}} 条</small></h2>
            <div class="session-filters">
              <div class="segments"><button v-for="t in ['',...topics]" :key="t" :class="{on:topic===t}" @click="topic=t">{{t||'全部'}}</button></div>
              <input type="search" placeholder="搜索标题或媒体" aria-label="搜索盘中新闻" v-model="search">
            </div>
            <p v-if="newsError||news?.failed.length">{{newsError||news.failed.join('、')+'部分来源未更新'}}</p>
            <a class="recap-event" v-for="e in filtered" :key="e.url" :href="e.url" target="_blank" rel="noopener noreferrer">
              <small>{{e.time.slice(11)}}<br>{{e.topic}}</small>
              <span>{{e.title}}<small>{{e.source}}</small></span><i-c n="ArrowUpRight" :s="16"></i-c>
            </a>
            <p v-if="!filtered.length">{{fetching?'正在获取今日新闻…':topic||search?'没有匹配的新闻':'暂未获取到当日要闻'}}</p>
          </article>
        </div>
        <div>
          <article class="recap-next">
            <h2>午后研判 <small>{{current?.asof.slice(11,16)>='15:00'?'已收盘 · 早盘回看':'基于早盘行情'}}</small></h2>
            <template v-if="outlook">
              <h3>{{outlook.bias}}</h3>
              <p>{{outlook.clock}} 的 {{outlook.count}} 个指数中，{{outlook.rising}} 涨 {{outlook.falling}} 跌。上证指数位于早盘分时区间的 {{outlook.position}}% 处。</p>
              <p><b class="up">转强条件</b>　站稳早盘高位 {{num(outlook.high)}}，且上涨家数超过下跌家数。</p>
              <p><b class="down">下行风险</b>　跌破早盘低位 {{num(outlook.low)}}，且下跌家数占优，需警惕弱势延续。</p>
              <p v-if="check"><b>午后跟踪</b>　{{check}}</p>
              <p><small>仅按早盘指数与市场强弱研判，不代表确定走势。</small></p>
            </template>
            <p v-else>早盘分时样本不足，暂不判断午后方向。</p>
          </article>
          <article v-if="sample">
            <h2>盘面追踪 <small>{{sample.asof.slice(11,16)}} · 沪深样本</small></h2>
            <div class="segments" v-if="afternoon&&morning">
              <button :class="{on:!morningOnly}" @click="morningOnly=false">最新</button>
              <button :class="{on:morningOnly}" @click="morningOnly=true">早盘</button>
            </div>
            <div class="recap-metrics">
              <span>上涨<b class="up">{{sample.up}}</b></span><span>平盘<b>{{sample.flat}}</b></span>
              <span>下跌<b class="down">{{sample.down}}</b></span><span>中位数<b :class="tone(sample.median)">{{pct(sample.median)}}</b></span>
            </div>
            <div class="track"><span v-for="v in [sample.up,sample.flat,sample.down]" :style="{flex:v}"></span></div>
            <p>{{sample.flow.scope}} {{sample.flow.clock}} 成交 {{money(sample.flow.amount)}}元<template v-if="sample.flow.priorAmount">，较上个交易日同期{{sample.flow.amount>=sample.flow.priorAmount?'增加':'减少'}} {{money(Math.abs(sample.flow.amount-sample.flow.priorAmount))}}元</template>。</p>
            <div v-for="s in [...sample.strong,...sample.weak]" :key="s.name" class="recap-sector">
              <span>{{s.name}}</span><b :class="tone(s.pct)">{{pct(s.pct)}}</b><small>{{s.up}}/{{s.count}} 涨</small>
              <button @click="$emit('stock',s.leader.code)">{{s.leader.name}}</button>
            </div>
          </article>
          <article v-if="sample">
            <h2>个股异动 <small>{{sample.asof.slice(11,16)}} · 按成交额排序</small></h2>
            <div class="segments">
              <button :class="{on:side==='up'}" @click="side='up'">涨幅 ≥ 5%</button>
              <button :class="{on:side==='down'}" @click="side='down'">跌幅 ≥ 5%</button>
            </div>
            <button class="recap-leader" v-for="s in sample.movers[side]" :key="s.code" @click="$emit('stock',s.code)">
              <span>{{s.name}}<small>{{s.code}} · {{s.sector}}</small></span>
              <b :class="tone(s.pct)">{{pct(s.pct)}}</b><span>{{money(s.amount)}}</span>
            </button>
            <p v-if="!sample.movers[side].length">暂无符合条件的个股</p>
          </article>
        </div>
      </div>
    </section>
  </main>`,
};
