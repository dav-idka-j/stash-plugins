const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderDeepCuts = renderDeepCuts;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const item = (id, title) => ({ __typename: 'Scene', id, title, paths: { screenshot: `/${id}.jpg`, preview: `/${id}.mp4` } });
const stats = { deepCuts: [
  { id: 't1', kind: 'tag', name: 'Rare <Tag>', libraryCount: 2, bestItemCount: 4, bestItem: item('tag-scene', 'Best <Scene>') },
  { id: 'p1', kind: 'performer', name: 'Rare Performer', libraryCount: 3, bestItemCount: 2, bestItem: item('performer-scene', 'Performer Scene') },
] };
const html = context.__renderDeepCuts(stats);
assert(html.includes('Big Os'));
assert(html.includes('least-represented'));
assert(!html.includes('Highest-'));
assert(html.includes('unwind-media-grid unwind-deep-cut-grid'));
assert.strictEqual((html.match(/unwind-deep-cut-card/g) || []).length, 2);
assert.strictEqual((html.match(/unwind-featured-card/g) || []).length, 2);
assert(html.includes('>#1 · Tag</span>'));
assert(html.includes('>#2 · Performer</span>'));
assert(html.includes('Rare &lt;Tag&gt;'));
assert(html.includes('title="Rare &lt;Tag&gt;"'));
assert(html.includes('Best &lt;Scene&gt;'));
assert(html.includes('href="/tags/t1"'));
assert(html.includes('href="/performers/p1"'));
assert(html.includes('data-preview="/tag-scene.mp4"'));
assert(html.includes("background-image:url('/tag-scene.jpg')"));
assert(!html.includes('unwind-deep-cut-name'));
assert(!html.includes('[Object object]'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .unwind-deep-cut-grid'));
assert(!css.includes('unwind-deep-cut-name'));
console.log('Deep Cuts featured-card tests passed');
