const vm = require('node:vm'), fs = require('node:fs'), assert = require('node:assert/strict');
const ctx = vm.createContext({});
for(const name of ['vue.global.prod','intelligence']) vm.runInContext(fs.readFileSync(require.resolve('../web/'+name+'.js'),'utf8'),ctx);
const c=vm.runInContext('researchDesk',ctx);
ctx.Vue.compile(c.template,{decodeEntities:s=>s,onError:e=>{throw e}});
const s={...c.data(), ...c.methods, watchlist:['600001']};
for(const [name,get] of Object.entries(c.computed))Object.defineProperty(s,name,{get:get.bind(s)});
const row={name:'甲公司',code:'600001',board:'主板',score:71,risk:'低',eligible:true,cap:120,returns:{5:2},pct:-1,dark:1,dark5:3,sector:'银行'};
s.data={rows:[row,{...row,code:'300001',name:'乙公司',board:'创业板',dark5:null}],markets:[],sectors:[]};
assert.equal(s.picks.length,2);
s.profile.only=true;
assert.equal(s.picks.length,1);
for(const q of ['最近5天资金流入但涨幅小','排除创业板和科创板，流通市值50亿到300亿','自选中资金背离']){
  s.asked=q;assert.equal(s.answer.rows.length,1);assert.equal(s.answer.rows[0].code,'600001');
}
s.asked='比较甲公司和乙公司';assert.equal(s.answer.rows.length,2);
s.data.stale=true;assert.equal(s.picks.length,0);
s.track(row);assert.equal(s.tracked.length,1);s.track(row);assert.equal(s.tracked.length,0);
console.log('PASS: research template, watch filters, local questions, stale guard and tracking');
s.data.generated='2026-09-18 15:30';row.price=12;
s.draft={code:'600001',qty:100,cost:10};s.savePosition();
assert.equal(s.allocation.profit,200);assert.equal(s.allocation.groups[0].pct,100);
s.draft={code:'600001',qty:-100,cost:10};s.savePosition();assert.equal(s.allocation.total,1200);
s.positions.push({code:'600002',qty:100,cost:1});assert.equal(s.allocation.missing,1);
