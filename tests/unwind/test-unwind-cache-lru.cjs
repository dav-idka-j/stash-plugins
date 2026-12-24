const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath } = require('./helpers.cjs');

let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, `
  globalThis.__test = { cacheStats, getCachedStats, statsCache, MAX_CACHED_YEARS };
})();`);
const context = {
  window: { csLib: { PathElementListener() {} } }, document: {},
  console: { log() {}, warn() {}, error() {} },
};
vm.createContext(context);
vm.runInContext(source, context);
const { cacheStats, getCachedStats, statsCache, MAX_CACHED_YEARS } = context.__test;

for (let year = 2020; year <= 2024; year++) cacheStats(year, { year });
assert.strictEqual(MAX_CACHED_YEARS, 4);
assert.strictEqual(statsCache.size, MAX_CACHED_YEARS);
assert.strictEqual(getCachedStats(2020), null, 'oldest year should be evicted');
assert.deepStrictEqual(Array.from(statsCache.keys()), [2021, 2022, 2023, 2024]);

assert.strictEqual(getCachedStats(2022).year, 2022);
cacheStats(2025, { year: 2025 });
assert.strictEqual(getCachedStats(2021), null, 'LRU access should protect recently used years');
assert.strictEqual(getCachedStats(2022).year, 2022);
assert.strictEqual(statsCache.size, MAX_CACHED_YEARS);

cacheStats(2022, { year: 2022, refreshed: true });
assert.strictEqual(statsCache.size, MAX_CACHED_YEARS, 'updating a year should not grow the cache');
assert.strictEqual(getCachedStats(2022).refreshed, true);
console.log('Per-year LRU cache tests passed');
