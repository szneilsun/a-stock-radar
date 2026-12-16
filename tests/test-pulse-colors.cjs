const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'web/pulse.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(source + '\nthis.desk = pulseDesk;', context);
const { tone, stockTone } = context.desk.methods;
const model = {
  quotes: new Map([
    ['600001', { pct: 1.25 }],
    ['600002', { pct: -0.75 }],
    ['600003', { pct: 0 }],
  ]),
  tone,
};

assert.equal(stockTone.call(model, { code: '600001', pct: -2 }), 'up');
assert.equal(stockTone.call(model, { code: '600002', pct: 2 }), 'down');
assert.equal(stockTone.call(model, { code: '600003', pct: 2 }), '');
assert.equal(stockTone.call(model, { code: '600004', pct: -1 }), 'down');
assert.match(context.desk.template, /:class="stockTone\(r\)"/);
console.log('PASS: stock names use live quote colors with row fallback.');
