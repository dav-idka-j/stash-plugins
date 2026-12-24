const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__test = { calculateStudios, renderStudios };\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console: { log() {}, warn() {}, error() {} } };
vm.createContext(context);
vm.runInContext(source, context);
const events = [];
for (let index = 0; index < 5; index++) {
  const studio = { id: `s${index + 1}`, name: index === 0 ? 'Studio <One>' : `Studio ${index + 1}`,
    image_path: index < 3 ? `/logo-${index + 1}.png` : index === 3 ? '/studio/4/image?default=true' : null };
  const scene = { __typename: 'Scene', id: `scene-${index + 1}`, title: `Scene ${index + 1}`, studio,
    paths: { screenshot: `/studio-scene-${index + 1}.jpg`, preview: `/studio-scene-${index + 1}.mp4` } };
  events.push({ item: scene });
  if (index === 0) events.push({ item: scene });
}
const stats = {};
context.__test.calculateStudios(stats, events);
assert.strictEqual(stats.topStudios.length, 5);
assert.strictEqual(stats.topStudios[0].count, 2);
assert.strictEqual(stats.topStudios[0].sceneCount, 1);
assert.strictEqual(stats.topStudios[0].media.paths.screenshot, '/studio-scene-1.jpg');
const html = context.__test.renderStudios(stats);
assert(html.includes('<h3 class="section-title">Favourite Studios</h3>'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('Studios ranked by'));
assert(html.includes('unwind-top-media-grid unwind-studios-grid'));
assert.strictEqual((html.match(/unwind-studio-card/g) || []).length, 5);
assert(!html.includes('unwind-entity-card'));
assert(html.includes('>#1</span>'));
assert(html.includes('>#5</span>'));
assert(html.includes('Studio &lt;One&gt;'));
assert(html.includes('title="Studio &lt;One&gt;"'));
assert.strictEqual((html.match(/class="unwind-studio-logo"/g) || []).length, 3);
assert(html.includes('src="/logo-1.png"'));
assert(!html.includes('src="/studio/4/image?default=true"'));
assert(html.includes("background-image:url('/studio-scene-1.jpg')"));
assert(html.includes('data-preview="/studio-scene-1.mp4"'));
assert(html.includes('1 scene'));
assert(!html.includes('[Object object]'));
const placeholderOnly = context.__test.renderStudios({ topStudios: [{
  id: 'empty', name: 'Empty Studio', image_path: '/studio/empty/image?default=true',
  media: null, count: 1, sceneCount: 1,
}] });
assert(!placeholderOnly.includes('unwind-studio-logo'));
assert(!placeholderOnly.includes('background-image:url'));
assert(placeholderOnly.includes('no-image'));
const css = fs.readFileSync(cssPath, 'utf8');
assert(css.includes('.unwind-plugin-container .unwind-studio-logo {'));
assert(css.includes('right: 1rem;'));
assert(css.includes('object-fit: contain;'));
const logoCss = css.match(/\.unwind-plugin-container \.unwind-studio-logo \{([^}]+)\}/)[1];
assert(logoCss.includes('padding: 0;'));
assert(logoCss.includes('background: transparent;'));
assert(logoCss.includes('border: 0;'));
assert(!logoCss.includes('rgba('));
console.log('Favourite Studios featured-card and logo tests passed');
