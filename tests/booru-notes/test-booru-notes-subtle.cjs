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
const requests = [];
let nextTimer = 1;
const timers = new Map();
const context = {
  document,
  window: { location: { pathname: '/images/123' }, crypto: { randomUUID: () => 'new-note-id' }, getComputedStyle: () => ({ position: 'static' }), addEventListener(e, cb) { (windowListeners[e] ??= []).push(cb); }, removeEventListener(e, cb) { windowListeners[e] = (windowListeners[e] ?? []).filter((x) => x !== cb); } },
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
function findAllByTag(node, tag, result = []) { for (const child of node.children ?? []) { if (child.tagName === tag) result.push(child); findAllByTag(child, tag, result); } return result; }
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
  assert.equal(tip.style.width, 'max-content');
  assert.equal(tip.style.maxWidth, 'min(280px, 80vw)');
  assert.equal(tip.style.boxSizing, 'border-box');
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
  const firstEditorPanel = document.getElementById('booru-notes-editor');
  assert.ok(firstEditorPanel);
  const editorLayer = overlay.children.find((item) => item.style.inset === '0' && item.style.zIndex === '40');
  editorLayer.rect = { left: 110, top: 50, width: 400, height: 300 };
  firstEditorPanel.rect = { left: 150, top: 100, width: 320, height: 200 };
  const editorHeading = findByText(firstEditorPanel, 'Edit note');
  assert.ok(editorHeading);
  assert.equal(editorHeading.style.cursor, 'grab');
  const editorRequestCount = requests.length;
  const noteLeft = firstBox().style.left;
  editorHeading.listeners.pointerdown[0](pointer('pointerdown', 160, 110));
  assert.equal(editorHeading.style.cursor, 'grabbing');
  fireDocument('pointermove', pointer('pointermove', 180, 130));
  assert.equal(firstEditorPanel.style.left, '60px');
  assert.equal(firstEditorPanel.style.top, '70px');
  assert.equal(firstEditorPanel.style.transform, 'none');
  fireDocument('pointermove', pointer('pointermove', 360, 310));
  assert.equal(firstEditorPanel.style.left, '80px');
  assert.equal(firstEditorPanel.style.top, '100px');
  fireDocument('pointerup', pointer('pointerup', 360, 310));
  assert.equal(editorHeading.style.cursor, 'grab');
  assert.equal(requests.length, editorRequestCount);
  assert.equal(firstBox().style.left, noteLeft);
  click(findByText(firstEditorPanel, 'Cancel'));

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

  const formatMarkup = '<div style="color: #fff; background-color: #111; font-size: 14px; font-family: sans-serif; position: fixed; background-image: url(https://evil.example)">Hello <strong>world</strong><br><span style="color: red; font-size: 999px">styled</span><script>alert(1)</script><img src=x onerror=alert(1)><b onclick="alert(1)">unsafe</b><a href="javascript:alert(1)">link</a><svg><script>alert(2)</script></svg><font color="#843C3D">nfufu❤︎</font><font color="red" onclick="alert(1)">unsafe font</font></div>';
  image.listeners.dblclick[0]({ clientX: 210, clientY: 140, preventDefault() {} });
  const formatPanel = document.getElementById('booru-notes-editor');
  const formatEditor = findTag(formatPanel, 'TEXTAREA');
  assert.ok(formatEditor);
  formatEditor.value = formatMarkup;
  formatEditor.listeners.input[0]();
  assert.equal(formatEditor.value, formatMarkup);
  click(findByText(formatPanel, 'Save'));
  await flush();
  saved = JSON.parse(requests.at(-1).variables.input.custom_fields.partial.booruNotes);
  assert.equal(saved.notes.at(-1).text, formatMarkup);
  const formattedTooltip = tooltip(boxes().at(-1));
  const styledDiv = findAllByTag(formattedTooltip, 'DIV').find((item) => item.style.color === '#fff');
  assert.ok(styledDiv);
  assert.equal(styledDiv.style.backgroundColor, '#111');
  assert.equal(styledDiv.style.fontSize, '14px');
  assert.equal(styledDiv.style.fontFamily, 'sans-serif');
  assert.equal(styledDiv.style.position, undefined);
  assert.equal(styledDiv.style.backgroundImage, undefined);
  const styledSpan = findAllByTag(formattedTooltip, 'SPAN').find((item) => item.style.color === 'red');
  assert.ok(styledSpan);
  assert.equal(styledSpan.style.fontSize, undefined);
  assert.ok(findTag(formattedTooltip, 'STRONG'));
  assert.ok(findTag(formattedTooltip, 'BR'));
  assert.equal(findAllByTag(formattedTooltip, 'SCRIPT').length, 0);
  assert.equal(findAllByTag(formattedTooltip, 'IMG').length, 0);
  assert.equal(findAllByTag(formattedTooltip, 'B').length, 0);
  assert.equal(findAllByTag(formattedTooltip, 'A').length, 0);
  assert.equal(findAllByTag(formattedTooltip, 'SVG').length, 0);
  const coloredFont = findTag(formattedTooltip, 'FONT');
  assert.ok(coloredFont);
  assert.equal(coloredFont.style.color, '#843C3D');
  assert.match(coloredFont.textContent, /nfufu/);
  assert.equal(findAllByTag(formattedTooltip, 'FONT').length, 1);

  box = firstBox();
  const viewportTooltip = tooltip(box);
  viewportTooltip.rect = { left: 700, top: 500, width: 280, height: 100, right: 980, bottom: 600 };
  context.window.innerWidth = 800;
  context.window.innerHeight = 600;
  box.listeners.mouseenter[0]();
  assert.equal(viewportTooltip.style.transform, 'translate(-188px, -8px)');
  viewportTooltip.rect = { left: -50, top: 700, width: 280, height: 100, right: 230, bottom: 800 };
  windowListeners.resize[0]();
  assert.equal(viewportTooltip.style.transform, 'translate(58px, -208px)');
  assert.ok(windowListeners.scroll[0]);

  box.rect = { left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100 };
  viewportTooltip.rect = { left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100 };
  viewportTooltip.parentElement = box;
  box.listeners.mouseenter[0]();
  box.rect = { left: 100, top: -150, right: 300, bottom: -50, width: 200, height: 100 };
  windowListeners.scroll.at(-1)();
  assert.equal(
    viewportTooltip.style.transform,
    'translate(0px, -92px)',
    'Expected scrolling to keep the tooltip inside the viewport'
  );

  const scrollContainer = new Element('div');
  scrollContainer.rect = { left: 100, top: 60, right: 700, bottom: 560, width: 600, height: 500 };
  const display = new Element('div');
  display.rect = { left: 100, top: 60, right: 700, bottom: 560, width: 600, height: 500 };
  box.parentElement = overlay;
  overlay.parentElement = scrollContainer;
  scrollContainer.parentElement = display;
  display.parentElement = body;
  context.window.getComputedStyle = (node) => ({
    position: 'static',
    overflowX: node === scrollContainer || node === display ? 'auto' : 'visible',
    overflowY: node === scrollContainer || node === display ? 'auto' : 'visible',
  });
  windowListeners.scroll.at(-1)();
  assert.equal(
    viewportTooltip.style.transform,
    'translate(8px, -32px)',
    'Expected the tooltip to respect the scrollport clipping bounds'
  );
  console.log('BooruNotes subtle-tooltip smoke test passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
