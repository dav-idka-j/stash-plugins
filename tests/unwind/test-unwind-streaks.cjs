const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderStreaks = renderStreaks;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const scene = { __typename: 'Scene', id: '1', title: 'Scene One', paths: { screenshot: '/streak.jpg' } };
const stats = {
  year: 2025,
  longestStreak: { length: 2, start: '2025-01-01', end: '2025-01-02', events: [{ event: '2025-01-01', item: scene }] },
  longestDrySpell: { length: 1, start: '2025-01-03', end: '2025-01-03', events: [] },
};
const html = context.__renderStreaks(stats);
assert(html.includes('Anticipation &amp; Release'));
assert(!html.includes('section-subtitle'));
assert(html.includes('<strong>Best streak</strong> · 2 days'));
assert(html.includes('<strong>Dry spell</strong> · 1 day'));
assert(!html.includes('Anticipation streak'));
assert(!html.includes('Hover a pip to see the media behind that day.'));
assert.strictEqual((html.match(/class="streak-calendar-month"/g) || []).length, 12);
assert.strictEqual((html.match(/class="streak-calendar-day(?=[ "])/g) || []).length, 504);
assert.strictEqual((html.match(/streak-calendar-day is-best/g) || []).length, 2);
assert.strictEqual((html.match(/streak-calendar-day is-dry/g) || []).length, 1);
assert.strictEqual((html.match(/streak-calendar-preview/g) || []).length, 1);
assert(!html.includes('streak-pip'));
assert(html.includes('src="/streak.jpg"'));
assert(html.includes('Best streak · Scene One'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .streak-calendar { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));'));
assert(css.includes('.unwind-plugin-container .streak-calendar-day.is-best { background: var(--unwind-success); }'));
assert(css.includes('.unwind-plugin-container .streak-calendar-day.is-dry { background: var(--unwind-danger); }'));
assert(!css.includes('streak-pip'));
console.log('Anticipation & Release calendar heatmap tests passed');
