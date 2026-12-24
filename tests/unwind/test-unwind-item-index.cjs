const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath } = require('./helpers.cjs');

let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, `
  globalThis.__test = { getItemIndex, eventsForYear, calculateSleeperHits, createStatsBuilder };
})();`);
const context = {
  window: { csLib: { PathElementListener() {} } }, document: {},
  console: { log() {}, warn() {}, error() {} },
};
vm.createContext(context);
vm.runInContext(source, context);
const { getItemIndex, eventsForYear, calculateSleeperHits, createStatsBuilder } = context.__test;

const scene = {
  __typename: 'Scene', id: 'indexed', title: 'Indexed', created_at: '2020-01-01T00:00:00.000Z',
  date: '2024-01-01', rating100: 50, paths: {},
  o_history: ['2024-03-01T12:00:00.000Z', '2023-01-01T12:00:00.000Z', '2024-01-01T12:00:00.000Z'],
  play_history: ['2024-02-01T12:00:00.000Z'],
};
const index = getItemIndex(scene);
assert.strictEqual(getItemIndex(scene), index, 'item index should be cached by item identity');
assert(index.years.has(2023) && index.years.has(2024));
const first = eventsForYear([scene], 2024, 'o_history');
const second = eventsForYear([scene], 2024, 'o_history');
assert.strictEqual(first.length, 2);
assert(first[0].timestamp < first[1].timestamp, 'year events should remain chronological');
assert.strictEqual(first[0], second[0], 'year queries should reuse indexed event records');
assert(Number.isInteger(first[0].month) && Number.isInteger(first[0].week));

const makeScene = (id, created_at, o_history) => ({
  __typename: 'Scene', id, title: id, created_at, date: '2024-01-01', rating100: 50,
  o_history, play_history: [], paths: {},
});
const oldFirst = makeScene('old-first', '2020-01-01T00:00:00.000Z',
  ['2024-06-01T00:00:00.000Z', '2021-06-01T00:00:00.000Z']);
const hit = makeScene('hit', '2020-01-01T00:00:00.000Z', ['2024-01-01T00:00:00.000Z']);
const tooYoung = makeScene('too-young', '2024-01-01T00:00:00.000Z', ['2024-06-01T00:00:00.000Z']);
const sleeperStats = {};
calculateSleeperHits(sleeperStats, [oldFirst, hit, tooYoung], 2024);
assert.deepStrictEqual(sleeperStats.sleeperHits.map((entry) => entry.id), ['hit']);
assert.strictEqual(sleeperStats.sleeperHits[0].firstOAt, Date.parse('2024-01-01T00:00:00.000Z'));

const data = { findScenes: { scenes: [scene] }, findImages: { images: [] } };
const builder = createStatsBuilder(data, 2024);
const fullBuilder = createStatsBuilder(data, 2024);
fullBuilder.ensureAll();
const full = fullBuilder.stats;
assert.strictEqual(getItemIndex(scene), index, 'builders should share the item index');
assert.strictEqual(builder.stats.oEvents.length, 2);
assert.strictEqual(full.oEvents.length, 2);
console.log('Reusable per-item index and sleeper-hit tests passed');
