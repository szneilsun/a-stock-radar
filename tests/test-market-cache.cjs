const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
(async () => {
  let now=100000, calls=[], pending=[];
  const ctx=vm.createContext({Date:class extends Date {static now(){return now;}}, Vue:{markRaw:v=>v},
    api(path){calls.push(path);return new Promise((resolve,reject)=>pending.push({resolve,reject}));}});
  for(const name of ['hongkong','usmarket'])vm.runInContext(fs.readFileSync(require.resolve('../web/'+name+'.js'),'utf8'),ctx);
  vm.runInContext('this.hooks={hk:hongKongMarket,us:usMarket,hkCache:hkMarketCache,usCache:usMarketCache,fetchHongKong,fetchUSMarket,createMarketCache};',ctx);
  const h=ctx.hooks, flush=()=>new Promise(setImmediate);
  const snapshot={items:[{code:'00700',price:100}],indices:[]};
  const first=h.fetchHongKong(),same=h.fetchHongKong();
  assert.equal(first,same,'search and market deduplicate in-flight requests');
  pending.shift().resolve(snapshot);await first;
  await h.fetchHongKong();assert.equal(calls.length,1,'fresh snapshot skips HTTP');
  const state={...h.hk.data(),...h.hk.methods,initialCode:'',pages:1,$emit(){}};
  const freshMount=state.refresh();assert.equal(state.result,snapshot,'remount immediately hydrates snapshot');await freshMount;
  assert.equal(calls.length,1);
  now+=30001;const expired=state.refresh();assert.equal(state.result,snapshot,'expired snapshot stays visible');
  pending.shift().reject(Error('offline'));await expired;
  assert.equal(state.result,snapshot);assert.ok(state.error);
  const manual=h.fetchHongKong(true);assert.equal(calls.at(-1),'hongkong?refresh=1');
  pending.shift().resolve(snapshot);await manual;
  const us=h.fetchUSMarket();pending.shift().resolve({items:[{code:'AAPL'}]});await us;
  now+=30001;await h.fetchUSMarket();assert.equal(calls.filter(p=>p==='usmarket').length,1,'US TTL independent at 60 seconds');
  for(const [kind,code] of [['hk','00700'],['us','AAPL']]){
    const component=h[kind], model={...component.data(),...component.methods};
    const loading=model.loadDetail(code);const detail={quote:{code,price:101},minute:{points:[{price:101}]},daily:{bars:[]}};
    pending.shift().resolve(detail);await loading;
    const remount={...component.data(),...component.methods};const before=calls.length;
    const ready=remount.loadDetail(code);assert.equal(remount.detailData,detail,'detail immediately hydrates on revisit');await ready;
    assert.equal(calls.length,before,'fresh detail does not refetch');
    const forced=remount.loadDetail(code,true);assert.match(calls.at(-1),/&refresh=1$/);
    pending.shift().resolve(detail);await forced;
    const other=remount.loadDetail(kind==='hk'?'00005':'MSFT');assert.equal(remount.detailData,null,'never show another stock data');
    pending.shift().reject(Error('offline'));await other;
  }
  const cache=h.createMarketCache(30000,2);
  for(const key of ['a','b','c']){const request=cache.get(key,key);pending.shift().resolve({value:key});await request;}
  assert.equal(cache.peek('a'),null,'bounded cache evicts oldest detail');
  const stale=cache.get('stale','stale');pending.shift().resolve({stale:true,items:[]});await stale;
  now+=5001;const retry=cache.get('stale','stale');pending.shift().resolve({items:[]});await retry;
  assert.equal(calls.filter(p=>p==='stale').length,2,'stale payload has short retry TTL');
  console.log('PASS: cross-page HK/US snapshot/detail cache, TTL, deduplication, immediate hydration, manual bypass, failures, isolation and eviction');
})().catch(error=>{console.error(error);process.exitCode=1;});
