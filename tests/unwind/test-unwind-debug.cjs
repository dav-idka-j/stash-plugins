const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
const original = fs.readFileSync(pluginPath, 'utf8');
const cards = [
  ['renderGeneralStats', 'research'],
  ['renderStashProfile', 'profile'],
  ['renderYearOverYear', 'comparison'],
  ['renderMonthlyMomentum', 'motion'],
  ['renderTagStats', 'tags'],
  ['renderTopMedia', 'media'],
  ['renderTopPerformers', 'performers'],
  ['renderStreaks', 'streaks'],
  ['renderLibraryAgeSplit', 'libraryAge'],
  ['renderReleaseEra', 'releaseEra'],
  ['renderSleeperHits', 'sleeperHits'],
  ['renderDeepCuts', 'deepCuts'],
  ['renderGuiltyPleasures', 'guiltyPleasures'],
  ['renderStudios', 'studios'],
  ['renderTimeline', 'timeline'],
];
const stubs = cards.map(([fn, id]) => `${fn} = () => '<div data-card="${id}"></div>';`).join('\n') +
  '\nglobalThis.__renderSelectedSections = renderSelectedSections;';
function load(debug, stats = {}) {
  let source = original.replace(/const DEBUG = (?:true|false);/, `const DEBUG = ${debug};`);
  source = source.replace(/\}\)\(\);\s*$/, `${stubs}\n})();`);
  const context = {
    window: { csLib: { PathElementListener() {} } },
    document: {},
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.__renderSelectedSections(stats);
}
const normal = load(false);
const debug = load(true);
const ids = html => [...html.matchAll(/data-card="([^"]+)"/g)].map(match => match[1]);
assert.strictEqual(ids(normal).length, 6, 'normal mode should limit sections to 6');
assert.strictEqual(ids(normal)[0], 'research', 'Annual Inventory should be first');
assert.strictEqual(ids(normal).at(-1), 'timeline', 'Monthly journey should be last');
assert.deepStrictEqual(ids(normal), ['research', 'profile', 'comparison', 'motion', 'tags', 'timeline']);
assert.strictEqual(ids(debug).length, 15, 'debug mode should show every registered card');
assert.deepStrictEqual(ids(debug), cards.map(([, id]) => id));
assert.strictEqual(ids(debug)[0], 'research');
assert.strictEqual(ids(debug).at(-1), 'timeline');
const varied = load(false, { topStudios: [{}, {}, {}] });
assert(ids(varied).includes('studios'), 'high-interest sections should be selectable');
assert.strictEqual(ids(varied).length, 6);
assert.strictEqual(ids(varied)[0], 'research');
assert.strictEqual(ids(varied).at(-1), 'timeline');
console.log('Debug mode tests passed: normal=6 cards, debug=15 cards');
