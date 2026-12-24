const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const { pluginPath, cssPath } = require('./helpers.cjs');
let source = fs.readFileSync(pluginPath, 'utf8');
source = source.replace(/\}\)\(\);\s*$/, 'globalThis.__renderTimeline = renderTimeline;\n})();');
const context = { window: { csLib: { PathElementListener() {} } }, document: {}, console };
vm.createContext(context);
vm.runInContext(source, context);
const html = context.__renderTimeline({ totalOCounts: 1, timeline: Array(12).fill(0).map(() => []) });
assert(html.includes('A Journey Through the Months'));
assert(!html.includes('section-subtitle'));
assert(!html.includes('All Big O moments'));
const scene = (id) => ({ __typename: 'Scene', id, title: `Scene ${id}`, paths: { screenshot: `/${id}.jpg`, preview: `/${id}.mp4` } });
const timeline = Array(12).fill(0).map(() => []);
timeline[0] = [
  { event: '2024-01-01', key: '2024-01-01', item: scene('one') },
  { event: '2024-01-01', key: '2024-01-01', item: scene('two') },
];
const eventsHtml = context.__renderTimeline({ totalOCounts: 2, timeline });
assert.strictEqual((eventsHtml.match(/class="timeline-screenshot-image"/g) || []).length, 2);
assert.strictEqual((eventsHtml.match(/loading="lazy"/g) || []).length, 2);
assert(eventsHtml.includes('href="/scenes/one"'));
assert(eventsHtml.includes('href="/scenes/two"'));
assert(!eventsHtml.includes('background-image:url'));
console.log('Timeline subtitle and lazy image tests passed');
