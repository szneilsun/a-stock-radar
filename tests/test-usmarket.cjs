const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const ctx=vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../web/vue.global.prod.js'),'utf8'),ctx);
const source=fs.readFileSync(require.resolve('../web/app.js'),'utf8');
vm.runInContext(source.slice(0,source.indexOf('const fields ='))+source.slice(source.indexOf('const axis ='),source.indexOf('// A free-moving')),ctx);
vm.runInContext(fs.readFileSync(require.resolve('../web/hongkong.js'),'utf8')+fs.readFileSync(require.resolve('../web/usmarket.js'),'utf8')+';this.c=usMarket',ctx);
const c=ctx.c,errors=[];
ctx.Vue.compile(c.template,{decodeEntities:s=>s,onError:e=>errors.push(e.message)});
assert.deepEqual(errors,[]);
const state={...c.data(),...c.methods};
for(const [k,get]of Object.entries(c.computed))Object.defineProperty(state,k,{get:()=>get.call(state)});
state.result.items=[
 {code:'AAPL',name:'Apple Inc.',board:'Nasdaq',sector:'科技',currency:'USD',price:100,pct:2,totalCap:1000,volume:10},
 {code:'NVDA',name:'NVIDIA',board:'Nasdaq',sector:'科技',currency:'USD',price:50,pct:-1,totalCap:500,volume:20},
 {code:'BRK.B',name:'Berkshire',board:'NYSE',sector:'金融',currency:'USD',price:200,pct:0,totalCap:200,volume:0},
 {code:'MISS',name:'Missing',board:'NYSE',missing:true},
];
assert.equal(state.rows[0].code,'AAPL');assert.equal(state.marketCap,1700);
assert.equal(state.heatRows[0].amount,1500);assert.equal(state.heatRows[0].pct,0.5);
assert.equal(state.traded.length,3);assert.equal(state.tradedBreadth.join(','),'1,1,1');
state.metric='市值';assert.ok(state.heatmap.series[0].label.formatter({data:state.heatmap.series[0].data[0]}).includes('1500'));
state.query='us:aapl';assert.equal(state.rows.length,1);
state.query='';state.board='NYSE';assert.equal(state.rows.length,2);
assert.ok(!c.template.includes('港股'));
assert.ok(!c.template.includes('港股通'));
assert.ok(!c.template.includes("['amount',"));
assert.match(c.template, /<index-card v-for="r in result.indices"/);
assert.match(c.template, /<th>行业 \/ 板块 \/ 币种<\/th>\s*<\/tr>/);
assert.ok(!c.template.includes('行情状态'));
assert.match(c.template,/美东 EST\/EDT/);
const html=fs.readFileSync(require.resolve('../web/index.html'),'utf8');
assert.ok(html.indexOf('>港股</button>')<html.indexOf('>美股</button>'));
assert.match(html,/<us-market v-if="usMarketView"/);
assert.match(html,/<hongkong-market v-else-if="hongKong"/);
console.log('PASS: US market template, shared charts, market-cap heatmap, breadth, filtering, missing fields and tab isolation');

vm.runInContext(fs.readFileSync(require.resolve('../web/market.js'),'utf8')+';this.market=marketViews',ctx);
const route={...ctx.market.data(),...ctx.market.methods,tabs:Array.from({length:7},()=>['市场总览']),labTabs:{},selected:'',code:''};
ctx.location={hash:'#/usmarket'};ctx.document={};route.routeMarket();
assert.equal(route.usMarketView,true);assert.equal(route.hongKong,false);assert.equal(route.tab,0);
assert.equal(ctx.document.title,'美股市场 · 资金雷达');
ctx.location.hash='#/usmarket/brk.b';route.routeMarket();assert.equal(route.usSelectedCode,'BRK.B');
ctx.location.hash='#/hongkong';route.routeMarket();assert.equal(route.usMarketView,false);assert.equal(route.hongKong,true);
let savedScroll;
ctx.history={state:{},replaceState(state){this.state=state;savedScroll=state.scroll},pushState(state,unused,url){this.state=state;ctx.location.hash=url},back(){this.wentBack=true}};
ctx.window={scrollY:1450};ctx.location.hash='#/usmarket';route.usMarketView=true;route.route=()=>{};
route.openUSStock('AAPL');assert.equal(savedScroll,1450);assert.equal(ctx.history.state.fromUSList,true);
assert.equal(ctx.location.hash,'#/usmarket/AAPL');route.backUSMarket();assert.equal(ctx.history.wentBack,true);
ctx.history.state={};ctx.location.hash='#/usmarket/NVDA';route.backUSMarket();assert.equal(ctx.location.hash,'#/usmarket');
assert.match(c.template,/\$emit\('stock',r.code\)/);
console.log('PASS: US routes, channel isolation, saved list scroll and back navigation');

const minute={previous:100,points:[{time:'09:29',price:99},{time:'09:30',price:101},{time:'09:32',price:102},{time:'16:01',price:103}]};
for(const compact of [false,true]) {
  const chart=state.lineChart(minute,compact);
  assert.equal(chart.xAxis.data.length,391);assert.equal(chart.xAxis.data[0],'09:30');assert.equal(chart.xAxis.data.at(-1),'16:00');
  assert.equal(chart.series[0].data[0],101);assert.equal(chart.series[0].data[1],null);
  assert.equal(chart.series[0].data[2],102);assert.equal(chart.series[0].data.at(-1),null);
  assert.equal(chart.series[0].connectNulls,false);assert.equal(chart.series[0].smooth,false);
}
assert.equal(state.lineChart({...minute,sessionEnd:'13:00'}).xAxis.data.at(-1),'13:00');
assert.ok(state.lineChart({points:[]}).series[0].data.every(v=>v===null));
ctx.location.hash='#/usmarket/index/GSPC';route.routeMarket();assert.equal(route.usSelectedCode,'^GSPC');assert.equal(route.usMarketView,true);
ctx.location.hash='#/usmarket';route.openUSStock('^DJI');assert.equal(ctx.location.hash,'#/usmarket/index/DJI');
const indexCardSource = source.slice(source.indexOf("app.component('index-card',"), source.indexOf("app.component('market-cloud',"));
let indexCard;
ctx.app = {component(name, component) { assert.equal(name, 'index-card'); indexCard = component; }};
vm.runInContext(indexCardSource, ctx);
ctx.Vue.compile(indexCard.template,{decodeEntities:s=>s,onError:e=>errors.push(e.message)});
assert.deepEqual(errors, []);
assert.match(indexCard.template,/查看指数详情/);
const called = [];
const click = {button:0, preventDefault() { called.push('prevent'); }};
const indexLink = {$emit(name) { called.push(name); }};
indexCard.methods.open.call(indexLink, {...click, metaKey:true});
indexCard.methods.open.call(indexLink, click);
assert.deepEqual(called, ['prevent','open']);
assert.match(c.template,/查看分时原始数据/);
console.log('PASS: US regular-session fixed axis, null gaps/future slots, early close, index routing and source link');

const referenceChart=state.lineChart({previous:88.71,points:[{time:'09:30',price:89},{time:'09:32',price:90.23},{time:'10:00',price:90}]});
assert.equal(referenceChart.yAxis.length,2);
assert.ok(referenceChart.yAxis[0].min<88.71);
assert.ok(referenceChart.yAxis[0].max>90.23);
assert.ok(Math.abs((referenceChart.yAxis[0].min+referenceChart.yAxis[0].max)/2-88.71)<1e-10);
assert.equal(referenceChart.yAxis[1].axisLabel.formatter(88.71),'0.00%');
assert.equal(referenceChart.yAxis[1].axisLabel.formatter(88.71*1.01),'+1.00%');
const marks=referenceChart.series[0].markLine.data;
assert.equal(marks[0].yAxis,88.71);assert.match(marks[0].label.formatter,/昨收 88.710/);
assert.equal(marks.length,2,'only bridge the short gap, not 28 minutes or future time');
assert.equal(marks[1][0].coord[0],'09:30');assert.equal(marks[1][1].coord[0],'09:32');
assert.equal(referenceChart.series[0].data[1],null,'no synthetic minute price');
assert.equal(state.lineChart({previous:null,points:[{time:'09:30',price:2}]}).yAxis.length,1);
const echarts=require('../web/echarts.min.js');
for(const points of [[],[{time:'09:30',price:88.71}],[{time:'09:30',price:87}],[{time:'09:30',price:90},{time:'09:32',price:90.23}]]) {
  const chart=echarts.init(null,null,{renderer:'svg',ssr:true,width:1200,height:460});
  chart.setOption(state.lineChart({previous:88.71,points}));
  const left=chart.getModel().getComponent('yAxis',0).axis;
  const right=chart.getModel().getComponent('yAxis',1).axis;
  assert.ok(Math.abs(left.dataToCoord(88.71)-left.getExtent()[1]/2)<1e-6,'previous close is centered');
  assert.equal(left.dataToCoord(88.71),right.dataToCoord(88.71));
  assert.match(chart.renderToSVGString(),/昨收 88.710/);chart.dispose();
}
console.log('PASS: centered previous-close reference, aligned price/percentage axes, honest dashed short gaps and SVG rendering');

assert.match(c.template,/美股热力图，查看全部/);
assert.ok(c.template.includes("$emit('view','cloud/us/all')"));
assert.ok(!c.template.includes('<dialog'));
