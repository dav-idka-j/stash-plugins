const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath } = require('./helpers.cjs');

const calculators = [
  'calculateTopEntities', 'calculateYearOverYear', 'calculateMonthlyMomentum',
  'calculateLibraryAgeSplit', 'calculateReleaseEra', 'calculateStreaks', 'calculateTagStats',
  'calculateSessions', 'calculateSleeperHits', 'calculateDeepCuts', 'calculateGuiltyPleasures',
  'calculateStudios', 'calculateStashProfile',
];
let source = fs.readFileSync(pluginPath, 'utf8');
const stubs = calculators.map((name) =>
  `${name} = () => { globalThis.__calls.push('${name}'); };`).join('\n') +
  '\nglobalThis.__test = { createStatsBuilder, sectionInterest };';
source = source.replace(/\}\)\(\);\s*$/, `${stubs}\n})();`);
const context = {
  window: { csLib: { PathElementListener() {} } }, document: {},
  console: { log() {}, warn() {}, error() {} }, __calls: [],
};
vm.createContext(context);
vm.runInContext(source, context);

const scene = {
  __typename: 'Scene', id: 'lazy', title: 'Lazy', created_at: '2020-01-01T00:00:00.000Z',
  date: '2024-01-01', rating100: 50, paths: {},
  o_history: ['2023-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z'],
  play_history: ['2024-01-02T00:00:00.000Z'],
  performers: [{ id: 'p', name: 'Performer' }],
  tags: [{ id: 't', name: 'Tag' }], studio: { id: 's', name: 'Studio' },
};
const data = { findScenes: { scenes: [scene] }, findImages: { images: [] } };
const builder = context.__test.createStatsBuilder(data, 2024, true);
assert.deepStrictEqual(context.__calls, [], 'building shared stats should not calculate every card');
assert(builder.stats.lightweightInterests, 'lightweight interest scores should be available');
assert.strictEqual(context.__test.sectionInterest('motion', builder.stats), builder.stats.lightweightInterests.motion);

builder.ensureSection('media');
assert.deepStrictEqual(context.__calls, ['calculateTopEntities']);
builder.ensureSection('media');
assert.strictEqual(context.__calls.filter((name) => name === 'calculateTopEntities').length, 1,
  'shared calculators should only run once');
builder.ensureSection('profile');
assert(context.__calls.includes('calculateSessions'));
assert(context.__calls.includes('calculateStashProfile'));
builder.ensureSection('comparison');
assert(context.__calls.includes('calculateYearOverYear'));

builder.ensureAll();
for (const name of calculators) {
  assert.strictEqual(context.__calls.filter((call) => call === name).length, 1,
    `${name} should run exactly once when ensureAll is used`);
}
console.log('Lightweight interests and lazy section calculation tests passed');
