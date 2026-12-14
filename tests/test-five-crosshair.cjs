const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const echarts = require(path.join(root, 'web/echarts.min.js'));
const source = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
const prefix = source.split('async function api(')[0];
const computed = source.slice(source.indexOf('    fiveChart() {'), source.indexOf('    averages() {'));
const ctx = vm.createContext({ Vue: { shallowRef: () => ({}) }, darkTheme: { value: false }, echarts });
vm.runInContext(prefix + '\nthis.five = ({' + computed + '}).fiveChart;', ctx);
for (const dark of [false, true]) {
  ctx.darkTheme.value = dark;
  const option = ctx.five.call({ seriesBars: Array.from({ length: 5 }, (_, day) => ({
    date: `2026-12-${10 + day}`,
    points: Array.from({ length: 30 }, (_, i) => ({ time: `09:${30 + i}`, price: 10 + Math.sin(i / 5), volume: 100 + i })),
  })) });
  assert.equal(option.tooltip.axisPointer.type, 'cross');
  assert.equal(option.yAxis[0].axisPointer.snap, false);
  assert.equal(option.yAxis[0].axisPointer.label.formatter({ value: 10.126 }), '10.13');
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 1200, height: 460 });
  chart.setOption(option);
  const axis = chart.getModel().getComponent('yAxis', 0).axis;
  for (const price of [9.6, 10.4]) {
    chart.dispatchAction({ type: 'updateAxisPointer', x: 400, y: axis.toGlobalCoord(axis.dataToCoord(price)) });
    const pointer = chart.getModel().getComponent('yAxis', 0).option.axisPointer;
    assert.equal(pointer.status, 'show');
    assert.ok(Math.abs(pointer.value - price) < 1e-8, 'horizontal guide should follow mouse price without snapping');
  }
  assert.ok(chart.renderToSVGString().includes('<svg'));
  chart.dispose();
}
console.log('PASS: five-day chart horizontal price guide, free mouse tracking, label format, light/dark SVG rendering.');
