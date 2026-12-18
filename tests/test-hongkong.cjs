const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../web/vue.global.prod.js'), 'utf8'), ctx);
const appSource = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
vm.runInContext(fs.readFileSync(require.resolve('../web/hongkong.js'), 'utf8') + '\nthis.component = hongKongMarket;', ctx);
vm.runInContext(appSource.slice(0, appSource.indexOf('const fields =')) + appSource.slice(appSource.indexOf('const axis ='), appSource.indexOf('// A free-moving')), ctx);
const c = ctx.component;
const errors = [];
ctx.Vue.compile(c.template, { decodeEntities: s => s, onError: e => errors.push(e.message) });
assert.deepEqual(errors, []);
const transitions = [];
c.watch.initialCode.call({loadDetail: code => transitions.push(code), refresh: () => transitions.push('market')}, '');
assert.deepEqual(transitions, ['', 'market'], 'returning from detail loads the market snapshot');

const state = {...c.data(), ...c.methods};
for (const [k, get] of Object.entries(c.computed)) Object.defineProperty(state, k, {get: () => get.call(state)});
state.result.items = [
  {code:'00005', name:'汇丰控股', sector:'银行', amount:20, pct:-1, board:'Main Board', currency:'HKD'},
  {code:'00700', name:'腾讯控股', sector:'软件服务', amount:50, pct:0, board:'Main Board', currency:'HKD'},
  {code:'80700', name:'腾讯控股-R', amount:1, pct:1, board:'Main Board', currency:'CNY'},
  {code:'08001', name:'GEM', missing:true, board:'GEM', currency:'HKD'},
];
assert.equal(state.rows[0].code, '00700');
assert.equal(state.rows[3].code, '08001');
assert.equal(JSON.stringify(state.breadth), '[1,1,1]');
assert.equal(state.traded.length, 3);
assert.equal(state.medianChange, 0);
assert.equal(state.hkdAmount, 70);
assert.equal(state.heatRows.length, 2);
assert.equal(state.heatRows[0].name, '软件服务');
assert.equal(state.heatRows[0].count, 1);
assert.equal(state.heatRows[0].pct, 0);
state.result.items.push({code:'00001',name:'另一银行',sector:'银行',amount:30,pct:3,board:'Main Board',currency:'HKD'});
assert.equal(state.heatRows.find(r=>r.name==='银行').amount, 50);
assert.equal(state.heatRows.find(r=>r.name==='银行').pct, 1);
state.$nextTick = fn => fn(); state.$refs = {};
state.pickHeat({data:{name:'银行'}}); assert.equal(state.rows.length,2);
state.sector=''; state.result.items.pop();
assert.equal(state.histogram.series[0].data.reduce((n,r)=>n+r.value,0), 3);
const tile = state.heatmap.series[0].data[0];
assert.equal(state.metric, '涨跌幅');
assert.ok(state.heatmap.series[0].label.formatter({data:tile}).includes(state.pct(tile.pct)));
state.metric = '成交额';
assert.ok(state.heatmap.series[0].label.formatter({data:tile}).includes(state.money(tile.value)));
assert.equal(state.heatmap.series[0].data[0].value, tile.value, 'metric toggle preserves turnover area');
assert.equal(state.heatmap.series[0].data[0].itemStyle.color, tile.itemStyle.color, 'metric toggle preserves change color');
assert.match(c.template, /aria-label="港股热力图显示指标"/);
assert.match(c.template, /:aria-pressed="metric===m"/);
state.detailData = {quote:{code:'00700'}, minute:{previous:100,points:[{time:'09:32',price:101},{time:'10:37',price:102}]}, daily:{bars:[{date:'2026-12-16',open:100,close:102,low:99,high:103}]}};
assert.equal(state.detailHasChart, true);
const minuteChart = state.detailChart;
const times = minuteChart.xAxis.data;
const prices = minuteChart.series[0].data;
assert.deepEqual(Array.from(times.slice(149,153)), ['11:59','12:00','13:00','13:01']);
assert.equal(times[0], '09:30');
assert.equal(times.at(-1), '16:00');
assert.equal(minuteChart.xAxis.axisLabel.formatter('12:00'), '12:00/13:00');
assert.deepEqual(Array.from(prices.slice(0,3)), [null,null,101]);
assert.equal(prices[times.indexOf('10:37')], 102);
assert.ok(prices.slice(times.indexOf('10:37')+1).every(p => p === null));
assert.equal(minuteChart.tooltip.formatter([{dataIndex:68}]), '');
const auctionChart = state.lineChart({points:[{time:'16:00',price:102},{time:'16:08',price:103}]});
assert.equal(auctionChart.xAxis.data.at(-1), '16:10');
assert.equal(auctionChart.series[0].data[auctionChart.xAxis.data.indexOf('16:08')], 103);
const spark = state.lineChart(state.detailData.minute, true);
assert.deepEqual(spark.xAxis.data, times, 'index cards reserve the same session as detail charts');
assert.deepEqual(spark.series[0].data, prices, 'index cards leave untraded minutes empty');
assert.equal(spark.xAxis.show, false);
state.chartMode='daily'; assert.equal(state.detailChart.series[0].type,'candlestick');
state.initialCode='00700'; assert.equal(state.detailFields.length,5);
state.initialCode='HSTECH'; assert.equal(state.detailIsIndex,true);
assert.deepEqual(Array.from(state.detailFields, ([key]) => key), ['open','high','low']);
state.detailData.daily.bars = Array.from({length:250}, (_, i) => ({date:String(i),open:100,close:102,low:99,high:103}));
state.activePeriod=60; assert.equal(state.detailChart.dataZoom[0].start,76);
state.activePeriod=250; assert.equal(state.detailChart.dataZoom[0].start,0);
const detailTemplate = c.template.slice(0,c.template.indexOf('<template v-else>'));
for (const shared of ['stock-nav','profile','overview-line','quote-fields','listing-meta','charts-row single','chart-tabs','price-chart']) assert.ok(detailTemplate.includes(shared), 'shared A-share detail style: '+shared);
assert.ok(!/formula-bar|stock-indicators|暗盘|决策先锋|GS/.test(detailTemplate), 'unsupported indicators omitted rather than placeholder cards');
assert.match(detailTemplate, /:aria-pressed="chartMode==='daily'"/);
assert.match(c.template, /查看港股详情/);
assert.match(c.template, /lineChart\(r.minute,true\)/);
const echarts = require('../web/echarts.min.js');
for (const option of [state.heatmap, state.histogram, minuteChart, state.detailChart, spark]) {
  const chart = echarts.init(null, null, {renderer:'svg',ssr:true,width:800,height:400});
  chart.setOption(option);
  const svg = chart.renderToSVGString();
  assert.ok(svg.includes('<path'));
  if (option === minuteChart) for (const label of ['09:30','12:00/13:00','16:00']) assert.ok(svg.includes(label));
  chart.dispose();
}
assert.match(c.template, /<index-card v-for="r in result.indices"/);
assert.match(c.template, /class="visuals"/);
assert.match(c.template, /class="cap line flex tablebar"/);
assert.ok(!c.template.includes('<td><strong>'));
state.query = 'HK00700'; assert.equal(state.rows[0].code, '00700');
state.query = '腾讯'; assert.equal(state.rows.length, 2);
state.currency = 'CNY'; assert.equal(state.rows.length, 1);
state.currency = ''; state.query = ''; state.board = 'GEM'; assert.equal(state.rows[0].code, '08001');
assert.equal(state.value({}, 'price'), '—');
const html = fs.readFileSync(require.resolve('../web/index.html'), 'utf8');
assert.match(html, /hongkong-market v-else-if="hongKong"/);
assert.ok(html.indexOf('src="/hongkong.js"') < html.indexOf('src="/app.js"'));
const source = fs.readFileSync(require.resolve('../web/market.js'), 'utf8');
vm.runInContext(source + '\nthis.market=marketViews;', ctx);
const route = { ...ctx.market.data(), ...ctx.market.methods, tabs:Array.from({length:7},()=>['市场总览']), labTabs:{}, selected:'', code:'' };
ctx.location = {hash:'#/hongkong'}; ctx.document = {};
route.routeMarket(); assert.equal(route.hongKong, true); assert.equal(route.tab, 0);
assert.equal(ctx.document.title, '港股市场 · 资金雷达');
ctx.location.hash = '#/hongkong/00700'; route.routeMarket(); assert.equal(route.hongKong,true); assert.equal(route.hkSelectedCode,'00700'); assert.equal(route.tab,0);
for (const code of ['HSI', 'HSCEI', 'HSTECH']) {
  ctx.location.hash = '#/hongkong/index/' + code;
  route.routeMarket();
  assert.equal(route.hongKong, true);
  assert.equal(route.hkSelectedCode, code);
}
ctx.location.hash = '#/hongkong/index/UNKNOWN'; route.routeMarket(); assert.equal(route.hongKong, false);
ctx.location.hash = '#/funds'; route.routeMarket(); assert.equal(route.hongKong, false); assert.equal(route.tab, 6);
console.log('PASS: HK component template, quote breadth, missing values, search, filters, sorting and route isolation.');

ctx.history = {state:{},replaceState(state){this.state=state},pushState(state,unused,url){this.state=state;ctx.location.hash=url},back(){this.wentBack=true}};
ctx.window={scrollY:1450};ctx.location.hash='#/hongkong';
route.route=()=>{};route.hongKong=true;
route.openHongKongStock('00700');
assert.equal(ctx.history.state.fromHkList,true);
assert.equal(ctx.location.hash,'#/hongkong/00700');
route.backHongKong();assert.equal(ctx.history.wentBack,true);
ctx.location.hash='#/hongkong';route.openHongKongStock('HSI');
assert.equal(ctx.location.hash,'#/hongkong/index/HSI');
assert.equal(ctx.history.state.fromHkList,true);
ctx.history.state={};ctx.location.hash='#/hongkong/02513';route.backHongKong();assert.equal(ctx.location.hash,'#/hongkong');
assert.match(c.template,/v-if="detailQuote.stockConnect"/);
assert.match(c.template, /\$emit\('stock',r.code\)/);

assert.match(c.template,/港股热力图，查看全部/);
assert.ok(c.template.includes("$emit('view','cloud/hk/all')"));
assert.ok(!c.template.includes('<dialog'));
for (const [hash,url,market] of [['#/cloud/hk/all','https://dpyt.org/hk','hk'],['#/cloud/us/all','https://dpyt.org/us','us'],['#/cloud/a/all','https://dpyt.org/a/all?period=day&size=marketCap','a']]) {
  ctx.location.hash=hash; route.routeMarket();
  assert.equal(route.externalCloud,true); assert.equal(route.cloud,true);
  assert.equal(route.cloudUrl,url); assert.equal(route.cloudMarket,market);
}
assert.match(html,/@view="openView"><\/us-market>/);
assert.match(html,/@view="openView"><\/hongkong-market>/);
console.log('PASS: external HK/US heatmap routes, exact dpyt URLs and shared cloud viewer');

ctx.history.state={};ctx.history.wentBack=false;ctx.location.hash='#/watch';route.hongKong=false;
route.openHongKongStock('00939');
assert.equal(ctx.history.state.fromWatch,true);
assert.equal(ctx.history.state.fromHkList,false);
route.backHongKong();assert.equal(ctx.history.wentBack,true);
route.hongKong=true;route.openHongKongStock('00700');
assert.equal(ctx.history.state.fromWatch,true);
assert.match(c.template,/返回自选列表/);
console.log('PASS: Hong Kong favorites return to watchlist, detail navigation retains origin.');

// Match A-share responsiveness: only mobile stacks code beneath the name.
const marketCss = fs.readFileSync(require.resolve('../web/style.css'), 'utf8');
const hkCss = marketCss.slice(marketCss.indexOf('.hk-market td.left {'), marketCss.indexOf('.hk-market th button'));
assert.match(hkCss, /@media \(max-width: 600px\)\s*\{\s*\.hk-market td\.left > a\s*\{[^}]*display: inline-flex;[^}]*flex-direction: column;[^}]*vertical-align: middle;/);
assert.match(hkCss, /\.hk-market td\.left small\s*\{[^}]*display: block;[^}]*margin: 0;/);
assert.ok(!hkCss.split('@media')[0].includes('flex-direction'), 'desktop retains inline name/code layout');

assert.match(hkCss, /vertical-align: middle;\s*gap: 0;/);
assert.match(hkCss, /\.hk-market td\.left b \{ font-size: inherit; \}/);
assert.match(marketCss, /@media \(max-width: 600px\)\s*\{\s*\.hk-market \.hk-list-star\s*\{[^}]*width: 20px;[^}]*min-height: 20px;[^}]*margin-inline-end: 8px;/);
