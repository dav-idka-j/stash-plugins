const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__test = { createStatsBuilder, renderSelectedSections };\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const buildFullStats = (data, year) => {
  const builder = context.__test.createStatsBuilder(data, year);
  builder.ensureAll();
  return builder.stats;
};
const scenes = Array.from({ length: 8 }, (_, index) => ({
  __typename: 'Scene', id: String(index + 1), title: `Scene ${index + 1}`,
  date: `2024-0${index % 9 + 1}-15`, created_at: `2024-01-${String(index + 1).padStart(2, '0')}`,
  rating100: 50 + index, o_history: [`2024-0${index % 9 + 1}-20`], play_history: [`2024-0${index % 9 + 1}-21`],
  files: [{ duration: 60 + index }],
  performers: [{ id: `p${index % 3}`, name: `Performer ${index % 3}`, image_path: `/performer-${index % 3}.jpg` }],
  tags: [{ id: `t${index % 4}`, name: `Tag ${index % 4}`, image_path: `/tag-${index % 4}.jpg` }],
  studio: { id: 'studio', name: 'Studio', image_path: '/studio.jpg' },
  paths: { screenshot: `/scene-${index}.jpg`, preview: `/preview-${index}.mp4` },
}));
const images = Array.from({ length: 2 }, (_, index) => ({
  __typename: 'Image', id: `image-${index}`, title: `Image ${index}`, date: '2024-02-01', created_at: '2024-02-01', rating100: 60,
  performers: [], tags: [], studio: null, paths: { thumbnail: `/image-${index}.jpg`, preview: `/image-preview-${index}.mp4` },
}));
const data = { findScenes: { scenes }, findImages: { images } };
const first = buildFullStats(data, 2024);
const second = buildFullStats(data, 2024);
assert.deepStrictEqual(first.yearImageOrder, second.yearImageOrder);
const firstHtml = context.__test.renderSelectedSections(first);
const secondHtml = context.__test.renderSelectedSections(second);
assert.strictEqual(firstHtml, secondHtml);
assert(firstHtml.includes('Annual Inventory'));
assert(firstHtml.includes('Annual Inventory'));
assert(firstHtml.includes('A Journey Through the Months'));
assert((firstHtml.match(/data-unwind-section=/g) || []).length <= 6);
console.log('Full recap image-order smoke test passed');
