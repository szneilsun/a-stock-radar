const fs = require('node:fs');
const assert = require('node:assert/strict');
const css = fs.readFileSync(require.resolve('../web/style.css'), 'utf8');
const html = fs.readFileSync(require.resolve('../web/index.html'), 'utf8');
const hk = fs.readFileSync(require.resolve('../web/hongkong.js'), 'utf8');
const mobile = css.slice(css.indexOf('/* Reserve one viewport'));
assert.match(mobile, /@media \(max-width: 600px\)/);
assert.match(mobile, /container-type: inline-size/);
assert.match(mobile, /table-layout: fixed/);
assert.match(html, /'mobile-quote-scroll':tab===0/);
assert.match(html, /<colgroup v-if="tab===0">/);
assert.match(hk, /table class="mobile-hk-quotes"><colgroup>/);
const width = selector => {
  const rule = mobile.slice(mobile.indexOf(selector));
  return Number(rule.match(/width: (\d+)cqw/)[1]);
};
const metrics = ['price','pct','change','amount'].reduce((sum, key) => sum + width('.mobile-quote-scroll col.quote-'+key), 0);
assert.equal(width('.mobile-a-quotes col.quote-favorite') + width('.mobile-a-quotes col.quote-name') + metrics, 100, 'A first five fields fit viewport including favorite');
assert.equal(width('.mobile-hk-quotes col.quote-name') + metrics, 100, 'HK first five fields fit viewport');
assert.match(mobile, /text-overflow: ellipsis/);
console.log('PASS: mobile A/HK quote column tracks, five-field viewport budget, scoped layout and long-name truncation.');

assert.match(mobile, /\.mobile-a-quotes th:nth-child\(n\+3\):nth-child\(-n\+6\),\s*\.mobile-a-quotes td:nth-child\(n\+3\):nth-child\(-n\+6\),\s*\.mobile-hk-quotes th:nth-child\(n\+2\):nth-child\(-n\+5\),\s*\.mobile-hk-quotes td:nth-child\(n\+2\):nth-child\(-n\+5\)\s*\{\s*padding-left: 0;\s*padding-right: 12px;/);
