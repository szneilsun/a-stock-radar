const { createApp, h, markRaw } = Vue;
const initials = Vue.shallowRef({});
function stockMatch(row, query, ...extra) {
  const q = query.trim().toLowerCase();
  return (
    !q ||
    [row.name, row.code, initials.value[row.code], ...extra].some(
      (v) => v != null && String(v).toLowerCase().includes(q),
    )
  );
}
// iOS can retain its input-focus zoom after blur. Reset only after a search
// completes, then restore the viewport policy so pinch zoom remains available.
function finishSearchViewport() {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  if (active?.matches?.('input[type="search"]')) active.blur();
  if (typeof window === 'undefined' || !window.matchMedia('(pointer: coarse)').matches ||
      !(window.visualViewport?.scale > 1.01)) return;
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta || meta.dataset.searchReset) return;
  const original = meta.getAttribute('content');
  const reset = (original || 'width=device-width').split(',')
    .filter(part => !/^\s*(?:initial-scale|maximum-scale)\s*=/i.test(part))
    .concat(['initial-scale=1', 'maximum-scale=1']).join(',');
  meta.dataset.searchReset = '1';
  meta.setAttribute('content', reset);
  window.setTimeout(() => {
    if (meta.getAttribute('content') === reset) {
      if (original === null) meta.removeAttribute('content');
      else meta.setAttribute('content', original);
    }
    delete meta.dataset.searchReset;
  }, 250);
}
// Save identifiers and names only; historical quotes must not appear as live prices.
function readSearchHistory() {
  try {
    const rows = JSON.parse(localStorage.getItem('radarSearchHistory') || '[]');
    if (!Array.isArray(rows)) return [];
    const seen = new Set();
    return rows.filter(r => r && typeof r.code === 'string' &&
      /^(?:\d{5,6}|[A-Z][A-Z0-9.\-]{0,14})$/.test(r.code) &&
      !seen.has(r.code) && seen.add(r.code)).slice(0, 5)
      .map(r => ({code:r.code, name:typeof r.name === 'string' ? r.name : r.code}));
  } catch { return []; }
}
const red = '#e74850',
  green = '#079b79',
  gray = '#97a2b2';
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : '');
const num = (x, suffix = '') => (x == null ? '—' : Number(x).toFixed(2) + suffix);
const signed = (x) => (x > 0 ? '+' : '') + num(x);
const pct = (x) => (x == null ? '—' : signed(x) + '%');
const money = (x) =>
  x == null ? '—' : Math.abs(x) >= 1e8 ? num(x / 1e8, '亿') : Math.abs(x) >= 1e4 ? num(x / 1e4, '万') : num(x);
function indexSparkStyle(color) {
  return {
    lineStyle: { color, width: 1.8 },
    areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
      colorStops: [{ offset: 0, color: color + '48' }, { offset: 1, color: color + '02' }] } },
  };
}
// Fixed percentage-point bands: comparable across days, not normalized to today's extremes.
function sectorHeatStyle(change) {
  if (!Number.isFinite(change) || change === 0) return { color: '#e5e7eb', text: '#263244' };
  const magnitude = Math.abs(change);
  const level = [0.5, 1, 2, 3, 5].filter((edge) => magnitude >= edge).length;
  const palette = change < 0
    ? ['#ecfdf5', '#a7f3d0', '#6ee7b7', '#059669', '#047857', '#064e3b']
    : ['#fff1f2', '#fecdd3', '#fda4af', '#e11d48', '#be123c', '#881337'];
  const color = palette[level];
  // Choose the higher contrast text color, including for pale small-move blocks.
  const rgb = color.slice(1).match(/../g).map((hex) => {
    const c = parseInt(hex, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  return { color, text: luminance > 0.179 ? '#111111' : '#ffffff' };
}
const fields = {
  name: '股票名称',
  sector: '所属板块',
  price: '最新价',
  pct: '涨跌幅',
  change: '涨跌额',
  amount: '成交额',
  turnover: '换手率',
  main: '主力净流入',
  floatCap: '流通市值',
  totalCap: '总市值',
  pct5: '5日涨幅',
  pct10: '10日涨幅',
  dark: '当日暗盘',
  dark3: '3 日暗盘',
  dark5: '5 日暗盘',
  light: '当日明盘',
  ratio: '暗盘占比',
  total: '主力净流入',
  gs: 'GS 信号',
  activity: '机构活跃度',
  power: '资金威力值',
  streak: '连续流入',
  time: '指标时间',
};
const cols = (str) => str.split(' ').map((k) => [k, fields[k]]);
const core = 'name price pct ';
const overview = 'name price pct change amount turnover floatCap sector dark activity gs';
const boards = {
  all: '全部市场',
  sh: '沪市',
  sz: '深市',
  bj: '北交所',
  main: '沪深主板',
  shmain: '沪市主板',
  szmain: '深市主板',
  star: '科创板',
  growth: '创业板',
};
function listingOf(code) {
  if (code.startsWith('920')) return { market: 'bj', badge: '北', exchange: '北京证券交易所' };
  const sh = code.startsWith('6');
  const board = code.startsWith('68') ? 'star' : code.startsWith('30') ? 'growth' : sh ? 'shmain' : 'szmain';
  return {
    market: sh ? 'sh' : 'sz',
    badge: sh ? '沪' : '深',
    exchange: sh ? '上海证券交易所' : '深圳证券交易所',
    board,
    label: board.endsWith('main') ? '主板' : boards[board],
  };
}
const indicator = core + 'gs activity dark dark3 dark5 sector';
const darkCols = core + 'dark dark3 dark5 ratio power streak light total';
const axis = {
  axisLabel: { color: '#808b9b', fontSize: 11 },
  axisLine: { show: false },
  axisTick: { show: false },
};
const tooltip = {
  renderMode: 'richText',
  backgroundColor: '#172638',
  borderWidth: 0,
  textStyle: { color: '#fff', fontSize: 12 },
  confine: true,
};
// A free-moving horizontal price reference, independent of the series price.
function priceCrosshair(format = num) {
  return {
    show: true,
    snap: false,
    triggerTooltip: false,
    lineStyle: { color: darkTheme.value ? '#c1cedd' : '#526174', width: 1, type: 'dashed' },
    label: {
      show: true,
      precision: 2,
      backgroundColor: '#34465c',
      color: '#fff',
      fontSize: 11,
      padding: [4, 6],
      formatter: ({ value }) => format(value),
    },
  };
}
const crossTooltip = () => ({
  type: 'cross',
  snap: false,
  crossStyle: { color: darkTheme.value ? '#c1cedd' : '#526174', width: 1, type: 'dashed' },
});
const today = () => new Date(Date.now() + 28800000).toISOString().slice(0, 10);
// Retain both session endpoints but omit the 90-minute lunch break.
const slots = [570, 780].flatMap((start) =>
  Array.from({ length: 121 }, (_, i) => new Date((start + i) * 60000).toISOString().slice(11, 16)),
);
// Minute MACD (12, 26, 9), seeded with the first traded price of the session.
// Missing/future slots stay empty and do not advance the EMA state.
function minuteMacd(values) {
  let fast, slow, signal = 0;
  return values.map((point) => {
    if (!point || !Number.isFinite(point.price)) return null;
    const price = point.price;
    fast = fast == null ? price : fast + (price - fast) * (2 / 13);
    slow = slow == null ? price : slow + (price - slow) * (2 / 27);
    const dif = fast - slow;
    signal += (dif - signal) * (2 / 10);
    return { dif, dea: signal, macd: 2 * (dif - signal) };
  });
}
// Shared fine-grained scale for minute and candle MACD panels.
function macdScale(macd) {
  // Use finer, data-fitted ticks so small intraday moves remain readable.
  const macdValues = macd.filter(Boolean).flatMap((m) => [m.dif, m.dea, m.macd]);
  const macdLow = Math.min(0, ...macdValues);
  const macdHigh = Math.max(0, ...macdValues);
  const macdRange = macdHigh - macdLow || 0.006;
  const rawInterval = (macdRange * 1.12) / 6;
  const magnitude = 10 ** Math.floor(Math.log10(rawInterval));
  const tickFactor = [1, 2, 2.5, 5, 10].find((n) => n * magnitude >= rawInterval);
  const macdInterval = tickFactor * magnitude;
  const macdMin = Math.floor((macdLow - macdRange * 0.06) / macdInterval) * macdInterval;
  const macdMax = Math.ceil((macdHigh + macdRange * 0.06) / macdInterval) * macdInterval;
  const macdPrecision = Math.min(6, Math.max(3, -Math.floor(Math.log10(macdInterval)) + (tickFactor === 2.5 ? 1 : 0)));
  const macdNum = (v) => Number(v).toFixed(macdPrecision);
  return { min: macdMin, max: macdMax, interval: macdInterval, format: macdNum };
}
function minuteOption({ points, previous }) {
  const dark = darkTheme.value;
  const blue = dark ? '#6bb6ff' : '#246fe5',
    gold = dark ? '#ffc15b' : '#bc7300';
  const byTime = new Map(points.map((p) => [p.time, p]));
  const values = slots.map((t) => byTime.get(t));
  const macd = minuteMacd(values);
  const latestMacd = macd.filter(Boolean).at(-1);
  const { min: macdMin, max: macdMax, interval: macdInterval, format: macdNum } = macdScale(macd);
  const purple = dark ? '#cb9bff' : '#8550c8';
  // Fit both curves in whole-cent ticks. A gap from yesterday need not occupy half the plot.
  const prices = points.flatMap((p) => [p.price, p.avg ?? p.price]);
  const low = Math.min(...prices),
    high = Math.max(...prices);
  const padding = Math.max(0.01, (high - low) * 0.07);
  const step = Math.ceil(((high - low + 2 * padding) * 100) / 4) / 100;
  const min = Math.max(0, Math.floor(((high + low) / 2 - 2 * step) * 100) / 100);
  const max = min + 4 * step;
  const timeAxis = (gridIndex) => ({
    ...axis,
    type: 'category',
    data: slots,
    gridIndex,
    boundaryGap: false,
    axisLabel: {
      ...axis.axisLabel,
      show: gridIndex === 2,
      interval: (i) => [0, 60, 120, 181, 241].includes(i),
      formatter: (t) => (t === '11:30' ? '11:30/13:00' : t),
      hideOverlap: true,
    },
    splitLine: { show: true, interval: (i) => [60, 120, 181].includes(i), lineStyle: { color: '#ecf0f6' } },
    axisPointer: { label: { show: false } },
  });
  const scale = (percent) => ({
    ...axis,
    type: 'value',
    gridIndex: 0,
    min,
    max,
    interval: step,
    axisPointer: priceCrosshair((v) => percent ? pct((v / previous - 1) * 100) : num(v)),
    axisLabel: {
      fontSize: 10,
      margin: 5,
      color: (v) =>
        Math.abs(v - previous) < 1e-6
          ? dark
            ? '#c8d3df'
            : '#536477'
          : v > previous
            ? dark
              ? '#ff7781'
              : '#c02034'
            : dark
              ? '#4adeac'
              : '#006c50',
      formatter: (v) => (percent ? (Math.abs(v - previous) < 1e-6 ? '0.00%' : pct((v / previous - 1) * 100)) : num(v)),
    },
    splitLine: { show: !percent, lineStyle: { color: '#e7edf4' } },
  });
  let prior = previous;
  const volume = values.map((p) => {
    if (!p) return null;
    const color = p.price === prior ? gray : p.price > prior ? red : green;
    prior = p.price;
    return { value: p.volume, itemStyle: { color } };
  });
  return {
    animation: false,
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: {
      ...tooltip,
      trigger: 'axis',
      axisPointer: crossTooltip(),
      formatter: (items) => {
        const p = values[items[0]?.dataIndex];
        const m = macd[items[0]?.dataIndex];
        return p
          ? `${p.time}\n分时价  ${num(p.price)}   ${pct((p.price / previous - 1) * 100)}${p.avg == null ? '' : '\n均价    ' + num(p.avg)}\n成交量  ${p.volume} 手${m ? '\nMACDFS(12,26,9)\nDIF  ' + macdNum(m.dif) + '   DEA  ' + macdNum(m.dea) + '   MACD  ' + macdNum(m.macd) : ''}`
          : '';
      },
    },
    grid: [
      { top: 14, height: 280 },
      { top: 342, height: 100 },
      { top: 510, height: 150 },
    ].map((g) => ({ ...g, left: 51, right: 49 })),
    title: [
      { text: '成交量（手）', top: 308, left: 0, textStyle: { fontSize: 11, color: '#758396' } },
      {
        text: 'MACDFS(12,26,9)', top: 464, left: 0,
        subtext: latestMacd
          ? `{dif|DIF ${macdNum(latestMacd.dif)}}  {dea|DEA ${macdNum(latestMacd.dea)}}  {macd|MACD ${macdNum(latestMacd.macd)}}`
          : '',
        itemGap: 4,
        textStyle: { fontSize: 11, color: '#758396' },
        subtextStyle: {
          fontSize: 10,
          rich: { dif: { color: gold }, dea: { color: purple }, macd: { color: latestMacd?.macd >= 0 ? red : green } },
        },
      },
    ],
    xAxis: [timeAxis(0), timeAxis(1), timeAxis(2)],
    yAxis: [
      scale(false),
      scale(true),
      {
        ...axis,
        type: 'value',
        gridIndex: 1,
        min: 0,
        splitNumber: 2,
        axisLabel: { ...axis.axisLabel, formatter: (v) => (v >= 10000 ? +(v / 10000).toFixed(1) + '万' : v) },
        splitLine: { lineStyle: { color: '#edf1f5' } },
      },
      {
        ...axis,
        type: 'value', gridIndex: 2,
        min: macdMin, max: macdMax, interval: macdInterval,
        axisLabel: { ...axis.axisLabel, fontSize: 10, formatter: macdNum },
        splitLine: { lineStyle: { color: '#edf1f5' } },
      },
    ],
    series: [
      {
        type: 'line',
        name: '分时价',
        data: values.map((p) => p?.price ?? null),
        showSymbol: points.length === 1,
        color: blue,
        lineStyle: { width: 1.7 },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: '#246fe52b' },
            { offset: 1, color: '#246fe502' },
          ]),
        },
        markLine: {
          symbol: 'none',
          silent: true,
          label: { show: false },
          lineStyle: { color: gray, type: 'dashed' },
          data: previous >= min && previous <= max ? [{ yAxis: previous }] : [],
        },
      },
      {
        type: 'line',
        name: '均价',
        color: gold,
        lineStyle: { width: 1.6 },
        showSymbol: false,
        data: values.map((p) => p?.avg ?? null),
      },
      { type: 'bar', name: '成交量', data: volume, xAxisIndex: 1, yAxisIndex: 2, barWidth: '75%' },
      {
        type: 'bar', name: 'MACD', xAxisIndex: 2, yAxisIndex: 3, barWidth: '65%',
        data: macd.map((m) => m && ({ value: m.macd, itemStyle: { color: m.macd >= 0 ? red : green } })),
        markLine: {
          symbol: 'none', silent: true, label: { show: false },
          lineStyle: { color: gray, type: 'dashed', width: 1 }, data: [{ yAxis: 0 }],
        },
      },
      ...[['DIF', 'dif', gold], ['DEA', 'dea', purple]].map(([name, key, color]) => ({
        type: 'line', name, color, xAxisIndex: 2, yAxisIndex: 3,
        data: macd.map((m) => m?.[key] ?? null), showSymbol: false, lineStyle: { width: 1.4 },
      })),
    ],
  };
}
async function api(path, body) {
  const resp = await fetch(
    '/api/' + path,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {},
  );
  const obj = await resp.json();
  if (!resp.ok) throw Error(obj.error || '请求失败');
  return obj;
}
let closedDates = [];
function marketTimer(callback) {
  let last = Date.now();
  return setInterval(() => {
    const now = Date.now();
    const shanghai = new Date(now + 8 * 3600000);
    const day = shanghai.getUTCDay();
    const minute = shanghai.getUTCHours() * 60 + shanghai.getUTCMinutes();
    const open = day > 0 && day < 6 && !closedDates.includes(shanghai.toISOString().slice(0, 10)) &&
      ((minute >= 570 && minute < 690) || (minute >= 780 && minute < 900));
    if (!open && now >= last && now - last < 29950) return;
    last = now;
    if (!document.hidden) callback();
  }, 5000);
}

function mergeMarket(previous, response) {
  if (!response.base) return response;
  const {base, order, changed, ...meta} = response;
  if (base !== previous.revision) throw Error('行情版本已变化，请刷新');
  const stocks = Object.keys(changed).length
    ? previous.stocks.map(row => changed[row.code] ? {...row, ...changed[row.code]} : row)
    : previous.stocks;
  if (!order) return {...previous, ...meta, stocks};
  const byCode = new Map(stocks.map(row => [row.code, row]));
  return {...previous, ...meta, stocks: order.map(code => byCode.get(code) || changed[code])};
}

const app = createApp({
  mixins: [marketViews, watchViews, themeControl],
  data: () => ({
    tabs: [
      ['市场总览', 'LayoutDashboard'],
      ['暗盘资金', 'Layers'],
      ['决策先锋', 'Activity'],
      ['智能股池', 'ScanLine'],
      ['自选监控', 'Star'],
      ['策略回测', 'FlaskConical'],
      ['资金中心', 'ChartNoAxesColumn'],
      ['盘后复盘', 'Clock3'],
      ['盘中新闻', 'Radar'],
      ['智能盯盘', 'Bell'],
      ['AI投研中心', 'Radar'],
    ],
    data: { stocks: [], indices: [], rules: {}, strategies: {}, feeds: {}, last: {} },
    tab: 0,
    usSearchItems: [],
    usSearchBusy: false,
    usSearchError: false,
    hkSearchItems: [],
    hkWatch: (() => { try { const codes=JSON.parse(localStorage.radarHKWatch||'[]'); return Array.isArray(codes)?[...new Set(codes.filter(c=>typeof c==='string'&&/^\d{5}$/.test(c)))]:[]; } catch { return []; } })(),
    hkSearchBusy: false,
    hkSearchError: false,
    listSearchOpen: false,
    globalHistory: readSearchHistory(),
    globalQuery: '',
    globalSearchOpen: false,
    globalSearchIndex: 0,
    labMode: 'lab',
    labTabs: { lab: '组合回测', signals: '信号统计', paper: '模拟交易', archive: '历史数据库' },
    cloudColor: 'pct',
    indicesOpen: false,
    indexList: { items: [] },
    indexBusy: false,
    indexError: '',
    indexQuery: '',
    indexMarket: '',
    indexQuote: null,
    indexScroll: 0,
    cloud: false,
    externalCloud: false,
    cloudMarket: 'a',
    cloudUrl: '',
    cloudSector: '',
    cloudWeight: 'floatCap',
    cloudQuery: '',
    cloudWatch: false,
    panel: '',
    upgrade: null,
    upgradeTag: '',
    upgradeBusy: false,
    upgradeNote: '',
    upgradeTimer: null,
    auto: localStorage.auto !== 'false',
    metric: '涨跌幅',
    q: '',
    sector: '',
    sectorQuery: '',
    sectorOpen: false,
    boards,
    board: 'all',
    boardPage: false,
    concept: '',
    conceptQuery: '',
    conceptOpen: false,
    conceptDate: '',
    groupsByCode: {},
    moreTags: false,
    news: { items: [] },
    newsBusy: false,
    newsError: '',
    choice: '',
    selected: '',
    strategy: 'triple',
    dir: -1,
    sort: 'amount',
    watchManual: localStorage.radarWatchManual === 'true',
    page: 1,
    code: '',
    beijingQuote: null,
    f10Open: false,
    bars: [],
    minutes: null,
    minuteBusy: false,
    minuteError: '',
    minuteRequest: 0,
    records: [],
    period: 60,
    showMacd: localStorage.radarMacd === 'true',
    showMa15: localStorage.radarMa15 === 'true',
    candleCursor: null,
    zoomEnd: null,
    zoomStart: null,
    narrowChart: window.innerWidth < 850,
    fundHistory: {},
    chartModes: { minute: '分时', five: '五日', day: '日K', week: '周K', month: '月K', year: '年K' },
    chartMode: 'minute',
    adjust: 'qfq',
    seriesBars: [],
    seriesBusy: false,
    seriesError: '',
    seriesRequest: 0,
    watch: JSON.parse(localStorage.radarWatch || '[]'),
    alerts: JSON.parse(localStorage.radarAlerts || '[]'),
    loading: false,
    running: false,
    busy: false,
    error: '',
    message: '',
    result: null,
    test: { local:true, code: '', start: today().slice(0, 4) + '-01-01', end: today(), days: 5 },
    details: cols('dark dark3 dark5 power gs activity light total ratio'),
    formulaRequest: 0,
    formulaError: '',
    formulaLabels: fields,
    formulaSyncBusy: false,
  }),
  computed: {
    listSearchHistory() {
      return (this.globalHistory || []).filter(r => /^\d{6}$/.test(r.code)).map(saved => ({
        ...saved, ...(this.listedStocks || []).find(r => r.code === saved.code),
      }));
    },
    globalResults() {
      const raw = this.globalQuery.trim().toLowerCase();
      const hkOnly = /^hk|\.hk$/.test(raw);
      const usOnly = /^us:/.test(raw);
      const q = raw.replace(/^hk/, '').replace(/\.hk$/, '').replace(/^us:/, '');
      if (!raw) return (this.globalHistory || []).map(saved => {
        const market = /^\d{5}$/.test(saved.code) ? 'HK' : /^[A-Z]/.test(saved.code) ? 'US' : 'A';
        const items = market === 'HK' ? this.hkSearchItems : market === 'US' ? this.usSearchItems : this.listedStocks;
        return {...saved, ...(items || []).find(r => r.code === saved.code), market};
      });
      if (!q) return [];
      const hk = (this.hkSearchItems || []).map((r) => ({...r, market:'HK'}));
      const us = (this.usSearchItems || []).map(r=>({...r,market:'US'}));
      const rank = (row) => {
        const values = [row.code, row.name, row.market === 'HK' || row.market === 'US' ? '' : initials.value[row.code]].map((v) => String(v || '').toLowerCase());
        return values.some((v) => v === q) ? 0 : values.some((v) => v.startsWith(q)) ? 1 : 2;
      };
      return (hkOnly ? hk : usOnly ? us : this.listedStocks.concat(hk, us)).filter((row) => row.market === 'HK' || row.market === 'US'
        ? (row.code + ' ' + row.name).toLowerCase().includes(q) : stockMatch(row, q))
        .sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code));
    },
    globalDirectCode() {
      const q = this.globalQuery.trim().toLowerCase().replace(/^hk/, '').replace(/\.hk$/, '');
      if (/^(?:us:)?[a-z][a-z0-9.\-]{0,14}$/i.test(this.globalQuery.trim()) && !/^hk/i.test(this.globalQuery.trim())) return this.globalQuery.trim().replace(/^us:/i,'').toUpperCase();
      return /^(?:\d{5}|(?:(?:00|30|60|68)\d{4}|920\d{3}))$/.test(q) ? q : '';
    },
    listedStocks() {
      return this.data.stocks.concat(this.data.listingExtra || []);
    },
    boardStocks() {
      if (this.board === 'all') return this.listedStocks;
      return this.listedStocks.filter(({ code }) => {
        const { market, board } = listingOf(code);
        return this.board === 'main' ? board?.endsWith('main') : this.board === market || this.board === board;
      });
    },
    conceptCounts() {
      const counts = Object.create(null);
      for (const { code } of this.boardStocks) {
        for (const n of this.groupsByCode[code] || []) counts[n] = (counts[n] || 0) + 1;
      }
      return counts;
    },
    conceptOptions() {
      const query = this.conceptQuery.toLowerCase();
      const counts = this.conceptCounts;
      return Object.keys(counts)
        .filter((n) => n.toLowerCase().includes(query))
        .sort(
          (a, b) =>
            Number(b.toLowerCase() === query) - Number(a.toLowerCase() === query) ||
            counts[b] - counts[a] ||
            a.localeCompare(b, 'zh'),
        );
    },
    isIndex() {
      return /^(sh|sz|bj)/.test(this.code);
    },
    filteredIndices() {
      const q = this.indexQuery.trim().toLowerCase();
      return this.indexList.items.filter(
        (i) => i.code.startsWith(this.indexMarket) && (i.code + i.name).toLowerCase().includes(q),
      );
    },
    indexReturns() {
      const price = this.headline.price;
      return [5, 10, 15, 30, 60, 120].map((n) => {
        const base = this.bars.at(-n - 1)?.close;
        return [n, price && base ? (price / base - 1) * 100 : null];
      });
    },
    stockConcepts() {
      return this.groupsByCode[this.code] || [];
    },
    stockHeaderQuote() {
      const date = this.minutes?.date || this.selected || this.data.day;
      const quoteDate = String(this.stock.asof || this.data.asof || this.data.day || '').slice(0, 10);
      const quote = !date || quoteDate === date ? this.stock : {};
      const bar = this.bars.at(-1);
      const latest = bar?.date === date ? bar : null;
      const previous = this.minutes?.previous ?? quote.previous;
      const price = this.headline.price;
      return {
        previous,
        change: Number.isFinite(price) && Number.isFinite(previous) && previous > 0
          ? price - previous : quote.change,
        open: quote.open ?? latest?.open,
        high: quote.high ?? latest?.high,
        low: quote.low ?? latest?.low,
        volume: quote.volume,
        amount: quote.amount,
        turnover: quote.turnover,
        totalCap: quote.totalCap,
        pe: quote.pe,
      };
    },
    stockHeaderFacts() {
      const q = this.stockHeaderQuote;
      const priceTone = value => Number.isFinite(value) && Number.isFinite(q.previous) && q.previous > 0
        ? tone(value - q.previous) : '';
      return [
        { label: '今开', value: num(q.open), tone: priceTone(q.open) },
        { label: '最高', value: num(q.high), tone: priceTone(q.high) },
        { label: '成交量', value: q.volume == null ? '—' : money(q.volume) + '手' },
        { label: '昨收', value: num(q.previous) },
        { label: '最低', value: num(q.low), tone: priceTone(q.low) },
        { label: '成交额', value: money(q.amount) },
        { label: '市盈率（TTM）', value: num(q.pe) },
        { label: '换手率', value: num(q.turnover, '%') },
        { label: '总市值', value: money(q.totalCap) },
      ];
    },
    stockHeaderIndustry() {
      const name = this.stock.sector;
      if (!name || ['其他', '未分类', '未知'].includes(name)) return null;
      return { name, pct: this.groups.find(group => group.name === name)?.pct };
    },
    stockHeaderConcepts() {
      const names = this.stockConcepts;
      const sums = new Map(names.map(name => [name, { sum: 0, count: 0 }]));
      // Same scope as the market heatmap: valid traded quotes, equal-weight mean.
      for (const row of this.priced) {
        for (const name of this.groupsByCode[row.code] || []) {
          const group = sums.get(name);
          if (!group || !Number.isFinite(row.pct)) continue;
          group.sum += row.pct;
          group.count++;
        }
      }
      return names.map(name => {
        const group = sums.get(name);
        return { name, pct: group.count ? group.sum / group.count : null, count: group.count };
      });
    },
    priceFacts() {
      const bar = this.bars.at(-1);
      const latest = bar?.date === (this.selected || this.minutes?.date || this.data.day) ? bar : null;
      if (this.isIndex) {
        const s = this.stock;
        return [
          ['今开', num(s.open ?? latest?.open)],
          ['最高', num(s.high ?? latest?.high)],
          ['最低', num(s.low ?? latest?.low)],
          ['昨收', num(s.previous ?? this.minutes?.previous)],
          ['成交额', money(s.amount)],
        ];
      }
      return [
        ['今开', num(latest?.open)],
        ['最高', num(latest?.high)],
        ['最低', num(latest?.low)],
        ['成交额', money(this.stock.amount)],
        ['换手率', num(this.stock.turnover, '%')],
      ];
    },
    chartBars() {
      return this.chartMode === 'day' && this.adjust === 'qfq' ? this.bars : this.seriesBars;
    },
    showSignals() {
      return this.chartMode === 'day' && this.records.length > 0;
    },
    candleReadout() {
      const i = this.candleCursor ?? this.zoomEnd ?? this.candle.xAxis[0].data.length - 1;
      const date = this.candle.xAxis[0].data[i];
      const row = this.records.find(r => r.date === date) || {};
      const main = this.fundHistory[date] ?? (this.stock.asof?.slice(0, 10) === date ? this.stock.main : null);
      const value = name => this.candle.series.find(s => s.name === name)?.data[i];
      return { i, date, row, main, volume: value('成交量（手）')?.value,
        dif: value('DIF'), dea: value('DEA'), macd: value('MACD')?.value };
    },
    activePeriod() {
      if (this.zoomEnd == null) return this.period;
      return this.zoomEnd === this.candle.xAxis[0].data.length - 1 ? this.zoomEnd - this.zoomStart + 1 : null;
    },
    candleHeight() {
      const last = this.candle.grid.at(-1);
      return last.top + last.height + 58;
    },
    activityRefs() {
      return this.candle.series.find(s => s.name === '活跃度')?.markLine.data || [];
    },
    signalNow() {
      const row = this.records.find(r=>r.date===(this.selected||this.data.day));
      return row ? {...this.stock,...row} : this.stock;
    },
    radarCharts() {
      const rows = this.records.filter(r=>r.leader!=null).slice(-this.period);
      if (!rows.length) return [];
      return [
        ['主力雷达','radar','leader','主力','retail','散户'],
        ['主力趋势雷达','trend','bb','BB','cc','CC'],
      ].map(([name,flag,key,label,key2,label2])=>{
        const last=rows.at(-1);
        const marks=rows.flatMap((r,i)=>r[flag] && r[key]!=null ? [{
          coord:[i,r[key]], value:r[flag],symbol:'circle',symbolSize:6,
          label:{show:rows.length<=60,position:'top',formatter:'{c}',color:darkTheme.value?'#f4ce7b':'#865300'},
        }] : []);
        const series = (field,title,color)=>({
          name:title,type:'line',showSymbol:false,color,data:rows.map(r=>r[field]??null),
        });
        const line=series(key,label,darkTheme.value?'#6bb6ff':'#246fe5');
        line.markPoint={data:marks};
        if(key==='bb') line.markLine={silent:true,symbol:'none',label:{show:false},data:[0.5,3.2].map(yAxis=>({yAxis}))};
        return {name,summary:`${label} ${num(last[key])} · ${label2} ${num(last[key2])} ${last[flag]||''}`,option:{
          animation:false,grid:{left:48,right:24,top:34,bottom:30},
          tooltip:{...tooltip,trigger:'axis',valueFormatter:v=>num(v)},
          xAxis:{...axis,type:'category',data:rows.map(r=>r.date),axisLabel:{...axis.axisLabel,formatter:v=>v.slice(5),hideOverlap:true}},
          yAxis:{...axis,type:'value',...(key==='bb'?{min:0,max:4}:{}),splitNumber:3,splitLine:{lineStyle:{color:darkTheme.value?'#35434d':'#e1e7ed'}}},
          series:[line,series(key2,label2,darkTheme.value?'#ffc15b':'#bc7300')],
        }};
      });
    },
    formulaLeaders() {
      if (this.tab || this.selected) return [];
      return [['dark','暗盘流入',1],['activity','机构活跃度',2]].map(([key,label,tab])=>({
        key,label,tab,items:this.data.stocks.filter(r=>r[key]>0).sort((a,b)=>b[key]-a[key]).slice(0,3)
      }));
    },
    fiveChart() {
      const points = this.seriesBars.flatMap((d) => d.points.map((p) => ({ ...p, date: d.date })));
      const dates = points.map((p) => p.date + ' ' + p.time);
      const boundary = (i) => !i || points[i].date !== points[i - 1].date;
      return {
        animation: false,
        axisPointer: { link: [{ xAxisIndex: 'all' }] },
        tooltip: { ...tooltip, trigger: 'axis', axisPointer: crossTooltip() },
        grid: [
          { top: 12, height: 280, left: 58, right: 12 },
          { top: 315, height: 105, left: 58, right: 12 },
        ],
        xAxis: [0, 1].map((i) => ({
          ...axis,
          type: 'category',
          gridIndex: i,
          data: dates,
          boundaryGap: false,
          axisLabel: { show: !!i, interval: boundary, formatter: (v) => v.slice(5, 10), hideOverlap: true },
          splitLine: { show: true, interval: boundary, lineStyle: { color: '#e6ebef' } },
        })),
        yAxis: [0, 1].map((i) => ({
          ...axis,
          type: 'value',
          scale: !i,
          gridIndex: i,
          splitNumber: i ? 2 : 4,
          axisPointer: priceCrosshair(i ? money : num),
          axisLabel: { ...axis.axisLabel, formatter: (v) => (i ? money(v) : num(v)) },
        })),
        series: [
          { type: 'line', name: '分时', showSymbol: false, color: '#168ae1', data: points.map((p) => p.price) },
          {
            type: 'bar',
            name: '成交量（手）',
            xAxisIndex: 1,
            yAxisIndex: 1,
            data: points.map((p, i) => ({
              value: p.volume,
              itemStyle: { color: p.price >= (points[i - 1]?.price ?? p.price) ? '#dc0025' : '#51c1a5' },
            })),
          },
        ],
      };
    },
    averages() {
      const result = {};
      for (const n of Object.keys(this.maColors).map(Number)) {
        let sum = 0;
        result[n] = this.chartBars
          .map((b, i) => {
            sum += b.close;
            if (i >= n) sum -= this.chartBars[i - n].close;
            return i + 1 < n ? null : +(sum / n).toFixed(3);
          })
          .slice(-250);
      }
      return result;
    },
    pageCaption() {
      if (this.tab === 4 && this.q) return '搜索全部行情，点星标添加自选';
      return this.tab === 0 ? '沪深北 A 股 · 按当前筛选显示' : '指标日期 ' + this.data.day;
    },
    fresh() {
      const t = Date.parse(this.data.asof?.replace(' ', 'T') + '+08:00');
      return this.data.trading && !this.data.lastCheck?.reason && Math.abs(Date.now() - t) < 60000;
    },
    marketSample() {
      return this.listedStocks;
    },
    priced() {
      return this.marketSample.filter((s) => Number.isFinite(s.pct) && s.price > 0 && s.amount > 0);
    },
    unpricedCount() {
      return this.marketSample.length - this.priced.length;
    },
    groups() {
      const map = new Map();
      for (const r of this.priced) {
        if (!r.sector || ['其他', '未分类', '未知'].includes(r.sector)) continue;
        if (!map.has(r.sector)) map.set(r.sector, { name: r.sector, count: 0, sum: 0, amount: 0 });
        const g = map.get(r.sector);
        g.count++;
        g.sum += r.pct;
        g.amount += r.amount || 0;
      }
      return [...map.values()].map((g) => ({ ...g, pct: g.sum / g.count })).sort((a, b) => b.amount - a.amount);
    },
    sectors() {
      return [...new Set(this.listedStocks.map((r) => r.sector).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b, 'zh'),
      );
    },
    sectorOptions() {
      const query = this.sectorQuery.trim().toLowerCase();
      return this.sectors.filter((name) => name.toLowerCase().includes(query));
    },
    sectorCount() {
      return Math.min(innerWidth < 600 ? 24 : 48, this.groups.length);
    },
    heatLegend() {
      return [-5, -3, -2, -1, -0.5, -0.1, 0, 0.1, 0.5, 1, 2, 3, 5].map((value) => ({
        value, color: sectorHeatStyle(value).color,
      }));
    },
    heatmap() {
      const list = this.groups.slice(0, this.sectorCount),
        max = list[0]?.amount || 1;
      return {
        animation: false,
        tooltip: {
          ...tooltip,
          formatter: ({ data: d }) => `${d.name} · ${d.count} 只\n等权涨跌 ${pct(d.pct)}\n成交额 ${money(d.amount)}`,
        },
        series: [
          {
            type: 'treemap',
            animation: false,
            width: '100%',
            height: '100%',
            roam: false,
            nodeClick: false,
            breadcrumb: { show: false },
            sort: 'desc',
            squareRatio: 1.15,
            itemStyle: { gapWidth: 3, borderWidth: 0, borderColor: '#fff', borderRadius: 3 },
            emphasis: { itemStyle: { borderColor: '#fff', colorSaturation: [0.5, 0.7] } },
            label: {
              show: true,
              position: 'inside',
              align: 'center',
              verticalAlign: 'middle',
              formatter: ({ data: d }) =>
                `{name|${d.name}}\n${this.metric === '涨跌幅' ? pct(d.pct) : money(d.amount)}`,
              fontSize: 12,
              lineHeight: 20,
              color: '#fff',
              rich: { name: { fontSize: 13, fontWeight: 600, color: '#fff' } },
            },
            data: list.map((g) => ({
              ...g,
              value: 0.17 + Math.pow(g.amount / max, 0.76),
              label: {
                color: sectorHeatStyle(g.pct).text,
                rich: { name: { color: sectorHeatStyle(g.pct).text } },
              },
              itemStyle: {
                color: sectorHeatStyle(g.pct).color,
              },
            })),
          },
        ],
      };
    },
    flow() {
      const r = this.data.marketTurnover;
      if (!r) return null;
      const diff = r.priorAmount > 0 ? r.amount - r.priorAmount : null;
      return {
        ...r,
        diff,
        change:
          diff == null
            ? '暂无同期数据'
            : diff === 0
              ? '持平 0.00%'
              : `${diff > 0 ? '放量' : '缩量'} ${(Math.abs(diff) / 1e8).toFixed(1)}亿  ${pct((diff / r.priorAmount) * 100)}`,
      };
    },
    breadth() {
      return [1, 0, -1].map((n) => this.priced.filter((x) => Math.sign(x.pct) === n).length);
    },
    medianChange() {
      const changes = this.priced.map((s) => s.pct).filter(Number.isFinite).sort((a, b) => a - b);
      if (!changes.length) return null;
      const middle = Math.floor(changes.length / 2);
      return changes.length % 2 ? changes[middle] : (changes[middle - 1] + changes[middle]) / 2;
    },
    histogram() {
      const counts = Array(9).fill(0);
      for (const { pct: x } of this.priced)
        counts[
          x <= -7 ? 0 : x <= -5 ? 1 : x <= -3 ? 2 : x < 0 ? 3 : x === 0 ? 4 : x < 3 ? 5 : x < 5 ? 6 : x < 7 ? 7 : 8
        ]++;
      const labels = ['≤-7', '-7~-5', '-5~-3', '-3~0', '0', '0~3', '3~5', '5~7', '≥7'];
      return {
        animation: false,
        grid: { top: 32, left: 5, right: 5, bottom: 28 },
        tooltip: { ...tooltip, formatter: (p) => `${p.name}%：${p.value} 只` },
        xAxis: {
          ...axis,
          type: 'category',
          data: labels,
          axisLabel: { ...axis.axisLabel, interval: 0, fontSize: 10 },
          axisLine: { show: true, lineStyle: { color: '#dfe4eb' } },
        },
        yAxis: {
          ...axis,
          axisLabel: { show: false },
          splitNumber: 5,
          splitLine: { lineStyle: { type: 'dashed', color: '#e9edf1' } },
        },
        series: [
          {
            type: 'bar',
            barWidth: '64%',
            barMinHeight: 2,
            data: counts.map((value, i) => ({
              value,
              itemStyle: { color: i === 4 ? gray : i > 4 ? red : green, borderRadius: [3, 3, 0, 0] },
            })),
            label: { show: true, position: 'top', color: '#546275', fontSize: 11 },
          },
        ],
      };
    },
    options() {
      return this.tab === 1
        ? ['资金全览', '抢筹榜', '出逃榜', '强度榜', '连续流入']
        : this.tab === 2
          ? ['全部信号', 'G 信号', 'S 信号', '活跃度 ≥ 6', '三指标共振']
          : Object.values(this.data.strategies);
    },
    columns() {
      if (this.tab === 4) return cols('name price pct amount main turnover floatCap totalCap sector pct5 pct10 dark dark3 dark5 activity gs');
      return cols([overview, darkCols, indicator, indicator][this.tab]);
    },
    filtered() {
      let list = this.tab === 0 || this.tab === 4 ? this.boardStocks : this.data.stocks;
      const c = this.choice;
      if (this.tab === 1)
        list = list.filter(
          (r) =>
            r.dark != null &&
            (c === '抢筹榜'
              ? r.dark > 0
              : c === '出逃榜'
                ? r.dark < 0
                : c === '连续流入'
                  ? r.streak >= 2
                  : c === '强度榜'
                    ? r.ratio != null
                    : true),
        );
      if (this.tab === 2)
        list = list.filter((r) =>
          c === 'G 信号'
            ? r.gs === 'G'
            : c === 'S 信号'
              ? r.gs === 'S'
              : c === '活跃度 ≥ 6'
                ? r.activity >= 6
                : c === '三指标共振'
                  ? r.pools.includes('triple')
                  : r.gs != null || r.activity != null,
        );
      if (this.tab === 3) list = list.filter((r) => r.pools.includes(this.strategy));
      if (this.tab === 4 && !this.q) list = list.filter((r) => this.watch.includes(r.code));
      list = list.filter(
        (r) =>
          (!this.sector || r.sector === this.sector) &&
          (!this.concept || this.groupsByCode[r.code]?.includes(this.concept)) &&
          stockMatch(r, this.q),
      );
      if (this.tab === 4) list = list.map((r) => this.watchQuote(r));
      const manualWatchOrder = this.tab === 4 && this.watchManual
        ? new Map(this.watch.map((code, index) => [code, index]))
        : null;
      list.sort((a, b) => {
        if (this.q) {
          const q = this.q.toLowerCase();
          const priority = Number(initials.value[b.code] === q) - Number(initials.value[a.code] === q);
          if (priority) return priority;
        }
        if (manualWatchOrder) {
          const aOrder = manualWatchOrder.get(a.code);
          const bOrder = manualWatchOrder.get(b.code);
          if (aOrder !== undefined || bOrder !== undefined) {
            if (aOrder === undefined) return 1;
            if (bOrder === undefined) return -1;
            return aOrder - bOrder;
          }
          return 0;
        }
        let x = a[this.sort],
          y = b[this.sort];
        return x == null
          ? y == null
            ? 0
            : 1
          : y == null
            ? -1
            : this.dir * (typeof x === 'string' ? x.localeCompare(y, 'zh') : x - y);
      });
      return this.tab === 1 && ['抢筹榜', '出逃榜', '强度榜'].includes(c) ? list.slice(0, 20) : list;
    },
    pages() {
      return Math.max(1, Math.ceil(this.filtered.length / 30));
    },
    pageRows() {
      return this.filtered.slice(this.page * 30 - 30, this.page * 30);
    },
    emptyText() {
      if (this.q || this.sector || this.concept) return '没有符合条件的股票';
      if (this.tab === 4) return this.hkWatch.length ? 'A 股自选暂无股票，港股自选见下方' : '自选列表暂无股票';
      if (!this.tab && !this.data.asof)
        return (
          this.error ||
          (this.data.feeds.quotes?.status === '更新失败' ? '行情同步失败，请检查网络后重试' : '正在同步行情…')
        );
      if (!this.tab) return '暂无可用行情';
      if (this.data.formula?.count) {
        if (['hidden_in','hidden_out'].includes(this.strategy)&&this.tab===3)
          return '该策略需导入明盘数据';
        if (!this.data.formula.gs && ['G 信号','S 信号','三指标共振','GS启动'].includes(this.choice))
          return '尚无可用 GS 历史窗口';
        return '当前行情日暂无匹配记录';
      }
      if (
        !this.data.imported ||
        (this.tab === 1 && !this.data.last.dark) ||
        (this.tab === 2 && !this.data.last.gs && !this.data.last.activity)
      )
        return (this.tab === 1 ? '暗盘资金' : this.tab === 2 ? '决策先锋' : '策略指标') + '尚未接入';
      return '当前行情日暂无匹配记录';
    },
    listing() {
      return listingOf(this.code);
    },
    stock() {
      if (this.isIndex)
        return (
          this.indexQuote ||
          this.indexList.items.find((i) => i.code === this.code) ||
          this.data.indices.find((i) => i.code === this.code) ||
          {}
        );
      if (this.beijingQuote?.code === this.code) return this.beijingQuote;
      return this.listedStocks.find((x) => x.code === this.code) || {};
    },
    lastPoint() {
      return this.minutes?.points.at(-1);
    },
    minuteChart() {
      return minuteOption(this.minutes);
    },
    headline() {
      if (this.lastPoint) {
        const { price, time } = this.lastPoint;
        return {
          price,
          pct: (price / this.minutes.previous - 1) * 100,
          stamp: `${this.minutes.date} ${time} · 分钟行情`,
        };
      }
      return {
        price: this.stock.price,
        pct: this.stock.pct,
        stamp: this.selected || this.stock.asof || this.data.asof,
      };
    },
    candle() {
      const up = darkTheme.value ? '#ff4d50' : '#dc2638';
      const down = darkTheme.value ? '#52c41a' : '#34840d';
      const bars = this.chartBars.slice(-250),
        days = bars.map((b) => b.date),
        rows = days.map((d) => (this.showSignals && this.records.find((r) => r.date === d)) || {});
      const volumes = bars.map((b) => b.volume / (this.code.startsWith('68') ? 100 : 1));
      const macd = this.showMacd ? minuteMacd(this.chartBars.map((b) => ({ price: b.close }))).slice(-250) : [];
      const macdNum = macdScale(macd).format;
      const difColor = darkTheme.value ? '#ffc15b' : '#bc7300';
      const deaColor = darkTheme.value ? '#cb9bff' : '#8550c8';
      // Panel IDs stay stable even when optional panels are hidden.
      const axes = [0, 1, ...(this.showMacd ? [2] : []), ...(this.showSignals ? [3, 4] : [])];
      const heights = [390, 98, 128, 144, 108];
      const gaps = this.narrowChart ? [8, 38, 56, 78, 58] : [8, 38, 44, 44, 44];
      let bottom = 0;
      const zoom = {
        xAxisIndex: axes.map((_, i) => i),
        startValue: Math.max(0, days.length - this.period), endValue: days.length - 1,
        minValueSpan: Math.min(4, days.length - 1), filterMode: 'filter',
      };
      const activityLines = [
        { name: '生命线', yAxis: 1.56, lineStyle: { color: darkTheme.value ? '#ffffff' : '#374151', type: 'dashed' } },
        { name: '强势线', yAxis: 3, lineStyle: { color: darkTheme.value ? '#ff3333' : '#cf1111', type: 'solid' } },
        { name: '大牛线', yAxis: 6, lineStyle: { color: darkTheme.value ? '#ff00ff' : '#b500ad', type: 'dashed' } },
      ];
      const activityColor = darkTheme.value ? '#00e8ef' : '#007c89';
      const activityValues = rows.map((r) => r.activity ?? null);
      const [life, strong, bull] = activityLines.map((line) => line.yAxis);
      const activityStyle = (value, i) => {
        if (value > strong) return { color: up };
        if (value < life) return { color: down };
        return { color: 'transparent', borderColor: bars[i].close >= bars[i].open ? up : down, borderWidth: 1 };
      };
      const gridLine = { show: true, lineStyle: { color: '#e9edf1' } };
      const xs = (i, gridIndex) => ({
        ...axis,
        gridIndex,
        axisPointer: { label: { show: i === axes.at(-1) } },
        type: 'category',
        data: days,
        splitLine: { show: false },
        axisLabel: {
          ...axis.axisLabel,
          interval: 'auto',
          hideOverlap: true,
          show: i === axes.at(-1),
          formatter: (v) =>
            this.chartMode === 'year' ? v.slice(0, 4) : this.chartMode === 'month' ? v.slice(0, 7) : v.slice(5),
        },
      });
      const pos = (i) => ({ xAxisIndex: axes.indexOf(i), yAxisIndex: axes.indexOf(i) });
      const marks = rows.flatMap((r, i) =>
        ['G', 'S'].includes(r.gs)
          ? [
              {
                coord: [days[i], r.gs === 'G' ? bars[i].low : bars[i].high],
                value: r.gs,
                symbol: 'circle',
                symbolSize: 14,
                symbolOffset: [0, r.gs === 'G' ? 10 : -10],
                itemStyle: { color: r.gs === 'G' ? '#ffcf43' : '#78cc35' },
              },
            ]
          : [],
      );
      const opt = {
        animation: false,
        tooltip: { ...tooltip, trigger: 'axis', axisPointer: crossTooltip(),
          formatter: params => {
            const date = params[0]?.axisValue;
            const b = bars[days.indexOf(date)];
            return b ? `${date}\n开 ${num(b.open)}   高 ${num(b.high)}\n收 ${num(b.close)}   低 ${num(b.low)}` : '';
          } },
        axisPointer: { link: [{ xAxisIndex: 'all' }] },
        dataZoom: [
          { ...zoom, type: 'inside', zoomOnMouseWheel: true, preventDefaultMouseMove: false },
          { ...zoom, type: 'slider', bottom: 4, height: 22, left: 58, right: 14, showDetail: false,
            brushSelect: false, fillerColor: 'rgba(80,138,255,0.22)' },
        ],
        grid: axes.map(i => {
          const top = bottom + gaps[i];
          bottom = top + heights[i];
          return { top, height: heights[i], left: 58, right: 14, show: true, borderColor: '#e9edf1' };
        }),
        xAxis: axes.map(xs),
        yAxis: axes.map((i, gridIndex) => ({
          ...axis,
          axisPointer: priceCrosshair(i === 2 ? macdNum : i === 0 ? num : money),
          axisLabel: {
            ...axis.axisLabel,
            inside: false,
            show: i !== 1,
            margin: 6,
            hideOverlap: true,
            formatter: i === 2 ? macdNum : i === 3 ? money : v => num(v),
          },
          z: i === 0 ? 5 : 0,
          min: i === 0 ? ({min,max}) => min - Math.max(0.02, (max-min)*0.08) : i === 4 ? 0 : undefined,
          max: i === 0 ? ({min,max}) => max + Math.max(0.02, (max-min)*0.08)
            : i === 4 ? ({ max }) => Math.max(7, Math.ceil((max || 0) * 1.08)) : undefined,
          scale: !i,
          gridIndex,
          splitNumber: i === 0 ? 6 : i === 2 ? 5 : 2,
          splitLine: gridLine,
        })),
        series: [
          {
            type: 'candlestick',
            barWidth: '72%',
            barMaxWidth: 48,
            name: this.chartModes[this.chartMode],
            data: bars.map((b) => [b.open, b.close, b.low, b.high]),
            itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down, borderWidth: 1 },
            markPoint: { data: marks, label: { formatter: '{c}', fontSize: 10, color: '#151820' } },
          },
          {
            type: 'bar',
            ...pos(1),
            name: '成交量（手）',
            barWidth: '72%',
            barMaxWidth: 48,
            data: bars.map((b, i) => ({
              value: volumes[i],
              itemStyle: { color: b.close >= b.open ? up : down },
            })),
          },
          {
            type: 'bar',
            ...pos(3),
            name: '暗盘资金',
            data: rows.map((r) => ({
              value: r.dark ?? null,
              itemStyle: { color: r.dark < 0 ? down : up },
            })),
          },
          {
            type: 'bar',
            ...pos(4),
            name: '活跃度',
            stack: 'activity',
            barWidth: '60%',
            barMaxWidth: 42,
            data: activityValues.map((value, i) => value == null ? null : { value: Math.min(value, bull), itemStyle: activityStyle(value, i) }),
            markLine: {
              symbol: 'none',
              silent: true,
              label: { show: false },
              lineStyle: { width: 1.5, opacity: 1 },
              data: activityLines,
            },
          },
          {
            type: 'bar', ...pos(4), stack: 'activity', name: '超大牛线',
            color: darkTheme.value ? '#ed18ff' : '#a600ce',
            data: activityValues.map(v => v > bull ? v - bull : null),
            silent: true, tooltip: { show: false },
          },
          {
            type: 'line',
            ...pos(4),
            name: '活跃度走势',
            data: activityValues,
            color: activityColor,
            lineStyle: { width: 1.3 },
            showSymbol: false,
            silent: true,
            tooltip: { show: false },
          },
        ],
      };
      if (!this.showSignals) opt.series.length = 2;
      if (this.showMacd) opt.series.push(
        {
          type: 'bar', name: 'MACD', ...pos(2), barWidth: '65%', barMaxWidth: 42,
          data: macd.map((m) => m && ({ value: m.macd, itemStyle: { color: m.macd >= 0 ? up : down } })),
          tooltip: { valueFormatter: macdNum },
          markLine: {
            symbol: 'none', silent: true, label: { show: false },
            lineStyle: { color: gray, type: 'dashed', width: 1 }, data: [{ yAxis: 0 }],
          },
        },
        ...[['DIF', 'dif', difColor], ['DEA', 'dea', deaColor]].map(([name, key, color]) => ({
          type: 'line', name, color, ...pos(2), showSymbol: false,
          data: macd.map((m) => m?.[key] ?? null), lineStyle: { width: 1.4 },
          tooltip: { valueFormatter: macdNum },
        })),
      );
      Object.entries(this.maColors).forEach(([n, color]) =>
        opt.series.push({
          type: 'line',
          name: 'MA' + n,
          showSymbol: this.averages[n].filter(Number.isFinite).length === 1,
          symbol: 'circle',
          symbolSize: 4,
          color,
          lineStyle: { width: 1.1 },
          data: this.averages[n],
        }),
      );
      return opt;
    },
  },
  watch: {
    tab() { this.revealTab(); if (this.tab === 4 && this.hkWatch.length) this.loadHkSearch(true); },
    showMacd(v) { localStorage.radarMacd = v; },
    showMa15(v) { localStorage.radarMa15 = v; },
    reading: 'revealTab',
    auto(v) {
      localStorage.auto = v;
    },
    watchManual(v) {
      localStorage.radarWatchManual = v;
    },
    q() {
      this.page = 1;
    },
    sector() {
      this.page = 1;
    },
    concept() {
      this.page = 1;
    },
    'stock.name'(name) {
      if (this.code) document.title = `${name || this.code}${this.f10Open ? ' F10' : ''} · 资金雷达`;
    },
    pages(n) {
      if (this.page > n) this.page = n;
    },
    alerts: {
      deep: true,
      handler(a) {
        localStorage.radarAlerts = JSON.stringify(a);
      },
    },
    test: {
      deep: true,
      handler() {
        this.result = null;
      },
    },
    strategy() {
      this.result = null;
    },
  },
  methods: {
    chooseGlobalStock(code) {
      if (!code) return;
      finishSearchViewport();
      this.rememberSearchStock(code);
      this.globalSearchOpen = false;
      this.globalQuery = '';
      this.globalSearchIndex = 0;
      this.$refs.globalSearchInput?.blur();
      if (/^\d{5}$/.test(code)) {
        this.openHongKongStock(code);
      }
      else if (/^[A-Z][A-Z0-9.\-]{0,14}$/.test(code)) this.openUSStock(code);
      else this.detail(code);
    },
    rememberSearchStock(code) {
      const row = this.globalResults.find(r => r.code === code) || this.listedStocks.find(r => r.code === code);
      const saved = (this.globalHistory || []).find(r => r.code === code);
      this.globalHistory = [{code, name:row?.name || saved?.name || code}, ...(this.globalHistory || []).filter(r => r.code !== code)].slice(0, 5);
      try { localStorage.setItem('radarSearchHistory', JSON.stringify(this.globalHistory)); } catch {}
    },
    chooseListHistory(code) {
      finishSearchViewport();
      this.listSearchOpen = false;
      this.rememberSearchStock(code);
      this.detail(code);
    },
    leaveListSearch(event) {
      if (!event.currentTarget.contains(event.relatedTarget)) this.listSearchOpen = false;
    },
    async loadUSSearch() {
      if (this.usSearchBusy || this.usSearchItems.length) return;
      this.usSearchBusy=true; this.usSearchError=false;
      try {
        const result=await fetchUSMarket();
        this.usSearchItems=Vue.markRaw(result.items||[]);
        this.usSearchError=!this.usSearchItems.length;
      } catch {this.usSearchError=true;}
      finally {this.usSearchBusy=false;}
    },
    async loadHkSearch(force = false) {
      if (this.hkSearchBusy || (!force && this.hkSearchItems.length)) return;
      this.hkSearchBusy = true; this.hkSearchError = false;
      try {
        const result = await fetchHongKong(force);
        this.hkSearchItems = Vue.markRaw(result.items || []);
        this.hkSearchError = !this.hkSearchItems.length;
      } catch { this.hkSearchError = true; }
      finally { this.hkSearchBusy = false; }
    },
    leaveGlobalSearch(event) {
      if (!event.currentTarget.contains(event.relatedTarget)) this.globalSearchOpen = false;
    },
    globalSearchKey(event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.globalSearchOpen = false;
        this.$refs.globalSearchInput?.blur();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const count = this.globalResults.length;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.globalSearchIndex = count ? (this.globalSearchIndex + (this.globalSearchOpen ? step : 0) + count) % count : 0;
        this.globalSearchOpen = true;
        this.$nextTick(() => {
          this.$refs.globalSearchResults?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});
        });
      } else if (event.key === 'Enter') {
        event.preventDefault();
        this.chooseGlobalStock(this.globalResults[this.globalSearchIndex]?.code || this.globalDirectCode);
      }
    },
    tone,
    num,
    signed,
    pct,
    money,
    spark(idx) {
      const color = idx.pct >= 0 ? red : green;
      const prices = new Map(idx.sparkTimes.map((time, i) => [time, idx.spark[i]]));
      const cutoff = idx.asof.slice(11, 16);
      return {
        animation: false,
        grid: { left: 1, right: 2, top: 4, bottom: 3 },
        xAxis: { type: 'category', data: slots, show: false, boundaryGap: false },
        yAxis: { show: false, scale: true },
        series: [
          {
            type: 'line',
            data: slots.map((time) => time <= cutoff ? (prices.get(time) ?? null) : null),
            connectNulls: false,
            symbol: 'none',
            ...indexSparkStyle(color),
          },
        ],
      };
    },
    format(r, k) {
      const x = r[k];
      if (x == null) return '—';
      if (k === 'main') return (x > 0 ? '+' : '') + money(x);
      if (k === 'floatCap' || k === 'totalCap') return money(x);
      if (k === 'pct5' || k === 'pct10') return pct(x);
      if (['amount', 'total', 'dark', 'light', 'dark3', 'dark5'].includes(k)) return money(x);
      if (k === 'pct' || k === 'ratio') return pct(x);
      if (k === 'turnover') return num(x, '%');
      if (k === 'change') return signed(x);
      if (k === 'streak') return (x===5&&r.dark_source==='本地公式·待核验'?'≥':'') + x + ' 日';
      return typeof x === 'number' ? num(x) : x || '无';
    },
    color(r, k) {
      if (this.tab === 4 && ['main', 'pct5', 'pct10', 'turnover'].includes(k)) return tone(r[k]);
      return ['change', 'pct', 'dark', 'light', 'dark3', 'dark5', 'total', 'ratio','power'].includes(k)
        ? tone(r[k])
        : k === 'price'
          ? tone(r.pct)
          : k === 'gs'
            ? r.gs === 'G'
              ? 'up'
              : r.gs === 'S'
                ? 'down'
                : ''
            : '';
    },
    toast(t) {
      clearTimeout(this.timer);
      this.message = t;
      this.timer = setTimeout(() => (this.message = ''), 4200);
    },
    revealTab() {
      this.$nextTick(() => {
        const nav = this.$refs.topNav,
          active = nav?.querySelector('.active');
        if (!active || nav.scrollWidth <= nav.clientWidth) return;
        const item = active.getBoundingClientRect(),
          box = nav.getBoundingClientRect();
        if (item.left < box.left || item.right > box.right)
          nav.scrollLeft += item.left - box.left + (item.width - box.width) / 2;
      });
    },
    go(i, preserveHistory = false) {
      this.usMarketView = false;
      this.hongKong = false;
      if (i === 4) return this.openView('watch');
      this.close();
      this.boardPage = false;
      this.board = 'all';
      if (this.code || this.reading || this.shortView || this.cloud || location.hash) {
        if (!preserveHistory) history.replaceState(null, '', location.pathname);
        this.code = '';
        this.f10Open = false;
        this.reading = this.shortView = this.cloud = false;
        document.title = '资金雷达 · A股研究台';
      }
      this.q = this.sector = this.concept = '';
      this.page = 1;
      this.tab = i;
      this.dir = -1;
      this.sort = 'amount';
      if (this.selected) {
        this.selected = '';
        this.load();
      }
      if (i >= 1 && i <= 3) this.setChoice(i === 3 ? this.data.strategies[this.strategy] : this.options[0]);
      window.scrollTo(0, 0);
    },
    close() {
      this.globalSearchOpen = false;
      this.panel = '';
      this.conceptOpen = false;
      this.sectorOpen = false;
    },
    async loadConcepts() {
      try {
        const { date, groups } = await api('concepts');
        const byCode = {};
        const skip =
          /^(?:HS300|MSCI|上证\d|深证\d|深成\d|创业板综|创业成份|富时罗素|标准普尔|融资融券|沪股通|深股通|风险提示|昨日|近期|股东户数|疑似|[大中小]盘[股成长价值]|基金[增减重新]|机构[重增减新]|保险[重增减新]|QFII|央视\d)|风格$/;
        for (const [name, codes] of Object.entries(groups)) {
          const tag = name.trim().replace(/_$/, '');
          if (skip.test(tag)) continue;
          for (const code of codes) (byCode[code] ??= []).push(tag);
        }
        this.groupsByCode = markRaw(byCode);
        this.conceptDate = date;
      } catch {
        this.toast('概念分类暂不可用');
      }
    },
    openSectors() {
      this.sectorOpen = !this.sectorOpen;
      this.conceptOpen = false;
      this.sectorQuery = '';
      if (this.sectorOpen) this.$nextTick(() => this.$refs.sectorInput?.focus());
    },
    chooseSector(name) {
      this.sector = name;
      this.page = 1;
      this.sectorOpen = false;
      finishSearchViewport();
    },
    openConcepts() {
      this.sectorOpen = false;
      this.conceptOpen = !this.conceptOpen;
      this.conceptQuery = '';
      if (this.conceptOpen) {
        if (!this.conceptDate) this.loadConcepts();
        this.$nextTick(() => this.$refs.conceptInput?.focus());
      }
    },
    chooseConcept(name) {
      this.concept = name;
      this.conceptOpen = false;
    },
    related(name) {
      if (!name) return;
      // Preserve the stock detail and its origin, just like industry navigation.
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState({ concept: name }, '', location.pathname);
      this.go(0, true);
      this.chooseConcept(name);
      this.$nextTick(() => document.getElementById('list')?.scrollIntoView());
    },
    changeBoard(id) {
      this.board = id;
      this.page = 1;
      if (this.boardPage) {
        history.replaceState(history.state, '', '#/board/' + id);
        document.title = this.boards[id] + ' · 个股行情';
      }
    },
    openBoard(id) {
      this.q = this.concept = this.sector = '';
      this.page = 1;
      this.dir = -1;
      this.sort = 'amount';
      this.openView('board/' + id);
    },
    openIndustry(name) {
      if (!name) return;
      // Keep the detail entry so Back returns to this stock, not its source list.
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState({ industry: name }, '', location.pathname);
      this.go(0, true);
      this.pickSector({ name });
    },
    pickSector({ name }) {
      this.sector = name;
      this.concept = this.q = '';
      this.page = 1;
      this.$nextTick(() => document.getElementById('list')?.scrollIntoView({ behavior: 'smooth' }));
    },
    openFundCloud() {
      this.cloudColor = 'main';
      this.openCloud();
    },
    openCloud(name = '') {
      this.cloudQuery = '';
      this.cloudWatch = false;
      this.openView('cloud' + (name ? '/' + encodeURIComponent(name) : ''));
    },
    cloudList() {
      const sector = this.cloudSector;
      history.pushState(null, '', location.pathname);
      this.go(0);
      this.sector = sector;
      this.$nextTick(() => document.getElementById('list')?.scrollIntoView());
    },
    setChoice(c) {
      this.choice = c;
      this.page = 1;
      this.dir = c === '出逃榜' ? 1 : -1;
      this.sort = this.tab === 1 ? (c === '强度榜' ? 'ratio' : c === '连续流入' ? 'streak' : 'dark') : 'activity';
      if (this.tab === 3)
        this.strategy = Object.keys(this.data.strategies).find((i) => this.data.strategies[i] === c) || 'triple';
    },
    sortBy(k) {
      if (this.tab === 4) this.watchManual = false;
      this.dir = this.sort === k ? -this.dir : -1;
      this.sort = k;
      this.page = 1;
    },
    openSearch() {
      if (this.filtered.length || /^920\d{3}$/.test(this.q)) finishSearchViewport();
      this.listSearchOpen = false;
      if (!this.tab && this.board === 'all' && !this.sector && !this.concept && /^920\d{3}$/.test(this.q))
        return this.detail(this.q);
      if (this.filtered.length) this.detail(this.filtered[0].code);
    },
    toggleHK(code) {
      if (typeof code !== 'string' || !/^\d{5}$/.test(code)) return;
      const add = !this.hkWatch.includes(code);
      this.hkWatch = add ? [...this.hkWatch, code] : this.hkWatch.filter(c => c !== code);
      localStorage.radarHKWatch = JSON.stringify(this.hkWatch);
      this.toast(add ? '已加入港股自选' : '已移出港股自选');
    },
    toggle(code) {
      const add = !this.watch.includes(code);
      this.watch = add ? [...this.watch, code] : this.watch.filter((c) => c !== code);
      localStorage.radarWatch = JSON.stringify(this.watch);
      if (this.data.monitoring)
        api('monitor', {watchlist: this.watch}).catch(() => this.toast('后台自选同步失败，请在智能盯盘重新保存'));
      this.toast(add ? '已加入自选' : '已移出自选');
    },
    resetEmpty() {
      if (this.q || this.sector || this.concept) this.q = this.sector = this.concept = '';
      else if (this.tab === 4) this.go(0);
      else if (!this.tab) this.load(true);
      else this.panel = 'data';
    },
    async loadMinutes() {
      if (!this.code || this.f10Open || this.selected || this.minuteBusy) return;
      const request = ++this.minuteRequest;
      this.minuteBusy = true;
      try {
        const result = await api('intraday?code=' + this.code);
        if (request !== this.minuteRequest) return;
        this.minutes = markRaw(result);
        this.minuteError = result.date === today() ? '' : `最近交易日 ${result.date}`;
      } catch (e) {
        if (request === this.minuteRequest)
          this.minuteError = this.lastPoint ? '更新失败，保留上次分时快照' : '分时行情暂不可用，请稍后刷新';
      } finally {
        if (request === this.minuteRequest) this.minuteBusy = false;
      }
    },
    async retryChart() {
      if (this.chartMode !== 'day' || this.adjust !== 'qfq') return this.switchChart(this.chartMode);
      const code = this.code;
      this.busy = true;
      try {
        const result = await api('history?code=' + code);
        if (this.code === code)
          this.bars = markRaw(result.bars.filter((b) => !this.selected || b.date <= this.selected));
      } catch (e) {
        this.toast(e.message);
      } finally {
        if (this.code === code) this.busy = false;
      }
    },
    setPeriod(n) {
      this.period = n;
      this.candleCursor = this.zoomStart = this.zoomEnd = null;
      this.$refs.candleChart?.resetRange(n);
    },
    readoutPosition(seriesName) {
      const { series, grid } = this.candle;
      const { xAxisIndex } = series.find(s => s.name === seriesName);
      const { top, left, right } = grid[xAxisIndex];
      return { top: `${top}px`, left: `${left}px`, right: `${right}px` };
    },
    async switchChart(mode, refresh = false) {
      if (!refresh) this.candleCursor = this.zoomStart = this.zoomEnd = null;
      const id = ++this.seriesRequest;
      this.chartMode = mode;
      if (!refresh) this.seriesBars = [];
      this.seriesError = '';
      this.seriesBusy = false;
      if (mode === 'minute') return this.loadMinutes();
      if (mode === 'day' && this.adjust === 'qfq') return;
      this.seriesBusy = true;
      try {
        const data = await api(`series?code=${this.code}&unit=${mode}&adjust=${this.adjust}`);
        if (id === this.seriesRequest) this.seriesBars = markRaw(data.bars);
      } catch (e) {
        if (id === this.seriesRequest) this.seriesError = e.message;
      } finally {
        if (id === this.seriesRequest) this.seriesBusy = false;
      }
    },
    async loadIndices() {
      if (this.indexBusy) return;
      this.indexBusy = true;
      this.indexError = '';
      try {
        this.indexList = markRaw(await api('indices'));
      } catch (e) {
        this.indexError = e.message;
      } finally {
        this.indexBusy = false;
      }
    },
    async loadIndexQuote() {
      const code = this.code;
      if (this.indexUpdating === code) return;
      this.indexUpdating = code;
      try {
        const quote = await api('indices?code=' + code);
        if (this.code === code) this.indexQuote = quote;
      } catch (e) {
        if (this.code === code) this.toast(e.message);
      } finally {
        if (this.indexUpdating === code) this.indexUpdating = null;
      }
    },
    indexDetail(code) {
      this.indexScroll = this.$refs.indexRows?.scrollTop || 0;
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState({ fromList: true }, '', `#/index/${code}`);
      this.route();
    },
    detail(code) {
      if (this.q) { finishSearchViewport(); this.rememberSearchStock(code); }
      this.listSearchOpen = false;
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState({ fromList: true }, '', `#/stock/${code}`);
      this.route();
    },
    openF10() {
      history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
      history.pushState({ fromStock: true }, '', `#/stock/${this.code}/f10`);
      this.route();
    },
    backToList() {
      if (this.f10Open && !history.state?.fromStock) {
        history.replaceState(null, '', `#/stock/${this.code}`);
        this.route();
        return;
      }
      if (this.f10Open) return history.back();
      if (history.state?.fromList) history.back();
      else this.go(0);
    },
    route() {
      this.hkReturnToWatch = !!history.state?.fromWatch;
      this.close();
      const match =
        location.hash.match(/^#\/stock\/((?:00|30|60|68)\d{4}|920\d{3})(\/f10)?$/) ||
        location.hash.match(/^#\/index\/((?:sh000|sz399|sz970|sz980)\d{3}|bj899050)$/);
      this.f10Open = !!match?.[2];
      if (match) {
        if (this.f10Open) this.code = match[1];
        else this.showStock(match[1]);
        document.title = `${this.stock.name || this.code}${this.f10Open ? ' F10' : ''} · 资金雷达`;
        this.$nextTick(() => window.scrollTo(0, history.state?.scroll || 0));
      } else {
        this.code = '';
        const board = location.hash.match(/^#\/board\/([a-z]+)$/)?.[1];
        const wasBoard = this.boardPage;
        this.boardPage = !!board && Object.hasOwn(boards, board);
        if (this.boardPage) {
          this.tab = 0;
          this.board = board;
          if (this.selected) {
            this.selected = '';
            this.load();
          }
        } else if (wasBoard) this.board = 'all';
        this.routeMarket();
        if (!location.hash && history.state?.industry) {
          this.board = 'all';
          this.boardPage = false;
          this.tab = 0;
          this.pickSector({ name: history.state.industry });
        }
        if (!location.hash && history.state?.concept) {
          this.board = 'all';
          this.boardPage = false;
          this.tab = 0;
          this.sector = this.q = '';
          this.page = 1;
          this.chooseConcept(history.state.concept);
        }
        if (this.boardPage) document.title = boards[board] + ' · 个股行情';
        this.$nextTick(() => {
          if (this.$refs.indexRows) this.$refs.indexRows.scrollTop = this.indexScroll;
        });
        this.$nextTick(() => window.scrollTo(0, history.state?.scroll || 0));
      }
    },
    async loadNews() {
      const code = this.code;
      this.newsBusy = true;
      this.newsError = '';
      try {
        const response = await api('news?code=' + code);
        if (code === this.code) this.news = markRaw(response);
      } catch (e) {
        if (code === this.code) this.newsError = e.message;
      } finally {
        if (code === this.code) this.newsBusy = false;
      }
    },
    async showStock(code) {
      this.code = code;
      this.fundHistory = {};
      this.adjust = 'qfq';
      this.indexQuote = null;
      if (this.isIndex) {
        this.selected = '';
        this.loadIndexQuote();
      }
      this.beijingQuote = null;
      if (code.startsWith('920')) {
        api('beijing?code=' + code)
          .then((r) => {
            if (code === this.code) this.beijingQuote = r;
          })
          .catch(() => {
            if (code === this.code) this.toast('北交所报价暂不可用');
          });
      }
      this.moreTags = false;
      this.news = { items: [] };
      this.loadNews();
      this.minuteRequest++;
      this.minutes = null;
      this.minuteBusy = false;
      this.minuteError = '';
      this.switchChart(this.selected ? 'day' : 'minute');
      this.busy = true;
      this.records = [];
      this.bars = [];
      this.formulaError = '';
      if (!this.isIndex) this.loadFormulas();
      try {
        const a = await api('history?code=' + code);
        if (code === this.code) {
          this.bars = markRaw(a.bars.filter((b) => !this.selected || b.date <= this.selected));
        }
      } catch (e) {
        this.toast(e.message);
      } finally {
        if (code === this.code) this.busy = false;
      }
    },
    async syncFormulaHistory() {
      if(!confirm('同步近 70 个自然日缺少的沪深盘后行情，首次约 130 MB。继续吗？')) return;
      this.formulaSyncBusy=true;
      try {
        await api('lab',{action:'formulaSync'});
        this.openView('archive');
      } catch(e) {
        this.toast(e.message);
      } finally {
        this.formulaSyncBusy=false;
      }
    },
    async loadFormulas() {
      const code=this.code, request=++this.formulaRequest;
      try {
        const data=await api('formulas?code='+code);
        if (code!==this.code || request!==this.formulaRequest) return;
        this.records=markRaw(data.rows.filter(r=>!this.selected||r.date<=this.selected));
        this.formulaError='';
      } catch (e) {
        if(code===this.code && request===this.formulaRequest) this.formulaError='指标更新失败：'+e.message;
      }
    },
    monitor(next) {
      for (const code of this.watch) {
        const prev = this.data.stocks.find((r) => r.code === code),
          r = next.stocks.find((r) => r.code === code);
        if (!prev || !r) continue;
        const hits = [];
        if (r.gs && prev.gs != null && r.gs !== prev.gs) hits.push(r.gs + ' 信号');
        if (r.dark > 0 && prev.dark < 0) hits.push('暗盘转正');
        if (prev.activity != null && prev.activity < 6 && r.activity >= 6) hits.push('活跃度上穿 6');
        if (hits.length) {
          const t = `${r.name || code} · ${hits.join('、')} · ${r.date} ${r.time} · ${r.source||''}`;
          this.alerts = [t, ...this.alerts].slice(0, 100);
          this.toast(t);
        }
      }
    },
    async checkVersion(force = false) {
      if (this.upgradeBusy) return;
      this.upgradeBusy = true;
      this.upgradeNote = '';
      try {
        this.upgrade = await api('update' + (force ? '?refresh=1' : ''));
        this.upgradeTag = this.upgrade.latest || '';
      } catch (e) { this.upgradeNote = e.message; }
      finally { this.upgradeBusy = false; }
    },
    async installVersion() {
      if (this.upgradeBusy || !this.upgrade?.newer || !this.upgrade.canInstall) return;
      this.upgradeBusy = true;
      this.upgradeNote = '正在下载、校验并准备更新…';
      try {
        const result = await api('update', {action: 'install', tag: this.upgrade.latest});
        if (!result.restarting) throw new Error('当前程序不支持自动安装，请改用手动下载');
        this.upgradeNote = '正在重启资金雷达，连接成功后将自动刷新…';
        const deadline = Date.now() + 150000;
        while (Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          try {
            const info = await api('version');
            if (info.name === 'radar' && info.version === result.version) {
              location.reload();
              return;
            }
          } catch { /* The local service is restarting. */ }
        }
        this.upgradeNote = '未确认新版启动，请重新打开资金雷达并检查版本，必要时手动安装。';
      } catch (e) { this.upgradeNote = e.message; }
      finally { this.upgradeBusy = false; }
    },
    async downloadVersion() {
      this.upgradeBusy = true;
      this.upgradeNote = '正在下载并校验…';
      try {
        const result = await api('update', {tag: this.upgradeTag});
        this.upgradeNote = 'SHA-256 校验通过：' + result.path;
      } catch (e) { this.upgradeNote = e.message; }
      finally { this.upgradeBusy = false; }
    },
    async load(force = false) {
      if (force && this.usMarketView) return this.$refs.usmarket?.refresh(true);
      if (force && this.hongKong) return this.$refs.hongkong?.refresh(true);
      if (force && this.tab === 6) this.$refs.funds?.refresh(true);
      if (this.loading) {
        this.reload = true;
        return;
      }
      this.loading = true;
      try {
        const day = this.selected;
        const since = this.data.revision;
        const response = await api(
          force ? 'refresh' : 'market' + (day ? '?date=' + day : since ? '?since=' + since : ''),
          force ? { date: day || null } : null,
        );
        if (day !== this.selected) return;
        const d = mergeMarket(this.data, response);
        if (d.calendar) closedDates = d.calendar.closed;
        if (!day && this.data.day === d.day && !d.monitoring && this.data.stocks !== d.stocks) this.monitor(d);
        const latest = d.latestAlert?.[0];
        if (!day && d.monitoring && this.data.revision && latest && latest.time !== this.data.latestAlert?.[0]?.time)
          this.toast(`${latest.name} · ${latest.detail}`);
        const firstSnapshot = !this.data.asof && d.asof;
        if(this.code&&!this.isIndex&&!this.f10Open&&!day&&(force||this.data.asof!==d.asof)) this.loadFormulas();
        this.data = markRaw(d);
        if (firstSnapshot && this.shortView) this.loadPools();
        if (!d.asof && ['等待更新', '更新中'].includes(d.feeds.quotes.status)) {
          clearTimeout(this.syncTimer);
          this.syncTimer = setTimeout(() => {
            if (!this.data.asof && !this.loading) this.load();
          }, 2500);
        }
        if (force && this.tab === 4) this.loadWatchQuotes(true);
        if (d.initials) initials.value = d.initials;
        this.error = '';
        if (force)
          this.toast(
            d.asof && d.feeds.quotes.status === '更新失败' ? '行情更新失败，保留最近快照' : d.feeds.quotes.status,
          );
      } catch (e) {
        this.error = '读取失败：' + e.message;
      } finally {
        this.loading = false;
        if (this.reload) {
          this.reload = false;
          this.load();
        }
      }
    },
    async upload(ev) {
      const f = ev.target.files[0];
      if (!f) return;
      try {
        const raw = JSON.parse(await f.text());
        const res = await api('import', Array.isArray(raw) ? { rows: raw } : raw);
        this.toast(`已处理 ${res.count} 条记录`);
        await this.load();
      } catch (e) {
        this.toast('导入失败：' + e.message);
      } finally {
        ev.target.value = '';
      }
    },
    async run() {
      if (!this.test.local && !this.data.imported) {
        this.toast('尚无历史指标，请先导入收盘数据');
        return;
      }
      this.running = true;
      this.result = null;
      try {
        this.result = await api('backtest', { ...this.test, strategy: this.strategy });
      } catch (e) {
        this.toast(e.message);
      } finally {
        this.running = false;
      }
    },
    download() {
      const cols = [['code', '股票代码'], ...this.columns, ['concepts', '相关概念'], ['date', '日期'],['dark_source','暗盘来源'],['gs_source','信号来源']];
      const csv = [
        cols.map((c) => c[1]).join(','),
        ...this.filtered.map((r) =>
          cols
            .map(([k]) => {
              let val = k === 'concepts' ? (this.groupsByCode[r.code] || []).join('、') : (r[k] ?? '');
              if (typeof val === 'string' && /^[=+\-@\t\r]/.test(val)) val = "'" + val;
              return '"' + String(val).replaceAll('"', '""') + '"';
            })
            .join(','),
        ),
      ].join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv' }));
      a.download = `${this.tabs[this.tab][0]}-${this.data.day}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
  },
  mounted() {
    history.scrollRestoration = 'manual';
    window.addEventListener('resize', () => { this.narrowChart = window.innerWidth < 850; });
    this.route();
    this.checkVersion();
    this.loadHkSearch();
    this.upgradeTimer = setInterval(() => {
      if (!this.upgradeBusy && this.panel !== 'data') this.checkVersion();
    }, 6 * 60 * 60 * 1000);
    if (window.EventSource) {
      const events = new EventSource('/api/events');
      events.onmessage = ({data}) => {
        if (this.auto && !this.selected && !document.hidden && data !== this.data.revision && !this.loading)
          this.load();
      };
    }
    if (!this.reading) this.getIssue();
    window.addEventListener(
      'scroll',
      () => {
        this.showTop = window.scrollY > 480;
      },
      { passive: true },
    );
    marketTimer(() => {
      if (!this.auto) return;
      if (!this.loading) this.load();
      if (this.tab === 4 && !this.selected && this.hkWatch.length) this.loadHkSearch(true);
      if (!this.conceptDate) this.loadConcepts();
      if (this.isIndex) this.loadIndexQuote();
      if (this.code && !this.selected && !this.f10Open) {
        this.loadMinutes();
        const code = this.code;
        if (this.chartMode === 'day' && this.adjust === 'qfq') {
          if (this.historyUpdating || this.busy) return;
          this.historyUpdating = true;
          api('history?code=' + code)
            .then((r) => {
              if (this.code === code && !this.selected && r.bars.length) this.bars = markRaw(r.bars);
            })
            .catch(() => {})
            .finally(() => { this.historyUpdating = false; });
        } else if (this.chartMode !== 'minute' && !this.seriesBusy) {
          this.switchChart(this.chartMode, true);
        }
      }
      if (this.code) return;
      if (this.indicesOpen && !this.tab) this.loadIndices();
      if (this.shortView) this.loadPools();
    });
    setInterval(() => {
      if (!this.auto || document.hidden || this.code) return;
      if (!this.tab && !this.issueBusy && !location.hash.startsWith('#/outlook/')) this.getIssue();
    }, 90000);
    window.addEventListener('popstate', () => this.route());
    this.loadConcepts();
    this.load();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.auto) {
        if (!this.loading) this.load();
        this.loadMinutes();
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.calendar) {
        this.calendar = false;
        return;
      }
      if (this.panel || this.conceptOpen || this.sectorOpen) this.close();
      else if (this.code) this.backToList();
    });
  },
  beforeUnmount() {
    clearInterval(this.upgradeTimer);
  },
});
app.component('i-c', {
  props: { n: String, s: { default: 17 } },
  render() {
    const [tag, attrs, nodes] = icons[this.n];
    return h(
      tag,
      { ...attrs, width: this.s, height: this.s, 'aria-hidden': 'true' },
      nodes.map(([type, at]) => h(type, at)),
    );
  },
});
app.component('chart', {
  props: ['option', 'trackCandle'],
  computed: {
    appearance() {
      return chartAppearance(this.option);
    },
  },
  emits: ['choose', 'cursor', 'range'],
  template: '<div></div>',
  mounted() {
    this.instance = markRaw(echarts.init(this.$el));
    this.instance.setOption(this.appearance);
    if (this.trackCandle) {
      this.instance.on('updateAxisPointer', ({axesInfo}) => {
        const index = axesInfo?.find(a => a.axisDim === 'x')?.value;
        this.$emit('cursor', Number.isInteger(index) ? index : null);
      });
      this.instance.on('globalout', () => this.$emit('cursor', null));
      this.instance.on('datazoom', () => {
        const {startValue, endValue} = this.instance.getOption().dataZoom[0];
        this.range = {startValue, endValue};
        this.$emit('cursor', null);
        this.$emit('range', this.range);
      });
    }
    this.instance.on('click', (e) => this.$emit('choose', e));
    this.ro = new ResizeObserver(() => this.instance.resize());
    this.ro.observe(this.$el);
  },
  methods: {
    resetRange(count) {
      const size = this.option.xAxis[0].data.length;
      this.instance.dispatchAction({type: 'dataZoom', startValue: Math.max(0, size-count), endValue: size-1});
      this.range = null;
    },
  },
  watch: {
    appearance(opt) {
      if (this.trackCandle && this.range)
        opt = {...opt, dataZoom: opt.dataZoom.map(z => ({...z, ...this.range}))};
      this.instance.setOption(opt, true);
    },
  },
  beforeUnmount() {
    this.ro.disconnect();
    this.instance.dispose();
  },
});
app.component('empty', {
  props: { text: String, action: { default: '数据接入' } },
  emits: ['data'],
  template: `<div class="empty"><i-c n="Database" :s="29"/><b>{{text}}</b><button class="box" @click="$emit('data')">{{action}} <i-c n="ChevronRight" :s="14"/></button></div>`,
});
app.component('index-card', {
  props: {
    quote: { type: Object, required: true },
    href: { type: String, required: true },
    displayCode: { type: String, required: true },
    chartOption: Object,
    chartTitle: String,
    waitText: { type: String, default: '暂无分时' },
  },
  emits: ['open'],
  methods: {
    num, tone, signed, pct,
    open(event) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      this.$emit('open');
    },
  },
  template: `
    <a class="idx" :href="href" :aria-label="'查看指数详情 '+quote.name" @click="open">
      <div>
        <div class="idxname">{{quote.name}} <small>{{displayCode}}</small></div>
        <strong :class="tone(quote.pct)">{{num(quote.price)}}</strong>
        <div class="quote" :class="tone(quote.pct)">
          <i-c v-if="quote.pct!=null" :n="quote.pct>=0?'ArrowUpRight':'ArrowDownRight'" :s="16"></i-c>
          {{signed(quote.change)}}<b>{{pct(quote.pct)}}</b>
        </div>
      </div>
      <chart v-if="chartOption" class="spark" :option="chartOption" :title="chartTitle"></chart>
      <small v-else class="spark-wait">{{waitText}}</small>
    </a>`,
});
app.component('market-cloud', marketCloud);
app.component('stock-f10', stockF10);
app.component('chip-panel', chipPanel);
app.component('hongkong-market', hongKongMarket);
app.component('hongkong-favorites', hongKongFavorites);
app.component('us-market', usMarket);
app.component('funds-center', fundsCenter);
app.component('stock-funds', stockFunds);
app.component('pulse-desk', pulseDesk);
app.component('trade-lab', tradeLab);
app.component('close-review', closeReview);
app.component('session-news', sessionNews);
app.component('monitor-desk', monitorDesk);
app.component('research-desk', researchDesk);
app.mount('#app');
