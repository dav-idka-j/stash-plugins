const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderYearOverYear = renderYearOverYear;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const item = (id, image) => ({ __typename: 'Scene', id, title: id, paths: { screenshot: image } });
const data = {
  previousYear: 2023,
  oCounts: { current: 10, delta: 2, pct: 25 },
  plays: { current: 20, delta: -1, pct: -5 },
  averageRating: { current: 70, delta: -0.8, pct: null },
  risingPerformer: { name: 'Performer', image_path: null, diff: 2, previous: 1, current: 3 },
  risingTag: { name: 'Tag', image_path: '/tag.jpg', diff: 3, previous: 1, current: 4 },
  fallingTag: { name: 'Drop', image_path: null, diff: 2, previous: 4, current: 2 },
};
const stats = {
  yearOverYear: data,
  totalOCountsImage: '/o.jpg',
  oEvents: [{ item: item('one', '/one.jpg') }, { item: item('two', '/two.jpg') }],
  playEvents: [{ item: item('three', '/three.jpg') }],
};
const html = context.__renderYearOverYear(stats);
assert(html.includes('Then &amp; Now'));
assert(html.includes('unwind-then-now-grid'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('Compared with'));
assert.strictEqual((html.match(/unwind-kpi-tile-with-image/g) || []).length, 6);
assert(html.includes('/o.jpg'));
assert(html.includes('/tag.jpg'));
assert(html.includes('background-image:url'));
assert.strictEqual((html.match(/unwind-hover-lift/g) || []).length, 6);
const noImagesData = { ...data, risingTag: { ...data.risingTag, image_path: null } };
const noImages = context.__renderYearOverYear({ yearOverYear: noImagesData, oEvents: [], playEvents: [] });
assert(!noImages.includes('unwind-kpi-tile-with-image'));
assert.strictEqual((noImages.match(/unwind-hover-lift/g) || []).length, 6);
console.log('Then & Now subtitle and background thumbnail tests passed');
