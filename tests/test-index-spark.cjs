const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
const prefix = source.split('async function api(')[0];
const method = source.slice(source.indexOf('    spark(idx) {'), source.indexOf('    format(r, k) {'));
const ctx = { Vue: { shallowRef: () => ({}) }, echarts: require('../web/echarts.min.js') };
vm.runInNewContext(prefix + '\nthis.spark = ({' + method + '}).spark; this.times = slots;', ctx);
const spark = ctx.times.map((_, i) => 3000 + i);
for (const [time, last] of [['09:30', 0], ['10:30', 60], ['11:30', 120], ['12:30', 120],
  ['13:00', 121], ['14:00', 181], ['14:59', 240], ['15:00', 241]]) {
  const opt = ctx.spark({ spark, sparkTimes: ctx.times, asof: '2026-12-15 ' + time + ':00', pct: 1 });
  const data = opt.series[0].data;
  assert.equal(opt.xAxis.data.length, 242);
  assert.equal(data.length, 242);
  assert.equal(data[last], spark[last]);
  assert.ok(data.slice(last + 1).every(v => v === null));
}
const sparse = ctx.spark({spark: [11, 13], sparkTimes: ['09:30', '09:32'], asof: '2026-12-15 15:00:00'});
assert.equal(sparse.series[0].data.filter(v => v !== null).length, 2);
console.log('PASS: fixed index timeline, lunch, close, missing and future quotes');
