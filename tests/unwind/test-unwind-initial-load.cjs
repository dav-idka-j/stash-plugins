const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath } = require('./helpers.cjs');

const original = fs.readFileSync(pluginPath, 'utf8');
let source = original.replace(/\}\)\(\);\s*$/, `
  globalThis.__test = { generateStatsForYear, renderUnwindStatsSection, loadLibrarySummary, loadLibrary, statsCache };
})();`);

const summary = {
  findScenes: { scenes: [{
    __typename: 'Scene', id: 'scene-1', title: 'Scene <One>', date: '2024-02-03',
    created_at: '2024-01-01', rating100: 50,
    o_history: ['2024-02-03T12:00:00Z'], play_history: ['2024-02-03T13:00:00Z'],
    files: [{ duration: 60 }], paths: { screenshot: '/scene.jpg', preview: '/scene.mp4' },
  }] },
  findImages: { images: [{
    __typename: 'Image', id: 'image-1', title: 'Image One', date: '2024-01-02',
    created_at: '2024-01-02', rating100: 50, paths: { thumbnail: '/image.jpg' },
  }] },
};
const details = {
  findScenes: { scenes: [{
    __typename: 'Scene', id: 'scene-1', performers: [{ id: 'performer-1', name: 'Performer' }],
    tags: [{ id: 'tag-1', name: 'Tag' }], studio: { id: 'studio-1', name: 'Studio' },
  }] },
  findImages: { images: [{
    __typename: 'Image', id: 'image-1', performers: [], tags: [], studio: null,
  }] },
};

let resolveDetails;
const queryCalls = [];
const yearSelector = { value: '', addEventListener() {}, appendChild() {} };
const context = {
  window: {
    csLib: {
      PathElementListener() {},
      callGQL({ query }) {
        queryCalls.push(query);
        if (query.includes('query UnwindSummary')) return Promise.resolve(summary);
        if (query.includes('query UnwindDetails')) {
          return new Promise((resolve) => { resolveDetails = resolve; });
        }
        throw new Error('Unexpected query');
      },
    },
    requestAnimationFrame(callback) { callback(); },
  },
  document: {
    getElementById(id) {
      if (id === 'unwind-stats-content') return content;
      if (id === 'unwind-year-selector') return yearSelector;
      return null;
    },
    createElement(tag) {
      if (tag === 'div') return {
        innerHTML: '',
        querySelector(selector) {
          if (selector === '#unwind-year-selector') return yearSelector;
          if (selector === '#unwind-stats-content') return content;
          return null;
        },
      };
      return { textContent: '' };
    },
  },
  console: { log() {}, warn() {}, error: console.error },
  setTimeout,
};
const content = {
  innerHTML: '',
  replaceChildren() { this.innerHTML = ''; this.children = []; },
  appendChild(child) { (this.children ||= []).push(child); },
  querySelectorAll() { return []; },
};
function makeStatsPageTarget() {
  return {
    appended: null,
    querySelector(selector) {
      if (selector === '#unwind-stats-section') return this.appended ? {} : null;
      return null;
    },
    appendChild(child) { this.appended = child; },
  };
}
vm.createContext(context);
vm.runInContext(source, context);

module.exports = (async () => {
  const generating = context.__test.generateStatsForYear(2024);
  await new Promise((resolve) => setImmediate(resolve));
  assert(content.innerHTML.includes('unwind-loading-spinner'), 'spinner should show while details are pending');
  assert(!content.innerHTML.includes('data-unwind-section='), 'only the spinner should be visible while details are pending');
  assert(!content.innerHTML.includes('Annual Inventory'), 'Annual Inventory should wait for the full recap');
  assert(!content.innerHTML.includes('A Journey Through the Months'), 'timeline should wait for the full recap');
  assert(!content.innerHTML.includes('Stash Profile'), 'detailed sections should wait for details');
  assert.strictEqual(queryCalls.length, 2, 'summary and details should be separate requests');
  assert(queryCalls[0].includes('query UnwindSummary'));
  assert(queryCalls[1].includes('query UnwindDetails'));

  resolveDetails(details);
  await generating;
  assert(content.innerHTML.includes('Stash Profile'), 'detailed sections should render after details resolve');
  assert(content.innerHTML.includes('Performer'), 'details should be merged into library items');
  assert(!content.innerHTML.includes('unwind-loading-spinner'), 'spinner should disappear after the full recap renders');
  assert.strictEqual(context.__test.statsCache.get(2024).year, 2024);

  const htmlAfterDetails = content.innerHTML;
  await context.__test.generateStatsForYear(2024);
  assert.strictEqual(content.innerHTML, htmlAfterDetails, 'cached year should render without another query');
  assert.strictEqual(queryCalls.length, 2, 'cached year should not refetch the library');

  // A new Stats page represents a fresh visit, even within the same SPA session.
  const revisitingPage = context.__test.renderUnwindStatsSection(makeStatsPageTarget());
  assert.strictEqual(context.__test.statsCache.size, 0, 'a fresh Stats page should clear old year statistics');
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(queryCalls.length, 4, 'a fresh Stats page should fetch fresh summary and details');
  resolveDetails(details);
  await revisitingPage;
  assert.strictEqual(context.__test.statsCache.get(2024).year, 2024);
  console.log('Spinner-only loading, cache, and fresh-page invalidation tests passed');
})();
