const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../web/index.html'), 'utf8');
const localStorage = {};
const methods = vm.runInNewContext('({' + source.slice(source.indexOf('    toggle(code)'), source.indexOf('    resetEmpty()')) + '})', {localStorage});
const state = {watch:[],data:{},toast(){},...methods};
state.toggle('920097');
assert.equal(state.watch.join(','), '920097');
assert.equal(localStorage.radarWatch, '["920097"]');
const row = {code:'920097',name:'N泓毅',sector:'汽车零部件',price:16.29,pct:20.76};
const computed = vm.runInNewContext('({' + source.slice(source.indexOf('    filtered()'), source.indexOf('    pages()', source.indexOf('    filtered()'))) + '})', {
  stockMatch:()=>true,
});
const list = {tab:4,q:'',boardStocks:[row],data:{stocks:[]},watch:state.watch,watchQuote:r=>r,sort:'amount',dir:-1};
assert.equal(computed.filtered.call(list)[0].code,'920097');
state.toggle('920097');
list.watch=state.watch;
assert.equal(computed.filtered.call(list).length,0);
assert.equal(localStorage.radarWatch,'[]');
const buttons = [...html.matchAll(/<button[^>]*@click(?:\.stop)?="toggle\((?:r\.code|code)\)"[^>]*>/g)].map(m=>m[0]);
assert.equal(buttons.length,3);
for (const button of buttons) assert.ok(!button.includes('920'),button);
assert.match(html,/v-if="!isIndex&&!code.startsWith\('920'\)" class="formula-bar"/);
console.log('PASS: Beijing watch add/remove persistence, watchlist inclusion and all three favorite buttons.');
