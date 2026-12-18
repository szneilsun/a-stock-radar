const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const echarts = require(path.join(root, 'web/echarts.min.js'));
const source = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8').split('async function api(')[0];
const context = vm.createContext({ Vue: { shallowRef: () => ({}) }, darkTheme: { value: false }, echarts });
vm.runInContext(source + '\nthis.test = { minuteMacd, minuteOption, slots };', context);
const { minuteMacd, minuteOption, slots } = context.test;
const flat = minuteMacd([{price:10}, {price:10}, null, {price:10}]);
assert.equal(flat[2], null);
assert.ok(flat.filter(Boolean).every(m => m.dif === 0 && m.dea === 0 && m.macd === 0));
const rising = minuteMacd([{price:10}, {price:11}]);
const dif = 2/13 - 2/27;
assert.ok(Math.abs(rising[1].dif - dif) < 1e-12);
assert.ok(Math.abs(rising[1].dea - dif * .2) < 1e-12);
assert.ok(Math.abs(rising[1].macd - dif * 1.6) < 1e-12);
const gap = minuteMacd([{price:10}, null, {price:11}]);
assert.equal(gap[2].dif, rising[1].dif);
for (const dark of [false, true]) {
  context.darkTheme.value = dark;
  for (const count of [1, 120, 242]) {
    const points = Array.from({length:count}, (_,i) => ({time:slots[i], price:77 + Math.sin(i / 18), avg:77, volume:100+i}));
    const option = minuteOption({points, previous:76});
    assert.equal(option.grid.length, 3);
    assert.deepEqual(Array.from(option.grid, ({top,height}) => [top,height]), [[14,280],[342,100],[510,150]]);
    assert.equal(option.xAxis[2].axisLabel.show, true);
    assert.ok(option.title[0].top > option.grid[0].top + option.grid[0].height);
    assert.ok(option.title[0].top + 24 < option.grid[1].top);
    assert.ok(option.title[1].top > option.grid[1].top + option.grid[1].height);
    assert.ok(option.title[1].top + 40 < option.grid[2].top);
    assert.match(fs.readFileSync(path.join(root, 'web/style.css'), 'utf8'), /\.minutes\s*\{\s*height:\s*700px/);
    assert.equal(option.series.length, 6);
    assert.equal(option.series[3].data.filter(Boolean).length, count);
    assert.match(option.tooltip.formatter([{dataIndex:count-1}]), /MACDFS.*\nDIF/s);
    const chart = echarts.init(null, null, {renderer:'svg', ssr:true, width:1200, height:700});
    chart.setOption(option);
    const svg = chart.renderToSVGString();
    assert.ok(svg.includes('MACDFS(12,26,9)'));
    chart.dispose();
  }
}
console.log('PASS: EMA math, missing slots, flat/single/partial/full sessions, light/dark ECharts SVG rendering.');
