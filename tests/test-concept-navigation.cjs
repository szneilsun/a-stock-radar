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
const state={code:'601899',board:'star',boardPage:true,tab:4,sector:'半导体',concept:'机器人',q:'紫金',page:5,selected:'',close:method('close'),go:method('go'),chooseConcept:method('chooseConcept'),$nextTick:fn=>fn()};
method('related').call(state,'MCU芯片');
assert.equal(state.code,'');assert.equal(state.tab,0);assert.equal(state.board,'all');assert.equal(state.boardPage,false);
assert.equal(state.concept,'MCU芯片');assert.equal(state.sector,'');assert.equal(state.q,'');assert.equal(state.page,1);assert.equal(scrolled,1);
assert.equal(entries.length,3);assert.equal(entries[1].url,'http://localhost/#/stock/601899');
assert.equal(entries[1].state.fromList,true);assert.equal(entries[1].state.scroll,240);
assert.equal(entries[2].state.concept,'MCU芯片');
// Back retains stock detail, then its original watchlist; Forward retains concept.
cursor--;assert.match(entries[cursor].url,/#\/stock\/601899$/);
cursor--;assert.equal(entries[cursor].url,'#/watch');
cursor+=2;assert.equal(entries[cursor].state.concept,'MCU芯片');
method('related').call(state,undefined);assert.equal(entries.length,3);
assert.equal(state.sectorOpen,false);assert.equal(state.conceptOpen,false);
assert.match(html,/@click="related\(group.name\)"/);
assert.match(source,/history.state\?\.concept/);
const restoreStart=source.indexOf('        if (!location.hash && history.state?.concept)');
const restore=source.slice(restoreStart,source.indexOf('        if (this.boardPage) document.title',restoreStart));
state.concept='';state.sector='半导体';state.q='紫金';state.page=5;state.board='star';state.boardPage=true;state.tab=4;
vm.runInContext('(function(){'+restore+'})',context).call(state);
assert.equal(state.concept,'MCU芯片');assert.equal(state.sector,'');assert.equal(state.q,'');assert.equal(state.page,1);
assert.equal(state.board,'all');assert.equal(state.boardPage,false);assert.equal(state.tab,0);
console.log('PASS: concept detail history, Back/Forward origin, filter restoration, reset and missing-name guard.');
