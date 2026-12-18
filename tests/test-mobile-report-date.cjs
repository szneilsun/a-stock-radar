const fs=require('node:fs'),assert=require('node:assert/strict');
const style=fs.readFileSync(require.resolve('../web/style.css'),'utf8');
const recap=fs.readFileSync(require.resolve('../web/recap.css'),'utf8');
assert.match(style,/@media \(max-width: 620px\)\s*\{[^]*?\.reader \.reader-heading select,\s*\.recap \.title select\s*\{[^}]*width: 176px;[^}]*min-width: 176px;[^}]*flex-shrink: 0;/);
assert.ok(!recap.includes('width: 128px;'));
assert.match(recap,/\.recap \.title select\s*\{[^}]*width: 176px;[^}]*flex-shrink: 0;/);
console.log('PASS: mobile morning/intraday/closing report date selectors reserve full-date width.');
