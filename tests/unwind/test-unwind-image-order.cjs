const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__test = { nextYearImage, renderGeneralStats, renderStashProfile, renderYearOverYear, renderMonthlyMomentum };\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const { nextYearImage, renderGeneralStats, renderStashProfile, renderYearOverYear, renderMonthlyMomentum } = context.__test;
const pool = ['/fixed-scene.jpg', '/fixed-image.jpg', ...Array.from({ length: 20 }, (_, index) => `/year-${index}.jpg`)];
const stats = {
  year: 2024,
  yearImageOrder: pool,
  yearImageCursor: 0,
  usedYearImages: new Set(),
  newScenes: 1, newScenesImage: '/fixed-scene.jpg',
  totalOCounts: 10, newImages: 1, newImagesImage: '/fixed-image.jpg',
  stashProfile: {
    name: 'One', stats: ['1'], alternatives: [
      { name: 'Two', stats: ['2'] }, { name: 'Three', stats: ['3'] },
    ],
  },
  yearOverYear: {
    previousYear: 2023,
    oCounts: { current: 10, delta: 1, pct: 10 },
    plays: { current: 20, delta: 2, pct: 10 },
    averageRating: { current: 70, delta: 1, pct: 2 },
    risingPerformer: { name: 'P', image_path: '/performer.jpg', diff: 1, previous: 1, current: 2 },
    risingTag: { name: 'T', image_path: '/tag.jpg', diff: 1, previous: 1, current: 2 },
    fallingTag: { name: 'D', image_path: '/drop.jpg', diff: 1, previous: 2, current: 1 },
  },
  monthlyMomentum: {
    activeWeeks: 4, monthlyOCounts: [1], monthlyPlays: [1],
    busiestMonth: { name: 'June', oCounts: 1, plays: 1 },
    avgOsPerActiveWeek: 1, avgPlaysPerActiveWeek: 1,
  },
};
const html = renderGeneralStats(stats) + renderStashProfile(stats) + renderYearOverYear(stats) + renderMonthlyMomentum(stats);
const images = [...html.matchAll(/background-image:url\('([^']+)'\)/g)].map((match) => match[1]);
assert.strictEqual(images.length, 15);
assert.strictEqual(new Set(images).size, images.length, 'cards should not repeat until the yearly pool is exhausted');
const small = { yearImageOrder: ['/a.jpg', '/b.jpg'], yearImageCursor: 0, usedYearImages: new Set() };
assert.strictEqual(nextYearImage(small), '/a.jpg');
assert.strictEqual(nextYearImage(small), '/b.jpg');
assert.strictEqual(nextYearImage(small), '/a.jpg', 'the pool should cycle only after every image is used');
console.log('Shared yearly image ordering and exhaustion tests passed');
