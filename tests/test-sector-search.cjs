const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict');
const source = fs.readFileSync(require.resolve('../web/app.js'), 'utf8');
function method(name) {
  const start = source.indexOf('    ' + name + '(');
  return vm.runInNewContext('({' + source.slice(start, source.indexOf('\n    },', start) + 7) + '})', {finishSearchViewport:()=>{}})[name];
}
const state = {sectors:['白酒','白色家电','半导体','AI服务'],sectorQuery:'白'};
assert.deepEqual(Array.from(method('sectorOptions').call(state)), ['白酒','白色家电']);
state.sectorQuery=' ai '; assert.deepEqual(Array.from(method('sectorOptions').call(state)), ['AI服务']);
state.sectorQuery='不存在'; assert.equal(method('sectorOptions').call(state).length, 0);
state.sectorQuery=''; assert.equal(method('sectorOptions').call(state).length, 4);
let focused=0;
Object.assign(state,{sector:'白酒',page:5,sectorOpen:false,conceptOpen:true,$nextTick:fn=>fn(),$refs:{sectorInput:{focus:()=>focused++}}});
method('openSectors').call(state); assert.equal(state.sectorOpen,true);assert.equal(state.conceptOpen,false);assert.equal(focused,1);assert.equal(state.sectorQuery,'');assert.equal(state.sector,'白酒');
method('openSectors').call(state);assert.equal(state.sectorOpen,false);
method('chooseSector').call(state,'半导体'); assert.equal(state.sector,'半导体');assert.equal(state.page,1);assert.equal(state.sectorOpen,false);
method('chooseSector').call(state,'');assert.equal(state.sector,'');
Object.assign(state,{sectorOpen:true,conceptOpen:true,panel:'test'});method('close').call(state);assert.equal(state.sectorOpen,false);assert.equal(state.conceptOpen,false);
const html=fs.readFileSync(require.resolve('../web/index.html'),'utf8');
assert.match(html,/v-model.trim="sectorQuery"/);assert.match(html,/@keydown.enter.prevent="sectorOptions.length && chooseSector/);assert.match(html,/@keydown.esc.stop="sectorOpen=false"/);assert.match(html,/@click="sectorOpen=false;conceptOpen=false/);assert.doesNotMatch(html,/<select[^>]*class="sector-select"/);
console.log('PASS: sector search, empty results, case/whitespace, focus, toggle, selection, reset, menu closure and keyboard wiring.');
