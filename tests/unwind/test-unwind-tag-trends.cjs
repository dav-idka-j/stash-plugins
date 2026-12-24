const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderTagStats = renderTagStats;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const tag = (id, name, image) => ({
  id, name, image_path: image, rawOCount: 12, contributingItems: 4,
  weightedScore: 18.4, isNew: false,
});
const stats = {
  year: 2025,
  topTags: [tag('1', 'First <tag>', '/tag-one.jpg'), tag('2', 'Second', null), tag('3', 'Third', '/tag-three.jpg')],
  top3Tags: [tag('1', 'First <tag>', '/tag-one.jpg'), tag('2', 'Second', null), tag('3', 'Third', '/tag-three.jpg')],
  totalOCountsImage: null,
  oEvents: [{ item: { __typename: 'Scene', id: 'scene', title: 'Scene', paths: { screenshot: '/year-two.jpg' } } }],
  playEvents: [],
};
const html = context.__renderTagStats(stats);
assert(html.includes('<h3 class="section-title">Tag Trends</h3>'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('Distinctive tag'));
assert(!html.includes('Monthly distinctive tag trends'));
assert.strictEqual((html.match(/class="unwind-clickable unwind-tag-card/g) || []).length, 3);
assert.strictEqual((html.match(/unwind-hover-lift/g) || []).length, 3);
assert(html.includes('>#1</span>'));
assert(html.includes('>#2</span>'));
assert(html.includes('>#3</span>'));
assert(html.includes("background-image:url('/tag-one.jpg')"));
assert(html.includes("background-image:url('/year-two.jpg')"));
assert(html.includes("background-image:url('/tag-three.jpg')"));
assert(html.includes('First &lt;tag&gt;'));
assert(html.includes('title="First &lt;tag&gt;"'));
assert(!html.includes('[Object object]'));
assert(html.includes('<svg viewBox="0 0 38 38"'));
assert.strictEqual((html.match(/Weighted score: 18\.4/g) || []).length, 3);
assert(!html.includes('<table'));
assert(!html.includes('unwind-table-wrapper'));
assert(!html.includes('Outside prevalence</th>'));
assert(!html.includes('Association, not causation'));
assert(!html.includes('outside-library use'));
assert(!html.includes('unwind-footnote'));
assert(!html.includes('unwind-entity-card'));
const { yearImageOrder, usedYearImages, yearImageCursor, ...freshStats } = stats;
const noImages = context.__renderTagStats({
  ...freshStats,
  topTags: freshStats.topTags.map((item) => ({ ...item, image_path: null })),
  top3Tags: freshStats.top3Tags.map((item) => ({ ...item, image_path: null })),
  oEvents: [],
});
assert.strictEqual((noImages.match(/unwind-tag-card unwind-hover-lift no-image/g) || []).length, 3);
console.log('Tag Trends ranked background-image card tests passed');
