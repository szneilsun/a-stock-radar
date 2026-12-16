const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const echarts = require(path.join(root, 'web/echarts.min.js'));
const source = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
const prefix = source.split('async function api(')[0];
const candle = source.slice(source.indexOf('    candle() {'), source.indexOf('\n  watch: {')).trimEnd().slice(0, -4);
const ctx = vm.createContext({Vue:{shallowRef:()=>({})},darkTheme:{value:false},echarts});
vm.runInContext(prefix + '\nthis.candle = ({' + candle + '}).candle; this.calc = minuteMacd;', ctx);
const bars = Array.from({length:250}, (_,i) => ({date: `2026-${String(1+Math.floor(i/28)).padStart(2,'0')}-${String(1+i%28).padStart(2,'0')}`,open:20+i*.01,close:20+i*.01+Math.sin(i/9),low:18+i*.01,high:22+i*.01,volume:500+i}));
for (const mode of ['day','week','month','year']) for(const showSignals of [false,true]) for(const count of [1,30,120]) {
  const model = {chartBars:bars, period:count, code:'600000', showSignals, records:[], averages:{}, maColors:{}, chartMode:mode, chartModes:{[mode]:mode}};
  const compact = ctx.candle.call(model);
  assert.equal(compact.grid.length,showSignals?4:2);
  assert.ok(!compact.series.some(s=>s.name==='MACD'));
  assert.equal(compact.dataZoom[0].startValue,bars.length-count);
  assert.equal(compact.dataZoom[1].xAxisIndex.length,compact.grid.length);
  const opt = ctx.candle.call({...model,showMacd:true});
  assert.equal(opt.grid.length, showSignals?5:3);
  assert.equal(opt.series.find(s=>s.name==='MACD').xAxisIndex,2);
  assert.equal(opt.xAxis.at(-1).axisLabel.show,true);
  if (showSignals) assert.equal(opt.grid.at(-2).height,144);
  for (let i=1;i<opt.grid.length;i++)
    assert.ok(opt.grid[i].top >= opt.grid[i-1].top + opt.grid[i-1].height + 38);
  const expected=ctx.calc(bars.map(b=>({price:b.close}))).at(-1);
  assert.equal(opt.series.find(s=>s.name==='DIF').data.at(-1),expected.dif);
  assert.equal(opt.series.find(s=>s.name==='DIF').data.length,bars.length);
  if (showSignals) {
    const lines=opt.series.find(s=>s.name==='活跃度').markLine.data;
    assert.deepEqual(Array.from(lines,l=>[l.yAxis,l.lineStyle.type]),[[1.56,'dashed'],[3,'solid'],[6,'dashed']]);
    assert.ok(opt.yAxis[4].max({max:1})>6);
    assert.ok(opt.yAxis[4].max({max:12})>12);
  }
  const chartHeight = Math.ceil(opt.grid.at(-1).top + opt.grid.at(-1).height + 58);
  const chart=echarts.init(null,null,{renderer:'svg',ssr:true,width:1200,height:chartHeight});
  chart.setOption(opt);
  const svg=chart.renderToSVGString();
  assert.ok(svg.includes('<path'));
  chart.setOption(compact,true);
  assert.ok(chart.renderToSVGString().includes('<path'));
  chart.dispose();
}
for (const dark of [false, true]) {
  ctx.darkTheme.value = dark;
  const values = [1.55, 1.56, 3, 3.01, 6, 6.01, null];
  const records = bars.slice(-values.length).map(({date}, i) => ({date, activity:values[i]}));
  records[0].dark=164104104;
  const {series} = ctx.candle.call({chartBars:bars.slice(-values.length), period:values.length, code:'600000', showSignals:true,
    records, averages:{}, maColors:{}, chartMode:'day', chartModes:{day:'日K'}});
  const data = series.find(s=>s.name==='活跃度').data;
  const {color:up, color0:down} = series[0].itemStyle;
  assert.deepEqual(Array.from(data, d=>d?.itemStyle.color), [
    down, 'transparent', 'transparent', up, up, up, undefined,
  ]);
  assert.equal(data[1].itemStyle.borderColor, bars.at(-6).close >= bars.at(-6).open ? up : down);
  const cap=series.find(s=>s.name==='超大牛线');
  assert.equal(cap.color,dark?'#ed18ff':'#a600ce');
  assert.equal(data[5].value,6);
  assert.equal(cap.data[4],null);
  assert.equal(cap.data[5]+data[5].value,values[5]);
  assert.equal(series.find(s=>s.name==='暗盘资金').data[0].value,164104104);
  assert.equal(data.at(-1), null);
  assert.deepEqual(Array.from(series.find(s=>s.name==='活跃度走势').data), values);
}
console.log('PASS: day/week/month/year, signal panels on/off, 1/30/120-bar windows, history EMA warmup, ECharts SVG rendering.');
