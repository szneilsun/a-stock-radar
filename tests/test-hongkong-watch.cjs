const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync(require.resolve('../web/app.js'),'utf8');
const localStorage={};
const methods=vm.runInNewContext('({'+source.slice(source.indexOf('    toggleHK(code)'),source.indexOf('    toggle(code)'))+'})',{localStorage});
const state={hkWatch:[],watch:['920097'],toast(){},...methods};
state.toggleHK('00700');
assert.equal(localStorage.radarHKWatch,'["00700"]');
state.toggleHK('01347');
assert.equal(state.hkWatch.join(','),'00700,01347');
state.toggleHK('00700');
assert.equal(localStorage.radarHKWatch,'["01347"]');
for(const bad of ['HSI','700','600000',12345,null])state.toggleHK(bad);
assert.equal(state.hkWatch.join(','),'01347');
assert.equal(state.watch.join(','),'920097');
const env=vm.createContext({pct:v=>v+'%',tone:()=>'',num:String,Date,Map});
vm.runInContext(fs.readFileSync(require.resolve('../web/hongkong.js'),'utf8')+';this.components=[hongKongMarket,hongKongFavorites]',env);
const [market,favorites]=env.components;
const rows=favorites.computed.rows.call({codes:['00700','01347'],items:[{code:'00700',name:'腾讯控股',price:400}]});
assert.equal(rows[0].name,'腾讯控股');assert.equal(rows[1].code,'01347');assert.equal(rows[1].price,undefined);
assert.equal(favorites.methods.value(rows[1],'price'),'—');
assert.match(market.template,/v-if="!detailIsIndex"[^>]+favorites.includes\(initialCode\)/);
assert.match(market.template,/@click.stop="\$emit\('favorite',r.code\)"/);
const vue=vm.createContext({});vm.runInContext(fs.readFileSync(require.resolve('../web/vue.global.prod.js'),'utf8'),vue);
for(const component of [market,favorites]){const errors=[];vue.Vue.compile(component.template,{decodeEntities:s=>s,onError:e=>errors.push(e.message)});assert.deepEqual(errors,[]);}
const html=fs.readFileSync(require.resolve('../web/index.html'),'utf8');
assert.match(html,/:favorites="hkWatch" @favorite="toggleHK"/);
assert.match(html,/<hongkong-favorites[^>]+@stock="openHongKongStock"/);
assert.match(market.template, /'已自选':'加自选'/);
assert.ok(!market.template.includes('已收藏'));
assert.match(market.template, /class="hk-list-star"/);
assert.ok(html.indexOf('<hongkong-favorites') > html.indexOf('<section v-else id="list">'));
assert.ok(html.indexOf('<hongkong-favorites') > html.indexOf('title="下一页"', html.indexOf('<section v-else id="list">')));
assert.match(fs.readFileSync(require.resolve('../web/style.css'),'utf8'), /\.hk-list-star\s*\{[^}]*margin-inline-end: 10px/s);
console.log('PASS: Hong Kong favorites persistence, toggle validation, A-share isolation, missing quotes, templates and navigation wiring.');

assert.match(market.template, /<i-c n="Star" :s="15" :class="\{gold:favorites.includes\(r.code\)\}"><\/i-c>/);
assert.match(favorites.template, /<i-c n="Star" :s="14" class="gold"><\/i-c>/);

assert.ok(!favorites.template.includes('class="fav"'));
assert.match(favorites.template, /<td class="left">.*<small>{{r.code}}.HK<\/small>.*class="watch-star"/);

assert.ok(!market.template.includes('<b :class="tone(r.pct)">{{r.name}}</b>'));

assert.match(favorites.template, /<th>总市值<\/th><th>所属板块<\/th><th>今开<\/th>/);
for (const key of ['amount','volume','turnover','floatCap','totalCap','open','high','low','previous'])
  assert.ok(favorites.template.includes("'"+key+"'"),key);
assert.equal(favorites.methods.value({price:10.04},'price'),'10.040');
assert.equal(favorites.methods.value({amount:NaN},'amount'),'—');

assert.match(favorites.template, /'floatCap','totalCap'\]"[^]*?{{r.sector\|\|'—'}}[^]*?\['open','high','low','previous'\]/);

const marketTable = market.template.slice(market.template.indexOf('<div class="scroll mobile-quote-scroll">'));
assert.ok(marketTable.indexOf("['totalCap','总市值（原币）']") < marketTable.indexOf('<th>行业 / 板块 / 币种</th>'));
assert.ok(marketTable.indexOf("['price','pct','change','amount','volume','turnover','totalCap']") < marketTable.indexOf("{{r.sector||'未分类'}}"));
assert.ok(marketTable.indexOf("{{r.sector||'未分类'}}") < marketTable.indexOf("{{r.lot||'—'}}"));
