const closeReview = {
  props: ['auto'],
  emits: ['stock', 'index', 'view'],
  data: () => ({ r: null, busy: false, error: '', timer: null, eventsOpen: false, eventTopic: '', eventQuery: '' }),
  mounted() {
    this.load(history.state?.recapDay || '');
    this.timer = setInterval(() => {
      if (this.auto && !document.hidden && !history.state?.recapDay) this.load();
    }, 600000);
  },
  beforeUnmount() {
    clearInterval(this.timer);
  },
  computed: {
    eventItems() {
      return (this.r?.allEvents || this.r?.events || []).filter((e) =>
        (!this.eventTopic || e.topic === this.eventTopic) &&
        (!this.eventQuery.trim() || [e.title, e.source, e.topic].join(' ').toLowerCase().includes(this.eventQuery.trim().toLowerCase()))
      );
    },
    eventTopics() {
      return [...new Set((this.r?.allEvents || this.r?.events || []).map((e) => e.topic))];
    },
    historyDay() {
      return this.r?.day === this.r?.dates?.[0] ? '' : this.r?.day || '';
    },
    total() {
      return this.r.up + this.r.down + this.r.flat;
    },
    change() {
      const { amount, priorAmount } = this.r.flow;
      return priorAmount ? amount - priorAmount : null;
    },
    sectors() {
      const rows = this.r.sectors;
      return rows.length > 6 ? [...rows.slice(0, 3), ...rows.slice(-3)] : rows;
    },
    strong() {
      return this.r.sectors.filter((i) => i.pct > 0).slice(0, 3);
    },
    limits() {
      const result = {};
      for (const [key, rows] of Object.entries(this.r.pools || {}))
        result[key] = rows.filter((s) => !/ST/i.test(s.name));
      return result;
    },
    leaders() {
      return (this.limits.ZT || [])
        .filter((s) => s.streak > 1)
        .sort((a, b) => b.streak - a.streak || b.amount - a.amount)
        .slice(0, 4);
    },
    seal() {
      const { ZT, ZB } = this.limits;
      if (!ZT || !ZB || !(ZT.length + ZB.length)) return null;
      return ((100 * ZT.length) / (ZT.length + ZB.length)).toFixed(1) + '%';
    },
    headline() {
      const { up, down, indices } = this.r;
      const n = indices.filter((i) => i.pct > 0).length;
      const breadth = up === down ? '涨跌家数持平' : up > down ? '上涨家数占优' : '下跌家数占优';
      return `${indices.length} 个主要指数中 ${n} 个收涨，${breadth}`;
    },
  },
  methods: {
    openEvents() {
      this.eventsOpen = true;
      this.eventQuery = this.eventTopic = '';
      this.load(this.historyDay, true);
      window.scrollTo(0, 0);
    },
    num: (v) => num(v),
    pct: (v) => pct(v),
    tone: (v) => tone(v),
    yi(value) {
      return (value / 1e8).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' 亿';
    },
    async load(day = '', force = false) {
      if (this.busy) return;
      this.busy = true;
      this.error = '';
      try {
        this.r = await api('recap?date=' + encodeURIComponent(day) + (force ? '&refresh=1' : ''));
        if (location.hash === '#/recap') history.replaceState({ ...history.state, recapDay: day }, '', location.href);
      } catch (e) {
        this.error = e.message;
      } finally {
        this.busy = false;
      }
    },
  },
  template: `<main class="wrap recap">
    <div class="title line flex">
      <button v-if="eventsOpen" class="box" @click="eventsOpen=false" title="返回盘后复盘"><i-c n="ChevronLeft"></i-c>返回</button>
      <h1>{{eventsOpen?'重大事件':'盘后复盘'}}</h1>
      <select v-if="r?.day" :value="historyDay" aria-label="复盘日期" :disabled="busy" @change="load($event.target.value)">
        <option value="">最新 · {{r.dates[0]}}</option>
        <option v-for="day in r.dates.slice(1)" :value="day">{{day}}</option>
      </select>
      <div class="push"></div>
      <small v-if="r?.updated">更新于 {{r.updated}}</small>
      <button class="box" title="刷新复盘" :disabled="busy" @click="load(historyDay,true)"><i-c n="RefreshCw" :class="{spin:busy}"></i-c>刷新</button>
    </div>
    <div v-if="error" class="warning">{{error}}</div>
    <p v-if="!r?.day">{{busy?'正在汇总收盘数据…':error?'暂未取得复盘数据':'暂无收盘存档，交易日收盘后生成'}}</p>
    <template v-else>
      <div v-if="r.failed?.length" class="warning">{{r.failed.join('、')}}未能更新</div>
      <section v-if="eventsOpen" class="recap-sheet event-sheet">
        <div class="event-sheet-heading">
          <h2>{{r.day}} · 当日事件汇总</h2>
          <p>汇总已接入公开新闻源的政策、货币、监管及市场事件，不代表全网所有新闻。</p>
          <div class="line flex event-tools">
            <div class="segments">
              <button :class="{on:!eventTopic}" @click="eventTopic=''">全部</button>
              <button v-for="topic in eventTopics" :key="topic" :class="{on:eventTopic===topic}" @click="eventTopic=topic">{{topic}}</button>
            </div>
            <label class="search"><i-c n="Search"></i-c><input type="search" v-model="eventQuery" placeholder="搜索事件或来源" aria-label="搜索重大事件"></label>
            <small>共 {{eventItems.length}} 条</small>
          </div>
        </div>
        <a class="recap-event event-full" v-for="e in eventItems" :key="e.url" :href="e.url" target="_blank" rel="noopener noreferrer">
          <small>{{e.time.slice(11)}}<br>{{e.topic}}</small>
          <span>{{e.title}}<small>{{e.source}}</small></span><i-c n="ArrowUpRight" :s="16"></i-c>
        </a>
        <p v-if="!eventItems.length" class="event-empty">{{busy?'正在获取当日事件…':eventQuery||eventTopic?'没有匹配的事件':'暂无可核对的当日事件'}}</p>
      </section>
      <section v-else class="recap-sheet">
        <div class="recap-intro">
          <h2>{{headline}}</h2>
          <p>{{r.flow.scope}}成交额 {{yi(r.flow.amount)}}元<template v-if="change!=null">，较上一交易日{{change===0?'持平':(change>0?'增加':'减少')+yi(Math.abs(change))+'元'}}</template>。沪深成交样本中，{{r.up}} 只上涨，{{r.flat}} 只平盘，{{r.down}} 只下跌，涨跌幅中位数为 {{pct(r.median)}}。<template v-if="strong.length">{{strong.map(s=>s.name).join('、')}}涨幅居前。</template></p>
          <div class="track"><span v-for="v in [r.up,r.flat,r.down]" :style="{flex:v}"></span></div>
        </div>
        <div class="recap-indices">
          <button v-for="i in r.indices" @click="$emit('index',i.code)">
            <span>{{i.name}}</span><b :class="tone(i.pct)">{{num(i.price)}}</b><span :class="tone(i.pct)">{{pct(i.pct)}}</span>
          </button>
        </div>
        <div class="recap-columns">
          <div>
            <article>
              <h2><button class="event-entry" @click="openEvents">重大事件 <small>查看全部</small><i-c n="ChevronRight" :s="16"></i-c></button></h2>
              <a class="recap-event" v-for="e in r.events" :href="e.url" target="_blank" rel="noopener noreferrer">
                <small>{{e.time.slice(11)}}<br>{{e.topic}}</small>
                <span>{{e.title}}<small>{{e.source}}</small></span><i-c n="ArrowUpRight" :s="15"></i-c>
              </a>
              <p v-if="!r.events?.length">暂无可核对的当日要闻</p>
            </article>
            <article>
              <h2>行业表现 <small>等权涨跌幅</small></h2>
              <div class="recap-sector"><small>行业</small><small>涨跌幅</small><small>上涨 / 样本</small><small>成交额首位</small></div>
              <div class="recap-sector" v-for="s in sectors">
                <span>{{s.name}}</span><b :class="tone(s.pct)">{{pct(s.pct)}}</b>
                <span>{{s.up}} / {{s.count}}</span>
                <button @click="$emit('stock',s.leader.code)">{{s.leader.name}}</button>
              </div>
            </article>
          </div>
          <div>
            <article class="recap-next">
              <h2>明日重点关注 <small>下一交易日</small></h2>
              <h3>成交与涨跌家数</h3>
              <p>以今日成交额 {{yi(r.flow.amount)}}元为参照，观察午后成交能否放大、上涨占比能否超过今天的 {{(100*r.up/total).toFixed(1)}}%。若指数走高而上涨占比下降，留意涨势是否集中在少数权重股。</p>
              <template v-if="strong.length">
                <h3>{{strong[0].name}}的强势能否延续</h3>
                <p>今天板块上涨 {{strong[0].up}} 家，共 {{strong[0].count}} 家。开盘后半小时，观察成交额居首的 <button @click="$emit('stock',strong[0].leader.code)">{{strong[0].leader.name}}</button> 与板块是否同步走强。若只剩个别股票上涨，关注分化风险。</p>
              </template>
              <template v-if="leaders.length">
                <h3>高位连板股的开盘表现</h3>
                <p>关注 <button @click="$emit('stock',leaders[0].code)">{{leaders[0].name}}</button>（{{leaders[0].streak}} 连板）高开后能否守住开盘价。若高位股集体回落，观察低位首板能否接力。</p>
              </template>
              <h3 v-else>弱势行业能否企稳</h3>
              <p v-if="!leaders.length">留意{{r.sectors.slice(-2).map(s=>s.name).join('、')}}的上涨家数是否回升，以及板块跌幅能否收窄。</p>
            </article>
            <article>
              <h2>短线情绪 <small>不含 ST</small></h2>
              <div class="recap-metrics">
                <div v-for="(label,key) in {ZT:'涨停',ZB:'炸板',DT:'跌停'}">{{label}}<b :class="{up:key==='ZT',down:key==='DT'}">{{limits[key]?.length??'—'}}</b></div>
                <div>封板率<b>{{seal||'—'}}</b></div>
              </div>
              <button class="recap-leader" v-for="s in leaders" @click="$emit('stock',s.code)">
                {{s.name}}<small>{{s.code}}</small><b class="push up">{{s.streak}} 连板</b><i-c n="ChevronRight" :s="14"></i-c>
              </button>
              <button class="recap-link" @click="$emit('view','short')">最新短线行情 <i-c n="ChevronRight" :s="14"></i-c></button>
            </article>
          </div>
        </div>
      </section>
      <footer>{{r.day}} 收盘 · 腾讯行情、东方财富股池及新闻 · 行业至少 5 只样本 · 关注项按收盘数据生成，仅供研究</footer>
    </template>
  </main>`,
};
