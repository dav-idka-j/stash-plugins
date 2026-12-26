const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.parent = null; this.style = {}; this.dataset = {}; this.listeners = {}; this._text = ''; this.value = ''; this.disabled = false; this.rect = null; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  prepend(c) { this.children.unshift(c); c.parent = this; }
  appendChild(c) { this.children.push(c); c.parent = this; return c; }
  replaceChildren(...cs) { this.children = []; cs.forEach((c) => this.appendChild(c)); }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
  addEventListener(e, cb) { (this.listeners[e] ??= []).push(cb); }
  removeEventListener(e, cb) { this.listeners[e] = (this.listeners[e] ?? []).filter((x) => x !== cb); }
  setAttribute() {}
  focus() {}
  getBoundingClientRect() { if (this.rect) return this.rect; if (this.id === 'booru-notes-overlay') return { left: 110, top: 50, width: parseFloat(this.style.width) || 400, height: parseFloat(this.style.height) || 300 }; return { left: 0, top: 0, width: 0, height: 0 }; }
}
const body = new Element('body');
const container = new Element('div'); container.rect = { left: 100, top: 40, width: 500, height: 400 }; body.appendChild(container);
const image = new Element('img'); image.rect = { left: 110, top: 50, width: 400, height: 300 }; container.appendChild(image);
const documentListeners = {};
const windowListeners = {};
const document = {
  body,
  createElement: (tag) => new Element(tag),
  querySelector(s) { return s === '.image-container' ? container : s === '.image-container .image-image' ? image : null; },
  getElementById(id) { function find(n) { if (n.id === id) return n; for (const c of n.children) { const r = find(c); if (r) return r; } return null; } return find(body); },
  addEventListener(e, cb) { (documentListeners[e] ??= []).push(cb); },
  removeEventListener(e, cb) { documentListeners[e] = (documentListeners[e] ?? []).filter((x) => x !== cb); },
};
let findResponse;
let nextNoteId = 1;
const requests = [];
let nextTimer = 1;
const timers = new Map();
const context = {
  document,
  window: { location: { pathname: '/images/123' }, crypto: { randomUUID: () => `new-note-${nextNoteId++}` }, getComputedStyle: () => ({ position: 'static' }), addEventListener(e, cb) { (windowListeners[e] ??= []).push(cb); }, removeEventListener(e, cb) { windowListeners[e] = (windowListeners[e] ?? []).filter((x) => x !== cb); } },
  fetch: async (url, options) => {
    const request = JSON.parse(options.body); requests.push(request);
    let payload;
    if (request.query.includes('findImage')) payload = { data: findResponse };
    else {
      const input = request.variables.input; const raw = input.custom_fields.partial.booruNotes;
      findResponse = { findImage: { id: input.id, custom_fields: { booruNotes: raw } } };
      payload = { data: { imageUpdate: findResponse.findImage } };
    }
    return { ok: true, status: 200, json: async () => payload };
  },
  console: { log() {}, error() {} },
  MutationObserver: class { constructor(cb) { this.cb = cb; } observe() {} },
  setTimeout: (cb, delay) => { const id = nextTimer++; timers.set(id, { cb, delay }); return id; },
  clearTimeout: (id) => timers.delete(id),
};
const raw = JSON.stringify({ version: 1, notes: [{ id: 'one', text: 'A long translated note that should only appear in the tooltip', x: 0.1, y: 0.2, width: 0.3, height: 0.2 }] });
findResponse = { findImage: { id: '123', custom_fields: { booruNotes: raw } } };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../../plugins/BooruNotes/BooruNotes.js'), 'utf8'), context);
const flush = () => new Promise((resolve) => setImmediate(resolve));
function boxes() { const overlay = document.getElementById('booru-notes-overlay'); const layer = overlay?.children.find((c) => c.style.inset === '0'); return layer?.children.filter((c) => c.className === 'booru-notes-floating-note') ?? []; }
function firstBox() { return boxes()[0]; }
function findTag(node, tag) { if (node.tagName === tag) return node; for (const c of node.children) { const r = findTag(c, tag); if (r) return r; } return null; }
function findByText(node, text) { if (node.textContent === text) return node; for (const c of node.children) { const r = findByText(c, text); if (r) return r; } return null; }
function tooltip(box) { return box.children.find((c) => c.style.top === '100%'); }
function click(node) { assert.ok(node?.listeners.click?.[0]); node.listeners.click[0]({ target: node }); }
function fireDocument(event, payload) { for (const cb of [...(documentListeners[event] ?? [])]) cb(payload); }
function pointer(type, x, y) { return { type, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} }; }
function runTimer(delay) { const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay); assert.ok(entry, `timer ${delay} should exist`); timers.delete(entry[0]); entry[1].cb(); }
(async () => {
  await flush();
  assert.equal(document.getElementById('booru-notes-root'), null);
  const overlay = document.getElementById('booru-notes-overlay'); assert.ok(overlay);
  const hint = overlay.children.find((c) => findByText(c, 'Double-click image to add a note · Shift+C hides notes'));
  assert.ok(hint); assert.equal(hint.style.display, 'none');
  windowListeners.pointermove[0]({ clientX: 150, clientY: 100 }); assert.equal(hint.style.display, 'none');
  windowListeners.pointermove[0]({ clientX: 105, clientY: 45 }); assert.equal(hint.style.display, 'none');
  let box = firstBox(); assert.ok(box); assert.equal(box.style.cursor, 'grab');
  let tip = tooltip(box); assert.ok(tip); assert.equal(tip.style.display, 'none'); assert.match(tip.textContent, /long translated note/);
  assert.equal(tip.style.pointerEvents, 'auto');
  assert.equal(box.title, undefined);
  box.listeners.mouseenter[0](); assert.equal(tip.style.display, 'block');
  assert.equal(findByText(box, 'Move'), null);
  assert.equal(findByText(box, '↘').style.display, 'block');
  box.listeners.mouseleave[0](); assert.equal(tip.style.display, 'none'); assert.equal(findByText(box, '↘').style.display, 'none');
  box.listeners.focus[0](); assert.equal(tip.style.display, 'block');
  box.listeners.blur[0](); assert.equal(tip.style.display, 'none');

  box.listeners.pointerdown[0](pointer('pointerdown', 110, 60));
  fireDocument('pointerup', pointer('pointerup', 110, 60));
  box.listeners.click[0]({ target: box, stopPropagation() {} });
  assert.ok(document.getElementById('booru-notes-editor'));
  click(findByText(document.getElementById('booru-notes-editor'), 'Cancel'));

  box.listeners.mouseenter[0]();
  tip.listeners.click[0]({ stopPropagation() {} });
  const editorPanel = document.getElementById('booru-notes-editor'); assert.ok(editorPanel);
  const editor = findTag(editorPanel, 'TEXTAREA'); assert.ok(editor);
  assert.equal(findTag(firstBox(), 'TEXTAREA'), null);
  assert.equal(firstBox().style.minWidth, undefined);
  editor.value = 'Edited subtly'; click(findByText(editorPanel, 'Save')); await flush();
  assert.equal(document.getElementById('booru-notes-editor'), null);
  let saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes[0].text, 'Edited subtly');

  image.listeners.dblclick[0]({ clientX: 210, clientY: 140, preventDefault() {} });
  const draft = boxes().at(-1); assert.equal(draft.style.width, '16%'); assert.equal(draft.style.height, '10%');
  const draftEditorPanel = document.getElementById('booru-notes-editor'); assert.ok(draftEditorPanel);
  const draftEditor = findTag(draftEditorPanel, 'TEXTAREA'); assert.ok(draftEditor); draftEditor.value = 'Small note';
  click(findByText(draftEditorPanel, 'Save')); await flush();
  assert.equal(document.getElementById('booru-notes-editor'), null);
  saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes[1].width, 0.16); assert.equal(saved.notes[1].height, 0.1);
  assert.equal(tooltip(boxes().at(-1)).style.display, 'none');

  box = firstBox();
  box.listeners.pointerdown[0](pointer('pointerdown', 110, 60));
  assert.equal(box.style.cursor, 'grabbing');
  fireDocument('pointermove', pointer('pointermove', 160, 90));
  fireDocument('pointerup', pointer('pointerup', 160, 90));
  assert.equal(box.style.cursor, 'grab'); await flush();
  saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes[0].x, 0.225); assert.equal(saved.notes[0].y, 0.3);
  const clickedBox = firstBox();
  clickedBox.listeners.click[0]({ target: clickedBox, stopPropagation() {} });
  assert.equal(document.getElementById('booru-notes-editor'), null);
  await new Promise((resolve) => setTimeout(resolve, 350));
  firstBox().listeners.click[0]({ target: firstBox(), stopPropagation() {} });
  assert.ok(document.getElementById('booru-notes-editor'));
  click(findByText(document.getElementById('booru-notes-editor'), 'Cancel'));

  box = firstBox(); const resize = findByText(box, '↘'); assert.ok(resize);
  resize.listeners.pointerdown[0](pointer('pointerdown', 160, 90));
  fireDocument('pointermove', pointer('pointermove', -1000, -1000));
  assert.equal(box.style.width, '2%'); assert.equal(box.style.height, '3%');
  fireDocument('pointerup', pointer('pointerup', -1000, -1000)); await flush();
  saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes[0].width, 0.02); assert.equal(saved.notes[0].height, 0.03);

  const status = document.getElementById('booru-notes-status');
  assert.equal(status.style.opacity, '1');
  runTimer(2000); assert.equal(status.style.opacity, '0');
  runTimer(300); assert.equal(status.style.display, 'none');

  const keydown = documentListeners.keydown[0];
  windowListeners.pointermove[0]({ clientX: 150, clientY: 100 });
  keydown({ shiftKey: true, key: 'c', target: body, preventDefault() {} }); assert.equal(overlay.style.display, 'none'); assert.equal(hint.style.display, 'none');
  keydown({ shiftKey: true, key: 'c', target: body, preventDefault() {} }); assert.equal(overlay.style.display, 'block'); assert.equal(hint.style.display, 'none');
  windowListeners.pointermove[0]({ clientX: 105, clientY: 45 }); assert.equal(hint.style.display, 'none');

  assert.equal(firstBox().children[0].textContent, '');
  box = firstBox();
  box.listeners.keydown[0]({ key: 'Enter', preventDefault() {} });
  const combinedPanel = document.getElementById('booru-notes-editor');
  const combinedEditor = findTag(combinedPanel, 'TEXTAREA');
  let stashNavigationCount = 0;
  const stashKeydown = () => { stashNavigationCount += 1; };
  documentListeners.keydown.push(stashKeydown);
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    let propagationStopped = false;
    let defaultPrevented = false;
    const event = {
      key,
      target: combinedEditor,
      preventDefault() { defaultPrevented = true; },
      stopPropagation() { propagationStopped = true; },
    };
    for (const listener of combinedEditor.listeners.keydown) listener(event);
    if (!propagationStopped) fireDocument('keydown', event);
    assert.equal(propagationStopped, true, `${key} should not propagate to Stash`);
    assert.equal(defaultPrevented, false, `${key} should retain textarea caret behavior`);
  }
  assert.equal(stashNavigationCount, 0, 'Stash should not receive editor arrow keys');
  documentListeners.keydown = documentListeners.keydown.filter((listener) => listener !== stashKeydown);
  combinedEditor.value = 'Combined text and geometry';
  combinedEditor.listeners.input[0]();
  const requestCount = requests.length;
  box = firstBox();
  box.listeners.pointerdown[0](pointer('pointerdown', 110, 60));
  fireDocument('pointermove', pointer('pointermove', 160, 90));
  fireDocument('pointerup', pointer('pointerup', 160, 90));
  assert.equal(requests.length, requestCount);
  assert.equal(document.getElementById('booru-notes-editor'), combinedPanel);
  assert.equal(box.style.left, '35%');
  assert.equal(box.style.top, '40%');
  box.listeners.mouseenter[0]();
  const combinedResize = findByText(box, '↘');
  combinedResize.listeners.pointerdown[0](pointer('pointerdown', 160, 90));
  fireDocument('pointermove', pointer('pointermove', 210, 120));
  fireDocument('pointerup', pointer('pointerup', 210, 120));
  assert.equal(box.style.width, '14.5%');
  assert.equal(box.style.height, '13%');
  assert.equal(requests.length, requestCount);
  click(findByText(combinedPanel, 'Save'));
  await flush();
  saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes[0].text, 'Combined text and geometry');
  assert.equal(saved.notes[0].x, 0.35);
  assert.equal(saved.notes[0].y, 0.4);
  assert.equal(saved.notes[0].width, 0.145);
  assert.equal(saved.notes[0].height, 0.13);

  box = firstBox();
  const savedLeft = box.style.left;
  box.listeners.keydown[0]({ key: 'Enter', preventDefault() {} });
  const cancelPanel = document.getElementById('booru-notes-editor');
  const cancelEditor = findTag(cancelPanel, 'TEXTAREA');
  cancelEditor.value = 'Discard this edit';
  cancelEditor.listeners.input[0]();
  box = firstBox();
  box.listeners.pointerdown[0](pointer('pointerdown', 110, 60));
  fireDocument('pointermove', pointer('pointermove', 260, 160));
  fireDocument('pointerup', pointer('pointerup', 260, 160));
  click(findByText(cancelPanel, 'Cancel'));
  assert.equal(firstBox().style.left, savedLeft);
  assert.equal(document.getElementById('booru-notes-editor'), null);
  assert.equal(requests.length, requestCount + 2);

  image.listeners.dblclick[0]({ clientX: 210, clientY: 140, preventDefault() {} });
  const combinedDraftPanel = document.getElementById('booru-notes-editor');
  const combinedDraftEditor = findTag(combinedDraftPanel, 'TEXTAREA');
  combinedDraftEditor.value = 'Draft combined edit';
  combinedDraftEditor.listeners.input[0]();
  const draftRequestCount = requests.length;
  box = boxes().at(-1);
  box.listeners.pointerdown[0](pointer('pointerdown', 160, 90));
  fireDocument('pointermove', pointer('pointermove', 200, 120));
  fireDocument('pointerup', pointer('pointerup', 200, 120));
  assert.equal(requests.length, draftRequestCount);
  box.listeners.mouseenter[0]();
  const draftResize = box.children.find((item) => item.style.cursor === 'nwse-resize');
  assert.ok(draftResize);
  draftResize.listeners.pointerdown[0](pointer('pointerdown', 200, 120));
  fireDocument('pointermove', pointer('pointermove', 240, 150));
  fireDocument('pointerup', pointer('pointerup', 240, 150));
  assert.equal(box.style.left, '35%');
  assert.equal(box.style.top, '40%');
  assert.equal(box.style.width, '26%');
  assert.equal(box.style.height, '20%');
  assert.equal(requests.length, draftRequestCount);
  click(findByText(combinedDraftPanel, 'Save'));
  await flush();
  saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes.at(-1).text, 'Draft combined edit');
  assert.equal(saved.notes.at(-1).x, 0.35);
  assert.equal(saved.notes.at(-1).y, 0.4);
  assert.equal(saved.notes.at(-1).width, 0.26);
  assert.equal(saved.notes.at(-1).height, 0.2);
  console.log('BooruNotes combined-edit smoke test passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
