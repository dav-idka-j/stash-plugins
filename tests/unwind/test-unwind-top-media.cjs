const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderTopMedia = renderTopMedia;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const media = [
  { __typename: 'Scene', id: '1', title: 'First <scene>', count: 20, play_count: 2, paths: { screenshot: '/top-one.jpg' } },
  { __typename: 'Scene', id: '2', title: 'Second', count: 15, play_count: 1, paths: { screenshot: '/top-two.jpg' } },
  { __typename: 'Scene', id: '3', title: 'Third', count: 10, paths: { screenshot: '/top-three.jpg' } },
  { __typename: 'Scene', id: '4', title: 'Fourth', count: 8, paths: { screenshot: '/top-four.jpg' } },
  { __typename: 'Scene', id: '5', title: 'Fifth', count: 5, paths: { screenshot: '/top-five.jpg' } },
];
const html = context.__renderTopMedia({ topMedia: media, activityMetric: 'Big Os' });
assert(html.includes('<h3 class="section-title">Top Media</h3>'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('Your most replayed scenes'));
assert(html.includes('unwind-media-grid unwind-top-media-grid'));
assert.strictEqual((html.match(/unwind-top-media-card/g) || []).length, 5);
assert(html.includes('>#1</span>'));
assert(html.includes('>#2</span>'));
assert(html.includes('>#3</span>'));
assert(html.includes('>#4</span>'));
assert(html.includes('>#5</span>'));
assert(html.includes("background-image:url('/top-one.jpg')"));
assert(html.includes('First &lt;scene&gt;'));
assert(!html.includes('[Object object]'));
assert(html.includes('<svg viewBox="0 0 38 38"'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .unwind-featured-card .unwind-media-visual'));
assert(css.includes('position: absolute;\n  inset: 0;\n  aspect-ratio: auto;'));
assert(css.includes('grid-template-columns: repeat(4, minmax(0, 1fr));'));
assert(css.includes('gap: 1rem 1.5rem;'));
assert(css.includes('.unwind-plugin-container .unwind-top-media-card:first-child {\n  grid-column: 1 / -1;'));
assert(css.includes('max-width: 600px;\n  min-height: 360px;'));
assert(css.includes('.unwind-plugin-container .unwind-top-media-card:nth-child(2),\n.unwind-plugin-container .unwind-top-media-card:nth-child(5) { top: 0; }'));
assert(css.includes('.unwind-plugin-container .unwind-top-media-card:nth-child(3),\n.unwind-plugin-container .unwind-top-media-card:nth-child(4) { top: 1.5rem; }'));
assert(!css.includes('nth-child(5) { margin-top:'));
assert(!css.includes('unwind-top-media-card:nth-child(2) { rotate:'));
console.log('Top Media winner-and-arc card tests passed');
