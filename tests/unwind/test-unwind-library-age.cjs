const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderLibraryAgeSplit = renderLibraryAgeSplit;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const item = (id, title) => ({ __typename: 'Scene', id, title, count: 4, paths: { screenshot: `/${id}.jpg`, preview: `/${id}.mp4` } });
const stats = { libraryAgeSplit: {
  metricLabel: 'Big Os', newCount: 12, backCount: 8, newPct: 60, backPct: 40,
  newItems: [item('new-1', 'New <One>'), item('new-2', 'New Two'), item('new-3', 'New Three')],
  oldItems: [item('old-1', 'Old One'), item('old-2', 'Old Two'), item('old-3', 'Old Three')],
} };
const html = context.__renderLibraryAgeSplit(stats);
assert(html.includes('<h3 class="section-title">Old Favourites vs. New Additions</h3>'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('split by when scenes'));
assert.strictEqual((html.match(/unwind-library-age-grid/g) || []).length, 2);
assert.strictEqual((html.match(/unwind-library-age-card/g) || []).length, 6);
assert.strictEqual((html.match(/unwind-featured-card/g) || []).length, 6);
assert(!html.includes('unwind-top-media-card'));
assert(html.includes('>New</span>'));
assert(html.includes('>Back catalog</span>'));
assert(html.includes('New &lt;One&gt;'));
assert(html.includes("background-image:url('/new-1.jpg')"));
assert(html.includes('data-preview="/new-1.mp4"'));
assert(html.includes('<svg viewBox="0 0 38 38"'));
assert(!html.includes('[Object object]'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .unwind-featured-card {'));
assert(css.includes('.unwind-plugin-container .unwind-spotlight-grid .unwind-library-age-grid'));
console.log('Old Favourites vs. New Additions card tests passed');
