const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const code = fs.readFileSync(path.resolve(__dirname, '../../plugins/BooruNotes/BooruNotes.js'), 'utf8');

function makeElement(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    value: '',
    placeholder: '',
    disabled: false,
    rows: 0,
    tabIndex: 0,
    type: '',
    style: {},
    dataset: {},
    attributes: {},
    children: [],
    listeners: {},
    offsetWidth: 0,
    offsetHeight: 0,
    _rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    appendChild(child) { this.children.push(child); child.parentElement = this; return child; },
    replaceChildren(...nodes) { this.children = []; for (const n of nodes) this.appendChild(n); },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); },
    focus() {},
    closest() { return null; },
    getBoundingClientRect() { return this._rect; },
  };
  return el;
}

function findById(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  for (const child of node.children || []) { const found = findById(child, id); if (found) return found; }
  return null;
}

function findByText(node, text) {
  if (!node || typeof node !== 'object') return null;
  if (node.textContent === text) return node;
  for (const child of node.children || []) { const found = findByText(child, text); if (found) return found; }
  return null;
}

const container = makeElement('div');
container._rect = { left: 100, top: 40, width: 600, height: 400, right: 700, bottom: 440 };
const image = makeElement('img');
image._rect = { left: 120, top: 50, width: 500, height: 350, right: 620, bottom: 400 };
const body = makeElement('body');
const storage = new Map();
const windowListeners = {};

const document = {
  body,
  documentElement: { clientWidth: 1000, clientHeight: 800 },
  createElement: makeElement,
  createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
  getElementById: (id) => findById(container, id),
  querySelector: (selector) => {
    if (selector === '.image-container') return container;
    if (selector === '.image-container .image-image') return image;
    return null;
  },
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};

const context = {
  window: {
    location: { pathname: '/images/99' },
    innerWidth: 1000,
    innerHeight: 800,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    addEventListener: (t, fn) => (windowListeners[t] ||= []).push(fn),
    removeEventListener() {},
  },
  document,
  MutationObserver: class { observe() {} },
  ResizeObserver: class { observe() {} disconnect() {} },
  fetch: async () => ({
    ok: true,
    json: async () => ({ data: { findImage: { id: '99', custom_fields: {} } } }),
  }),
  setTimeout: (cb) => { cb(); return 1; },
  clearTimeout() {},
  console,
  Date,
  Math,
  JSON,
  Set,
  Map,
  Array,
  Object,
  String,
  Number,
  Boolean,
  Error,
  Promise,
  RegExp,
};

vm.createContext(context);
vm.runInContext(code, context);

(async () => {
  await new Promise((r) => setImmediate(r));
  const overlay = document.getElementById('booru-notes-overlay');
  assert.ok(overlay, 'overlay should exist');

  // 1. Hint shows on image with no notes and can be dismissed
  const hint = overlay.children.find((c) => findByText(c, 'Double-click image to add a note · Shift+C hides notes'));
  assert.ok(hint, 'hint should exist');
  windowListeners.pointermove[0]({ clientX: 200, clientY: 150 });
  assert.equal(hint.style.display, 'block');

  const closeBtn = findByText(hint, '×');
  assert.ok(closeBtn, 'hint close button should exist');
  closeBtn.listeners.click[0]({ stopPropagation() {} });
  assert.equal(hint.style.display, 'none');
  assert.equal(storage.get('booruNotes.hintDismissed'), '1');

  console.log('BooruNotes UX tests passed.');
})().catch((err) => { console.error(err); process.exit(1); });
