const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const source = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
const html = fs.readFileSync(require.resolve('../web/index.html'), 'utf8');
let scrolled=0;
const document={getElementById:id=>id==='list'?{scrollIntoView:()=>scrolled++}:null,title:''};
const location={hash:'#/stock/601899',pathname:'/',href:'http://localhost/#/stock/601899'};
const entries=[{url:'#/watch',state:{scroll:120}},{url:location.hash,state:{fromList:true}}];
let cursor=1;
const history={get state(){return entries[cursor].state},replaceState:(state,_,url)=>{entries[cursor]={state,url}},pushState:(state,_,url)=>{entries.splice(++cursor);entries[cursor]={state,url};location.hash='';location.href=url}};
const window={scrollY:240,scrollTo:()=>{}};
const context=vm.createContext({document,history,window,location});
function method(name) {
  const start=source.indexOf('    '+name+'(');
  return vm.runInContext('({'+source.slice(start,source.indexOf('\n    },',start)+7)+'})',context)[name];
}
const state={code:'601899',board:'star',boardPage:true,tab:4,sector:'半导体',concept:'机器人',q:'紫金',page:5,selected:'',close:method('close'),go:method('go'),pickSector:method('pickSector'),$nextTick:fn=>fn()};
Object.defineProperty(state,'stockHeaderIndustry',{get:()=>state.code?{name:'贵金属',pct:2.08}:null});
method('openIndustry').call(state,state.stockHeaderIndustry.name);
assert.equal(state.stockHeaderIndustry,null,'go clears detail industry before filtering');
assert.equal(state.sector,'贵金属','captured industry survives detail teardown');
assert.equal(state.tab,0);assert.equal(state.code,'');assert.equal(state.board,'all');assert.equal(state.boardPage,false);
assert.equal(state.concept,'');assert.equal(state.q,'');assert.equal(state.page,1);assert.equal(scrolled,1);
assert.equal(entries.length,3);assert.equal(entries[1].url,'http://localhost/#/stock/601899');assert.equal(entries[1].state.fromList,true);assert.equal(entries[1].state.scroll,240);assert.equal(entries[2].state.industry,'贵金属');
assert.equal(state.sectorOpen,false);assert.equal(state.conceptOpen,false);
method('openIndustry').call(state,undefined);assert.equal(state.sector,'贵金属');
assert.match(html,/@click="openIndustry\(stockHeaderIndustry.name\)"/);
assert.doesNotMatch(html,/@click="go\(0\);pickSector\(stockHeaderIndustry\)"/);
assert.match(source,/history.state\?\.industry/);
console.log('PASS: detail industry captured before navigation clears stock, all-market industry filter, pagination/search reset and list scroll.');
