const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderMonthlyMomentum = renderMonthlyMomentum;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const item = (id, image) => ({ __typename: 'Scene', id, title: id, paths: { screenshot: image } });
const stats = {
  monthlyMomentum: {
    activeWeeks: 20,
    monthlyOCounts: Array(12).fill(1),
    monthlyPlays: Array(12).fill(2),
    busiestMonth: { name: 'June', oCounts: 8, plays: 4 },
    avgOsPerActiveWeek: 1.25,
    avgPlaysPerActiveWeek: 2.5,
  },
  totalOCountsImage: '/motion-o.jpg',
  oEvents: [{ item: item('one', '/motion-one.jpg') }, { item: item('two', '/motion-two.jpg') }],
  playEvents: [{ item: item('three', '/motion-three.jpg') }],
};
const html = context.__renderMonthlyMomentum(stats);
assert(html.includes('A Year in Motion'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('active days intentionally omitted'));
assert(!html.includes('Weeks with any activity'));
assert(!html.includes('class="unwind-kpi-meta"'));
assert.strictEqual((html.match(/unwind-kpi-tile-with-image/g) || []).length, 3);
assert.strictEqual((html.match(/unwind-hover-lift/g) || []).length, 3);
assert(html.includes('/motion-o.jpg'));
assert(html.includes('background-image:url'));
const { yearImageOrder, usedYearImages, yearImageCursor, ...freshStats } = stats;
const noImages = context.__renderMonthlyMomentum({ ...freshStats, totalOCountsImage: null, oEvents: [], playEvents: [] });
assert.strictEqual((noImages.match(/unwind-hover-lift/g) || []).length, 3);
assert(!noImages.includes('unwind-kpi-tile-with-image'));
console.log('A Year in Motion card tests passed');
