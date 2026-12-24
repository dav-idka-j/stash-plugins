const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderGeneralStats = renderGeneralStats;\n})();');
const context = {
  window: { csLib: { PathElementListener() {} } },
  document: {},
  console: { log() {}, warn() {}, error() {} },
};
vm.createContext(context);
vm.runInContext(source, context);
const html = context.__renderGeneralStats({
  newScenes: 3,
  newScenesImage: null,
  totalOCounts: 7,
  totalOCountsImage: null,
  newImages: 2,
  newImagesImage: null,
});
assert(html.includes('Annual Inventory'));
assert(!html.includes('Research Material'));
assert(!html.includes('The year in three numbers'));
assert(!html.includes('class="section-subtitle"'));
console.log('Annual Inventory rendering test passed');
