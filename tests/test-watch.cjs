const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const sessions = [9, 10, 11, 14, 15].map(d => '2026-12-' + String(d).padStart(2, '0'));
const code = '688347';
const day = sessions.at(-1);
const stock = {code, dark: 10};
const rows = sessions.map((date, i) => ({date, dark: i, dark_time: '15:00:00'}));
let items = [{code, main: 0, time: day + ' 14:00:00'}];
let backup = [];
const api = async path => {
  if (path.startsWith('funds?kind=main')) return {items: backup, source: '新浪财经'};
  if (path.startsWith('funds?kind=watch')) return {items, source: 'live'};
  if (path.startsWith('funds?kind=history')) return {items: [{time: sessions[3], main: 999}]};
  if (path.startsWith('formulas')) return {rows};
  return {};
};
const views = vm.runInNewContext(fs.readFileSync(require.resolve('../web/watch.js'), 'utf8') + '\nwatchViews', {api});
const ctx = {...views.data(), ...views.methods, watchKey: 'active', watch: [code],
  data: {day, stocks: [stock], indices: [{sessions}]}};

(async () => {
  await ctx.loadWatchQuotes();
  assert.equal(ctx.watchQuote(stock).main, 0);
  assert.equal(ctx.watchQuote(stock).dark3, 15);
  assert.equal(ctx.watchQuote({...stock, dark: 12}).dark5, 18);
  assert.equal(ctx.watchQuote({...stock, dark3: 0}).dark3, 0);
  items = [];
  rows[1].dark_time = '14:59:59';
  await ctx.loadWatchQuotes(true);
  assert.match(ctx.watchQuote(stock).mainTitle, /缓存/);
  assert.equal(ctx.watchQuote(stock).dark5, undefined);
  assert.equal(ctx.watchQuote(stock).dark3, 15);
  rows.splice(3, 1);
  await ctx.loadWatchQuotes(true);
  assert.equal(ctx.watchQuote(stock).dark3, undefined);
  backup = [{time: day + ' 15:00', main: 68082905.38}];
  await ctx.loadWatchQuotes();
  assert.equal(ctx.watchQuote(stock).main, 68082905.38);
  assert.match(ctx.watchQuote(stock).mainTitle, /新浪财经 2026-12-15 15:00/);
  items = [{code, main: 123, time: day + ' 15:00:00'}];
  ctx.data.day = '2026-12-16';
  await ctx.loadWatchQuotes();
  assert.equal(ctx.watchQuote(stock).main, undefined);
})();
