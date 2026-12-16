const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
(async () => {
  let tick, interval, listener, removed, cleared, requests = [], resolveRequest;
  const ctx = vm.createContext({
    document: {hidden:false, addEventListener(event, fn) { assert.equal(event,'visibilitychange'); listener=fn; },
      removeEventListener(event, fn) { assert.equal(event,'visibilitychange'); removed=fn; }},
    setInterval(fn, ms) { tick=fn; interval=ms; return 42; },
    clearInterval(id) { cleared=id; },
    Vue: {markRaw: value => value},
    api(path) { requests.push(path); return new Promise(resolve => { resolveRequest=resolve; }); },
  });
  vm.runInContext(fs.readFileSync(require.resolve('../web/hongkong.js'),'utf8') +
    fs.readFileSync(require.resolve('../web/usmarket.js'),'utf8') + ';this.component=usMarket;', ctx);
  const c=ctx.component, s={...c.data(),...c.methods,auto:true,initialCode:'LOGI'};
  s.autoRefresh=s.autoRefresh.bind(s);
  c.mounted.call(s);
  assert.equal(interval,60000);
  assert.equal(requests.length,1);
  tick(); assert.equal(requests.length,1,'no overlapping detail requests');
  const payload = price => ({quote:{code:'LOGI',price},minute:{points:[{time:'10:00',price}]},daily:{bars:[]}});
  resolveRequest(payload(100)); await new Promise(setImmediate);
  tick(); assert.match(requests.at(-1),/usmarket\/detail\?code=LOGI&refresh=1$/);
  resolveRequest(payload(101)); await new Promise(setImmediate);
  assert.equal(s.detailData.minute.points[0].price,101,'poll replaces plotted data');
  s.auto=false; tick(); assert.equal(requests.length,2,'auto off suspends polling');
  s.auto=true; ctx.document.hidden=true; listener(); tick();
  assert.equal(requests.length,2,'hidden pages do not poll');
  ctx.document.hidden=false; listener();
  assert.equal(requests.length,3,'returning to page refreshes immediately');
  resolveRequest(payload(102)); await new Promise(setImmediate);
  c.watch.auto.call(s,true); assert.equal(requests.length,4,'enabling auto refreshes immediately');
  resolveRequest(payload(103)); await new Promise(setImmediate);
  s.initialCode='^GSPC'; tick(); assert.match(requests.at(-1),/code=%5EGSPC&refresh=1$/);
  c.beforeUnmount.call(s); assert.equal(cleared,42); assert.equal(removed,listener);
  resolveRequest({quote:{code:'^GSPC',price:999}}); await new Promise(setImmediate);
  assert.equal(s.detailData,null,'late response cannot update unmounted detail');
  assert.match(c.template,/自动刷新 · 每60秒/);
  assert.match(c.template,/\$emit\('update:auto',\$event.target.checked\)/);
  assert.match(fs.readFileSync(require.resolve('../web/index.html'),'utf8'), /ref="usmarket" v-model:auto="auto"/);
  console.log('PASS: US detail/index auto polling, fresh chart data, visibility/auto resume, overlap guard and cleanup');
})().catch(error => { console.error(error); process.exitCode=1; });
