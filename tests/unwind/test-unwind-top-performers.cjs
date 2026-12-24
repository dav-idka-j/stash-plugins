const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderTopPerformers = renderTopPerformers;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const performers = Array.from({ length: 5 }, (_, index) => ({
  id: String(index + 1), name: index === 0 ? 'Performer <One>' : `Performer ${index + 1}`,
  image_path: index === 0 ? '/performer-one.jpg' : null, count: 20 - index, itemCount: index === 0 ? 1 : 3,
}));
const item = (index) => ({ __typename: 'Scene', id: String(index), title: `Scene ${index}`, paths: { screenshot: `/year-${index}.jpg` } });
const stats = {
  year: 2025, topPerformers: performers, activityMetric: 'Big Os', totalOCountsImage: null,
  oEvents: [0, 1, 2, 3].map((index) => ({ item: item(index) })), playEvents: [],
};
const html = context.__renderTopPerformers(stats);
assert(html.includes('<h3 class="section-title">Top Performers</h3>'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('Ranked by'));
assert(html.includes('unwind-top-media-grid unwind-top-performer-grid'));
assert.strictEqual((html.match(/unwind-top-performer-card/g) || []).length, 5);
assert(!html.includes('unwind-entity-card'));
assert(html.includes('>#1</span>'));
assert(html.includes('>#5</span>'));
assert(html.includes('Performer &lt;One&gt;'));
assert(html.includes('title="Performer &lt;One&gt;"'));
assert(html.includes("background-image:url('/performer-one.jpg')"));
assert(html.includes("background-image:url('/year-0.jpg')"));
assert(html.includes('<svg viewBox="0 0 38 38"'));
assert(html.includes('1 scene'));
assert(!html.includes('[Object object]'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .unwind-top-media-card:first-child {'));
console.log('Top Performers shared featured-card tests passed');
