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
  const opt = ctx.candle.call(model);
  assert.equal(opt.grid.length, showSignals?5:3);
  assert.equal(opt.series.find(s=>s.name==='MACD').xAxisIndex,2);
  assert.equal(opt.xAxis.at(-1).axisLabel.show,true);
  assert.ok(opt.yAxis[2].interval>0);
  const expected=ctx.calc(bars.map(b=>({price:b.close}))).at(-1);
  assert.equal(opt.series.find(s=>s.name==='DIF').data.at(-1),expected.dif);
  assert.equal(opt.series.find(s=>s.name==='DIF').data.length,count);
  const chart=echarts.init(null,null,{renderer:'svg',ssr:true,width:1200,height:showSignals?864:650});
  chart.setOption(opt);
  const svg=chart.renderToSVGString();
  assert.ok(svg.includes('MACD(12,26,9)'));
  chart.dispose();
}
console.log('PASS: day/week/month/year, signal panels on/off, 1/30/120-bar windows, history EMA warmup, ECharts SVG rendering.');
