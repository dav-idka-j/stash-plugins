const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderSleeperHits = renderSleeperHits;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const scenes = Array.from({ length: 5 }, (_, index) => ({
  __typename: 'Scene', id: String(index + 1), title: index === 0 ? 'Sleeper <One>' : `Sleeper ${index + 1}`,
  ageDays: 900 - index * 100, firstOAt: '2025-06-15T00:00:00.000Z',
  paths: { screenshot: `/sleeper-${index + 1}.jpg`, preview: `/sleeper-${index + 1}.mp4` },
}));
const html = context.__renderSleeperHits({ sleeperHits: scenes });
assert(html.includes('<h3 class="section-title">Sleeper Hits</h3>'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('Scenes that waited at least a year'));
assert(html.includes('unwind-top-media-grid unwind-sleeper-hits-grid'));
assert.strictEqual((html.match(/unwind-sleeper-hit-card/g) || []).length, 5);
assert(html.includes('>#1</span>'));
assert(html.includes('>#5</span>'));
assert(html.includes('Sleeper &lt;One&gt;'));
assert(html.includes('900 days waiting'));
assert(html.includes('<svg viewBox="0 0 38 38"'));
assert(html.includes('data-preview="/sleeper-1.mp4"'));
assert(html.includes("background-image:url('/sleeper-1.jpg')"));
assert(!html.includes('[Object object]'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .unwind-top-media-card:first-child {'));
assert(css.includes('grid-template-columns: repeat(4, minmax(0, 1fr));'));
console.log('Sleeper Hits shared featured-card tests passed');
