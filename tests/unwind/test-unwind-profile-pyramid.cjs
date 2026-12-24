const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderStashProfile = renderStashProfile;\n})();');
const context = {
  window: { csLib: { PathElementListener() {} } },
  document: {},
  console: { log() {}, warn() {}, error() {} },
};
vm.createContext(context);
vm.runInContext(source, context);
const item = (id, image) => ({ __typename: 'Scene', id, title: id, created_at: '2023-01-01', paths: { screenshot: image } });
const stats = {
  year: 2024,
  oEvents: [
    { item: item('one', '/one.jpg'), event: '2024-01-01' },
    { item: item('two', '/two.jpg'), event: '2024-02-01' },
    { item: item('three', '/three.jpg'), event: '2024-03-01' },
  ],
  playEvents: [], scenes: [], images: [],
  stashProfile: {
    name: 'The Winner', reason: 'Winning reason', stats: ['10 Os'],
    alternatives: [
      { name: 'Second', reason: 'Second reason', stats: ['8 Os'] },
      { name: 'Third', reason: 'Third reason', stats: ['6 Os'] },
    ],
  },
};
const html = context.__renderStashProfile(stats);
assert(html.includes('Stash Profile'));
assert(!html.includes('Best fit'));
assert(!html.includes('<p>'));
assert(!html.includes('Winning reason'));
assert(!html.includes('Your strongest pattern'));
assert(!html.includes('class="section-subtitle"'));
assert.strictEqual((html.match(/unwind-profile-candidate unwind-hover-lift/g) || []).length, 3);
assert(html.includes('is-winner'));
assert(html.includes('#1'));
assert(!html.includes('Best fit'));
assert(!html.includes('Runner-up'));
assert(html.includes('#2') && html.includes('#3'));
assert(html.includes('unwind-profile-candidate-overlay'));
assert(html.includes('<h4 title="The Winner">The Winner</h4>'));
assert((html.match(/background-image:url/g) || []).length === 3);
const backgrounds = [...html.matchAll(/background-image:url\('([^']+)'\)/g)].map((match) => match[1]);
assert.strictEqual(backgrounds.length, 3);
backgrounds.forEach((image) => assert(['/one.jpg', '/two.jpg', '/three.jpg'].includes(image)));
assert(!html.includes('/old.jpg'));
console.log('Stash Profile pyramid rendering test passed');
