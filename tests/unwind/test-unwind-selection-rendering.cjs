const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath } = require('./helpers.cjs');

const cards = [
  ['renderGeneralStats', 'research'], ['renderStashProfile', 'profile'],
  ['renderYearOverYear', 'comparison'], ['renderMonthlyMomentum', 'motion'],
  ['renderTagStats', 'tags'], ['renderTopMedia', 'media'], ['renderTopPerformers', 'performers'],
  ['renderStreaks', 'streaks'], ['renderLibraryAgeSplit', 'libraryAge'],
  ['renderReleaseEra', 'releaseEra'], ['renderSleeperHits', 'sleeperHits'],
  ['renderDeepCuts', 'deepCuts'], ['renderGuiltyPleasures', 'guiltyPleasures'],
  ['renderStudios', 'studios'], ['renderTimeline', 'timeline'],
];
let source = fs.readFileSync(pluginPath, 'utf8');
const stubs = cards.map(([fn, id]) => `${fn} = () => { globalThis.__calls.push('${id}'); return '<div data-card="${id}"></div>'; };`).join('\n') +
  '\nglobalThis.__renderSelectedSections = renderSelectedSections;';
source = source.replace(/\}\)\(\);\s*$/, `${stubs}\n})();`);

function load(debug, stats = {}) {
  const code = source.replace(/const DEBUG = (?:true|false);/, `const DEBUG = ${debug};`);
  const context = {
    window: { csLib: { PathElementListener() {} } }, document: {},
    console: { log() {}, warn() {}, error() {} }, __calls: [],
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  const html = context.__renderSelectedSections(stats);
  return { html, calls: [...context.__calls] };
}

const normal = load(false);
const ids = (html) => [...html.matchAll(/data-card="([^"]+)"/g)].map((match) => match[1]);
assert.strictEqual(normal.calls.length, 6, 'normal mode should render only six sections');
assert.deepStrictEqual(ids(normal.html), ['research', 'profile', 'comparison', 'motion', 'tags', 'timeline']);
assert(!normal.calls.includes('streaks'), 'hidden sections should not be rendered');
const debug = load(true);
assert.strictEqual(debug.calls.length, 15, 'debug mode should render every section');
assert.strictEqual(ids(debug.html)[0], 'research');
assert.strictEqual(ids(debug.html).at(-1), 'timeline');
const varied = load(false, { topStudios: [{}, {}, {}] });
assert(varied.calls.includes('studios'), 'high-interest sections should be rendered');
assert.strictEqual(varied.calls.length, 6);
console.log('Section selection rendering performance tests passed');
