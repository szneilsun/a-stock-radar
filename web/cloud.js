const cloudColors = ['#006c43', '#007b4e', '#21785a', '#326454', '#414b57', '#87464e', '#ab3946', '#c72839', '#d01d33'];
function tileColor(p) {
  const a = Math.abs(p);
  return cloudColors[4 + Math.sign(p) * (a >= 5 ? 4 : a >= 3 ? 3 : a >= 1 ? 2 : 1)];
}

const marketCloud = {
  props: ['stocks', 'sector', 'sectors', 'stamp', 'watchlist', 'query', 'weight', 'favorites', 'coloring', 'auto'],
  emits: ['sector', 'stock', 'back', 'list', 'update:weight', 'update:query', 'update:favorites', 'update:coloring'],
  data: () => ({
    weights: { floatCap: '流通市值', totalCap: '总市值', amount: '成交额' },
    colors: cloudColors,
    scale: 1,
    full: false,
    hover: null,
    tip: {},
    flows: null,
    waiting: false,
    modes: { pct: '涨跌幅', main: '主力净额', super: '超大单净额' },
  }),
  computed: {
    dark: () => darkTheme.value,
    scope() {
      const q = this.query.trim().toUpperCase();
      return this.stocks.filter(
        (s) =>
          (!this.sector || s.sector === this.sector) &&
          (!this.favorites || this.watchlist.includes(s.code)) &&
          stockMatch(s, q, s.sector),
      );
    },
    key() {
      return this.scope.some((s) => s[this.weight] > 0) ? this.weight : 'amount';
    },
    funded() {
      return this.coloring !== 'pct';
    },
    rows() {
      const rows = this.scope.filter((s) => s[this.key] > 0);
      if (!this.funded) return rows;
      const map = new Map((this.flows?.items || []).map((s) => [s.code, s[this.coloring]]));
      return rows.filter((s) => Number.isFinite(map.get(s.code))).map((s) => ({ ...s, net: map.get(s.code) }));
    },
    rising() {
      return this.rows.filter((s) => this.value(s) > 0).length;
    },
    falling() {
      return this.rows.filter((s) => this.value(s) < 0).length;
    },
    legend() {
      return this.funded
        ? ['≤-10', '-5', '-1', '<0', '0', '>0', '+1', '+5', '≥10']
        : ['≤-5', '-3', '-1', '<0', '0', '>0', '+1', '+3', '≥5'];
    },
    filterKey() {
      return JSON.stringify([this.sector, this.query, this.favorites, this.key]);
    },
  },
  template: `
    <main class="cloud">
      <div class="cloud-tools">
        <button @click="$emit('back')" title="返回市场总览"><i-c n="ChevronLeft"></i-c>板块云图</button>
        <select :value="sector" @change="$emit('sector',$event.target.value)" aria-label="行业板块">
          <option value="">全部行业</option><option v-for="s in sectors" :key="s">{{s}}</option>
        </select>
        <select :value="coloring" @change="$emit('update:coloring',$event.target.value)" aria-label="颜色指标">
          <option v-for="(label,k) in modes" :value="k">{{label}}</option>
        </select>
        <div class="segments">
          <button v-for="(name,k) in weights" :class="{on:key===k}" @click="$emit('update:weight',k)"
            :disabled="!stocks.some(s=>s[k]>0)" :title="'面积按'+name">{{name}}</button>
        </div>
        <label class="search"><i-c n="Search"></i-c><input type="search" placeholder="股票、代码或行业" :value="query" @input="$emit('update:query',$event.target.value)"></label>
        <button :class="{gold:favorites}" :aria-pressed="favorites" @click="$emit('update:favorites',!favorites)" title="仅看自选"><i-c n="Star"></i-c>自选</button>
        <button v-if="sector" @click="$emit('list')">成分股列表<i-c n="ChevronRight" :s="14"></i-c></button>
        <div class="cloud-actions">
          <button @click="zoomBy(0.67)" title="缩小" :disabled="scale<=1"><i-c n="Minus"></i-c></button>
          <button @click="reset" title="复位">{{Math.round(scale*100)}}%</button>
          <button @click="zoomBy(1.5)" title="放大" :disabled="scale>=32"><i-c n="Plus"></i-c></button>
          <button @click="download" title="下载云图" :disabled="!rows.length"><i-c n="Download"></i-c></button>
          <button @click="fullscreen" :title="full?'退出全屏':'全屏查看'"><i-c :n="full?'Minimize2':'Maximize2'"></i-c></button>
        </div>
      </div>
      <div class="cloud-info">
        <b>{{sector||'沪深 A 股'}} · {{rows.length}} 只</b>
        <span>{{funded?'流入':'涨'}} {{rising}}</span>平 {{rows.length-rising-falling}}<span>{{funded?'流出':'跌'}} {{falling}}</span>
        <small v-if="scope.length>rows.length&&!waiting">{{scope.length-rows.length}} 只缺少数据</small>
        <div class="cloud-legend"><b v-for="(c,i) in colors" :style="{background:c}">{{legend[i]}}</b>{{funded?'千万':'%'}}</div>
        <small v-if="funded">{{flows?.source}} {{flows?.stale?'缓存':''}} {{flows?.fetchTimeOnly?'获取于':''}} {{flows?.at}}</small>
        <small v-else>{{stamp}}</small>
      </div>
      <div class="cloud-body" ref="body">
        <canvas ref="canvas" @mousemove="point" @mouseleave="hover=null" @click="choose" aria-label="行业与个股涨跌云图"></canvas>
        <div v-if="!rows.length" class="cloud-empty">{{waiting?'正在获取资金数据…':funded?'暂无匹配的'+modes[coloring]:stocks.length?'当前范围无匹配股票':'暂无行情'}}
          <button v-if="funded&&coloring==='main'&&flows?.items?.some(s=>s.super!=null)" @click="$emit('update:coloring','super')">查看超大单净额</button>
        </div>
        <div class="cloud-tip" v-if="hover" :style="tip">
          <b>{{hover.name}} {{hover.code||''}}</b>
          <div v-if="funded">{{modes[coloring]}} {{money(hover.net)}}元</div>
          <div v-if="hover.code">{{hover.sector}} · {{num(hover.price)}} 元</div>
          <div>{{hover.code?'涨跌幅':'等权涨跌'}} <strong>{{pct(hover.pct)}}</strong></div>
          <div>{{weights[key]}} {{money(hover[key])}}元</div>
          <div v-if="hover.code&&key!=='amount'">成交额 {{money(hover.amount)}}元</div>
        </div>
      </div>
    </main>`,
  mounted() {
    if (this.funded) this.loadFlow();
    this.timer = setInterval(() => {
      if (this.funded && this.auto && !document.hidden) this.loadFlow();
    }, 90000);
    const { select, zoom } = cloudD3;
    this.surface = select(this.$refs.canvas);
    this.behavior = zoom()
      .scaleExtent([1, 32])
      .clickDistance(4)
      .on('zoom', (e) => {
        this.transform = e.transform;
        this.scale = e.transform.k;
        this.hover = null;
        this.paint();
      });
    this.surface.call(this.behavior).on('dblclick.zoom', null);
    this.observer = new ResizeObserver(() => this.layout(true));
    this.observer.observe(this.$refs.body);
    document.addEventListener('fullscreenchange', this.screenChanged);
  },
  beforeUnmount() {
    clearInterval(this.timer);
    this.observer.disconnect();
    this.surface.on('.zoom', null);
    document.removeEventListener('fullscreenchange', this.screenChanged);
  },
  watch: {
    dark: 'paint',
    rows() {
      this.layout(this.lastFilter !== this.filterKey);
    },
    coloring() {
      if (this.funded) this.loadFlow();
    },
  },
  methods: {
    async loadFlow() {
      if (this.waiting) return;
      this.waiting = true;
      try {
        this.flows = Vue.markRaw(await api('funds?kind=stocks'));
      } catch {
        if (this.flows) this.flows = { ...this.flows, stale: true };
      } finally {
        this.waiting = false;
      }
    },
    value(d) {
      return this.funded ? d.net : d.pct;
    },
    displayValue(d) {
      return this.funded ? money(d.net) : pct(d.pct);
    },
    color(d) {
      if (!this.funded) return tileColor(d.pct);
      const n = Math.abs(d.net);
      return this.colors[4 + Math.sign(d.net) * (n >= 1e8 ? 4 : n >= 5e7 ? 3 : n >= 1e7 ? 2 : 1)];
    },
    num: (x) => num(x),
    money: (x) => money(x),
    pct: (x) => pct(x),
    screenChanged() {
      this.full = document.fullscreenElement === this.$el;
    },
    async fullscreen() {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await this.$el.requestFullscreen();
      } catch {
        this.$el.classList.toggle('expanded');
        this.full = !this.full;
      }
    },
    download() {
      const link = document.createElement('a');
      link.href = this.$refs.canvas.toDataURL();
      link.download = `${this.sector || '沪深'}云图-${this.stamp.slice(0, 10)}.png`;
      link.click();
    },
    zoomBy(k) {
      this.surface.call(this.behavior.scaleBy, k);
    },
    reset() {
      this.surface.call(this.behavior.transform, cloudD3.zoomIdentity);
    },
    layout(reset) {
      const { hierarchy, treemap } = cloudD3;
      const { clientWidth: w, clientHeight: h } = this.$refs.body;
      if (!w || !h) return;
      this.lastFilter = this.filterKey;
      this.hover = null;
      const canvas = this.$refs.canvas;
      const ratio = Math.min(devicePixelRatio, 2);
      canvas.width = w * ratio;
      canvas.height = h * ratio;
      this.ctx = canvas.getContext('2d');
      this.ctx.scale(ratio, ratio);
      this.behavior.translateExtent([
        [0, 0],
        [w, h],
      ]);
      const groups = new Map();
      for (const s of this.rows) {
        const name = s.sector || '未分类';
        if (!groups.has(name)) groups.set(name, { name, children: [], pct: 0, net: 0 });
        const group = groups.get(name);
        group.children.push(s);
        group.pct += s.pct;
        group.net += s.net || 0;
      }
      const root = hierarchy({ children: this.sector ? this.rows : [...groups.values()] })
        .sum((d) => (d.code ? d[this.key] : 0))
        .sort((a, b) => b.value - a.value);
      treemap()
        .size([w, h])
        .paddingInner((n) => (n.depth === 0 && !this.sector ? 2 : 0))(root);
      this.boxes = root.descendants().slice(1);
      for (const n of this.boxes) {
        if (n.children) {
          n.data.pct /= n.children.length;
          n.data[this.key] = n.value;
        }
      }
      if (reset || !this.transform) this.reset();
      else this.paint();
    },
    paint() {
      if (!this.boxes) return;
      const ctx = this.ctx,
        { x, y, k } = this.transform;
      const { clientWidth: w, clientHeight: h } = this.$refs.body;
      ctx.fillStyle = this.dark ? '#101822' : '#f4f6f9';
      ctx.fillRect(0, 0, w, h);
      ctx.textBaseline = 'middle';
      this.targets = [];
      for (const n of this.boxes) {
        const d = n.data,
          l = Math.round(n.x0 * k + x),
          r = Math.round(n.x1 * k + x);
        // Keep industry headers in screen pixels as the stock rectangles zoom.
        const group = n.depth === 2 ? n.parent : n;
        const span = group.y1 - group.y0;
        const head = group.children ? Math.min(19, span * k * 0.3) : 0;
        const screenY = (v) => Math.round(v * k + y + (n.depth === 2 && span ? (head * (group.y1 - v)) / span : 0));
        const t = screenY(n.y0),
          b = screenY(n.y1);
        if (l >= w || t >= h || r <= 0 || b <= 0 || r <= l || b <= t) continue;
        const width = r - l,
          height = b - t,
          cx = l + width / 2,
          cy = t + height / 2;
        this.targets.push({ l, t, r, b, d });
        ctx.fillStyle = n.children ? (this.dark ? '#263445' : '#e4eaf2') : this.color(d);
        ctx.fillRect(l, t, width - (width > 5 ? 1 : 0), height - (height > 5 ? 1 : 0));
        ctx.fillStyle = n.children && !this.dark ? '#172538' : '#fff';
        if (n.children) {
          if (head < 12 || width < 28) continue;
          ctx.font = '600 12px sans-serif';
          ctx.textAlign = 'left';
          const name = d.name + '  ' + this.displayValue(d);
          ctx.fillText(ctx.measureText(name).width + 10 < width ? name : d.name, l + 4, t + head / 2, width - 8);
          continue;
        }
        const size = Math.min(26, Math.floor((width - 5) / d.name.length), Math.floor(height / 1.45));
        if (size < 10) continue;
        const step = Math.round(size * 1.28);
        const lines = height >= step * 3.3 && width > 85 ? 3 : height >= step * 2.1 && width >= 45 ? 2 : 1;
        const top = cy - ((lines - 1) * step) / 2;
        ctx.textAlign = 'center';
        ctx.font = `600 ${size}px sans-serif`;
        ctx.fillText(d.name, cx, top, width - 4);
        ctx.font = `${Math.max(10, size - 1)}px sans-serif`;
        if (lines >= 2) ctx.fillText(this.displayValue(d), cx, top + step, width - 5);
        if (lines === 3) ctx.fillText(num(d.price), cx, top + step * 2, width - 5);
      }
    },
    hit(e) {
      const { offsetX: x, offsetY: y } = e;
      return this.targets?.findLast((a) => x >= a.l && x < a.r && y >= a.t && y < a.b)?.d;
    },
    point(e) {
      if (e.buttons) return;
      this.hover = this.hit(e);
      const { clientWidth: w, clientHeight: h } = this.$refs.body;
      this.tip = {
        left: Math.max(0, Math.min(e.offsetX + 14, w - 218)) + 'px',
        top: Math.max(0, Math.min(e.offsetY + 15, h - 160)) + 'px',
      };
    },
    choose(e) {
      const d = this.hit(e);
      if (d) this.$emit(d.code ? 'stock' : 'sector', d.code || d.name);
    },
  },
};
