const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
const ctx = vm.createContext({ location:{hash:''}, Vue: { shallowRef: (value) => ({value}) } });
vm.runInContext(source.slice(0, source.indexOf('const red =')), ctx);
vm.runInContext("initials.value = {'300502':'xys','600000':'pfyh','920001':'jygf'}", ctx);
const computedStart = source.indexOf('    globalResults()');
const computedEnd = source.indexOf('    boardStocks()', computedStart);
const methodsStart = source.indexOf('    chooseGlobalStock(');
const methodsEnd = source.indexOf('    tone,', methodsStart);
const computed = vm.runInContext('({' + source.slice(computedStart, computedEnd) + '})', ctx);
const methods = vm.runInContext('({' + source.slice(methodsStart, methodsEnd) + '})', ctx);
const state = {
  data: {stocks:[{code:'300502',name:'新易盛'},{code:'600000',name:'浦发银行'}],listingExtra:[{code:'920001',name:'金源股份'}]},
  q:'not matched',tab:4,sector:'unrelated',watch:[],globalQuery:'',globalSearchIndex:0,globalSearchOpen:true,
  openHongKongStock(code){ctx.location.hash='#/hongkong/'+code},
  openUSStock(code){ctx.location.hash='#/usmarket/'+code},
  $nextTick(fn){fn()},
  $refs: {globalSearchInput:{blur(){}}},detail(code){this.opened=code},...methods,
};
for (const [name, get] of Object.entries(computed)) Object.defineProperty(state, name, {get:()=>get.call(state)});
for (const [query, expected] of [['300502','300502'],['新易','300502'],['XYS','300502'],[' yh ', '600000'],['金源','920001']]) {
  state.globalQuery=query;
  assert.equal(state.globalResults[0]?.code,expected,query);
}
state.hkSearchItems = [{code:'00700',name:'腾讯控股'},{code:'00005',name:'汇丰控股'}];
for (const query of ['腾讯','00700','HK00700','00700.HK']) {
  state.globalQuery=query; assert.equal(state.globalResults[0]?.code,'00700',query);
}
state.chooseGlobalStock('00700'); assert.equal(ctx.location.hash,'#/hongkong/00700');
state.globalQuery='09988.HK'; assert.equal(state.globalDirectCode,'09988');
state.globalSearchKey({key:'Enter',preventDefault(){}}); assert.equal(ctx.location.hash,'#/hongkong/09988');
state.hkSearchItems=[];
state.globalQuery='';
assert.equal(state.globalResults.length,0);
state.globalQuery='不存在';
assert.equal(state.globalResults.length,0);
const event = key => ({key,preventDefault(){},stopPropagation(){this.stopped=true}});
state.globalQuery='300502';
state.globalSearchKey({...event('Enter'),isComposing:true});
assert.equal(state.opened,undefined);
state.globalSearchKey(event('Enter'));
assert.equal(state.opened,'300502');
assert.equal(state.globalSearchOpen,false);
assert.equal(state.globalQuery,'');
state.globalQuery='688123';
state.globalSearchKey(event('Enter'));
assert.equal(state.opened,'688123');
state.globalQuery='999999';
assert.equal(state.globalDirectCode,'');
state.globalQuery='0'; state.globalSearchOpen=true; state.globalSearchIndex=0;
assert.equal(state.globalResults.length,3);
state.globalSearchKey(event('ArrowUp'));
assert.equal(state.globalSearchIndex,2);
state.globalSearchKey(event('ArrowDown'));
assert.equal(state.globalSearchIndex,0);
const esc=event('Escape'); state.globalSearchKey(esc);
assert.equal(esc.stopped,true);
assert.equal(state.globalSearchOpen,false);
state.globalSearchOpen=true;
state.leaveGlobalSearch({currentTarget:{contains:()=>false},relatedTarget:null});
assert.equal(state.globalSearchOpen,false);
// Mixed A/HK matches must not silently disappear after the eighth result.
state.data.stocks.push(...['002347','300347','603477','688347'].map(code=>({code,name:code==='688347'?'华虹公司':'测试股票'})));
state.hkSearchItems=['00347','01347','02347','03347','08347'].map(code=>({code,name:'测试港股'}));
state.globalQuery='347';
assert.equal(state.globalResults.length,9);
assert.ok(state.globalResults.some(row=>row.code==='688347'));
let scrolled=false;
state.$refs.globalSearchResults={querySelector(selector){
  assert.equal(selector,'[aria-selected="true"]');
  return {scrollIntoView(options){assert.equal(options.block,'nearest');scrolled=true}};
}};
state.globalSearchOpen=true; state.globalSearchIndex=7;
state.globalSearchKey(event('ArrowDown'));
assert.equal(state.globalResults[state.globalSearchIndex].code,'688347');
assert.equal(scrolled,true);
state.globalSearchKey(event('Enter'));
assert.equal(state.opened,'688347');
state.globalQuery='688347';
assert.equal(state.globalResults[0].code,'688347');
state.globalQuery='HK347';
assert.ok(state.globalResults.every(row=>row.market==='HK'));
state.usSearchItems=[{code:'AAPL',name:'Apple Inc.'},{code:'NVDA',name:'NVIDIA'},{code:'BRK.B',name:'Berkshire'}];
for(const query of ['aapl','Apple','US:AAPL']) {
  state.globalQuery=query;assert.equal(state.globalResults[0].code,'AAPL');
}
state.globalQuery='US:NVDA';assert.equal(state.globalResults.length,1);
state.chooseGlobalStock('NVDA');assert.equal(ctx.location.hash,'#/usmarket/NVDA');
state.globalQuery='BRK.B';assert.equal(state.globalDirectCode,'BRK.B');
state.globalQuery='US:ZZZZ';assert.equal(state.globalDirectCode,'ZZZZ');
state.globalSearchIndex=0;state.globalSearchKey(event('Enter'));assert.equal(ctx.location.hash,'#/usmarket/ZZZZ');
const html=fs.readFileSync(require.resolve('../web/index.html'),'utf8');
assert.match(html,/i in \[0,4,9,1,2,3,5\]/);
assert.match(html,/i===0&&tab===6/);
assert.match(html,/v-if="\(!tab&&!boardPage\)\|\|tab===6"/);
assert.ok(!html.includes('aria-label="暗盘资金模块"'));
assert.match(html,/tabs\[tab===6\?0:tab\]/);
const marketTabs = html.slice(html.indexOf('aria-label="市场总览模块"'), html.indexOf('<span class="status"'));
assert.ok(marketTabs.indexOf('>大盘</button>') < marketTabs.indexOf('>短线</button>'));
assert.ok(marketTabs.indexOf('>短线</button>') < marketTabs.indexOf('>资金中心</button>'));
assert.ok(html.indexOf('class="global-search"')<html.indexOf('class="theme-picker"'));
const searchInput = html.match(/<input ref="globalSearchInput"[\s\S]*?\/>/)[0];
assert.match(searchInput, /placeholder="名称 \/ 代码 \/ 拼音缩写"/);
const css = fs.readFileSync(require.resolve('../web/theme.css'),'utf8');
assert.match(css, /\.global-search\s*\{[^}]*width: 210px;/);
assert.match(css, /\.global-search-field\s*\{[^}]*background: var\(--surface\);/);
assert.match(css, /\.global-search-field > svg\s*\{[^}]*flex-shrink: 0;/);
assert.match(css, /\[role="listbox"\][^{]*\{[^}]*max-height:[^}]*overflow-y: auto;/);
const connect = html.match(/<button class="connect"[\s\S]*?<\/button>/)[0];
assert.match(connect, /:aria-label=/);
assert.match(connect, /:title=/);
assert.match(connect, /<em v-if="upgrade\?\.newer">/);
assert.ok(!connect.includes('{{'), 'header data access is icon-only');
const vue = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve('../web/vue.global.prod.js'),'utf8'),vue);
const errors=[];
vue.Vue.compile(html.slice(html.indexOf('<div id="app"'),html.indexOf('<script',html.indexOf('<body>'))), {decodeEntities:s=>s,onError:e=>errors.push(e.message)});
assert.deepEqual(errors,[]);
console.log('PASS: global code/name/initials lookup, independent filters, keyboard, direct codes, navigation and Vue template');
