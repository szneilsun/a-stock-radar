const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
for (const [start, expected] of [
  ['2026-12-15T09:29:55', [5,10,15,20,25,30]],
  ['2026-12-15T11:29:55', [30]],
  ['2026-12-15T12:59:45', [15,20,25,30]],
  ['2026-12-15T14:59:55', [30]],
  ['2026-12-19T10:00:00', [30]],
  ['2026-10-01T10:00:00', [30]],
]) {
  let time = Date.parse(start + '+08:00'), tick;
  const calls = [];
  const ctx = vm.createContext({
    document: {hidden:false},
    closedDates:['2026-10-01'],
    Date: class extends Date { static now() { return time; } },
    setInterval(fn, ms) { assert.equal(ms,5000); tick = fn; },
  });
  vm.runInContext(source.slice(source.indexOf('function marketTimer('),source.indexOf('const app = createApp')),ctx);
  let elapsed = 0;
  ctx.marketTimer(() => calls.push(elapsed));
  while (elapsed < 30) { elapsed += 5; time += 5000; tick(); }
  assert.deepEqual(calls,expected);
  ctx.document.hidden = true;
  time += 30000;
  tick();
  assert.deepEqual(calls,expected);
}
console.log('PASS: Shanghai opening, lunch, reopening, close, weekend and hidden tab');
const ctx = vm.createContext({});
vm.runInContext(source.slice(source.indexOf('function mergeMarket('),source.indexOf('const app = createApp')),ctx);
const prev = {revision:'10', stocks:[{code:'a',price:1},{code:'b',price:2}]};
const same = ctx.mergeMarket(prev,{base:'10',revision:'10',changed:{},delay:5});
assert.equal(same.stocks,prev.stocks);
assert.equal(same.delay,5);
const next = ctx.mergeMarket(prev,{base:'10',revision:'11',order:['c','b'],changed:{c:{code:'c',price:3},b:{price:4}}});
assert.deepEqual(JSON.parse(JSON.stringify(next.stocks)),[{code:'c',price:3},{code:'b',price:4}]);
assert.equal(prev.stocks[1].price,2);
assert.throws(()=>ctx.mergeMarket(next,{base:'10',changed:{}}));
assert.equal(ctx.mergeMarket(next,prev),prev);
console.log('PASS: unchanged, reordered, added, removed, stale and full market responses');
