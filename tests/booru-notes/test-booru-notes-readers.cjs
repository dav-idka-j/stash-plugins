const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const scriptPath = path.resolve(
  __dirname,
  "../../plugins/BooruNotes/BooruNotes.js"
);
const source = fs.readFileSync(scriptPath, "utf8");

function makeElement(tagName = "div", rect = { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: String(tagName).toUpperCase(),
    className: "",
    id: "",
    style: {},
    dataset: {},
    children,
    attributes: new Map(),
    parentElement: null,
    _rect: rect,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (list) listeners.set(type, list.filter((f) => f !== fn));
    },
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentElement = null;
    },
    replaceChildren(...nodes) {
      children.length = 0;
      for (const n of nodes) el.appendChild(n);
    },
    remove() {
      el.parentElement?.removeChild(el);
    },
    setAttribute(name, val) {
      el.attributes.set(name, String(val));
    },
    getAttribute(name) {
      return el.attributes.get(name) ?? null;
    },
    querySelector() {
      return null;
    },
    closest(selector) {
      const parts = selector.split(",").map((s) => s.trim().replace(/^\./, ""));
      let cur = el;
      while (cur) {
        const cls = (cur.className || "").split(/\s+/);
        if (parts.some((p) => cls.includes(p))) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    getBoundingClientRect() {
      return el._rect;
    },
  };
  return el;
}

function runWithTarget({ selectorResults, pathname = "/galleries/1", fetchImpl }) {
  const head = makeElement("head");
  const body = makeElement("body");
  const windowListeners = new Map();
  const mutationObservers = [];
  let animationFrames = 0;
  const findById = (node, id) => {
    if (!node) return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const found = findById(child, id);
      if (found) return found;
    }
    return null;
  };
  const roots = [head, body];
  for (const results of Object.values(selectorResults)) {
    for (const result of results) {
      let root = result;
      while (root.parentElement) root = root.parentElement;
      roots.push(root);
    }
  }
  const document = {
    head,
    body,
    documentElement: { clientWidth: 1000, clientHeight: 800 },
    createElement: (tag) => makeElement(tag),
    querySelector(sel) {
      if (sel === "base") return null;
      return selectorResults[sel]?.[0] ?? null;
    },
    querySelectorAll(sel) {
      return selectorResults[sel] ?? [];
    },
    getElementById(id) {
      for (const root of roots) {
        const found = findById(root, id);
        if (found) return found;
      }
      return null;
    },
    addEventListener() {},
  };

  const sandbox = {
    window: {
      location: { pathname },
      innerWidth: 1000,
      innerHeight: 800,
      addEventListener(type, fn) {
        if (!windowListeners.has(type)) windowListeners.set(type, []);
        windowListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const listeners = windowListeners.get(type) ?? [];
        windowListeners.set(type, listeners.filter((listener) => listener !== fn));
      },
    },
    document,
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        mutationObservers.push(this);
      }
      observe() {}
      disconnect() {}
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    fetch: fetchImpl ?? (async () => ({
      json: async () => ({ data: { findImage: { custom_fields: {} } } }),
    })),
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => {
      animationFrames += 1;
      fn();
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return {
    body,
    triggerMutation(mutations) {
      for (const observer of mutationObservers) observer.callback(mutations);
    },
    triggerScroll() {
      for (const listener of windowListeners.get("scroll") ?? []) listener();
    },
    getAnimationFrames: () => animationFrames,
  };
}

// 1. Lightbox carousel picks the centered slide
{
  const carousel = makeElement("div");
  carousel.className = "Lightbox-carousel";

  const offscreenImg = makeElement("img", { left: -1000, top: 0, right: -200, bottom: 800, width: 800, height: 800 });
  offscreenImg.setAttribute("src", "/image/111/image");
  offscreenImg.parentElement = carousel;

  const centeredImg = makeElement("img", { left: 100, top: 0, right: 900, bottom: 800, width: 800, height: 800 });
  centeredImg.setAttribute("src", "/image/222/image");
  centeredImg.parentElement = carousel;

  runWithTarget({
    selectorResults: {
      '.Lightbox-carousel-image-wrapper img[src*="/image/"], .Lightbox img[src*="/image/"]': [
        offscreenImg,
        centeredImg,
      ],
    },
  });

  const overlay = carousel.children.find(
    (c) => c.id === "booru-notes-overlay" || c.className.includes("booru-notes-overlay")
  );
  assert.ok(overlay, "Expected overlay mounted in Lightbox-carousel");
}

// 2. MangaTools reader picks the centered page in scroll/page mode
{
  const screen = makeElement("div");
  screen.className = "manga-reader-screen";

  const topPage = makeElement("img", { left: 100, top: -900, right: 900, bottom: -100, width: 800, height: 800 });
  topPage.setAttribute("src", "/image/333/image");
  topPage.parentElement = screen;

  const activePage = makeElement("img", { left: 100, top: 50, right: 900, bottom: 750, width: 800, height: 700 });
  activePage.setAttribute("src", "/image/444/image");
  activePage.parentElement = screen;

  runWithTarget({
    selectorResults: {
      '.manga-reader-page img[src*="/image/"], .manga-reader-scroll-page img[src*="/image/"]': [
        topPage,
        activePage,
      ],
    },
  });

  const overlay = screen.children.find(
    (c) => c.id === "booru-notes-overlay" || c.className.includes("booru-notes-overlay")
  );
  assert.ok(overlay, "Expected overlay mounted in manga-reader-screen");
}

// 3. MangaTools double-page mode takes precedence over the containing lightbox
{
  const screen = makeElement("div");
  screen.className = "manga-reader-screen Lightbox";
  const leftPage = makeElement("div");
  leftPage.className = "manga-reader-page";
  leftPage.parentElement = screen;
  const leftImg = makeElement("img", { left: 50, top: 50, right: 480, bottom: 750, width: 430, height: 700 });
  leftImg.setAttribute("src", "/image/555/image");
  leftImg.parentElement = leftPage;

  const rightPage = makeElement("div");
  rightPage.className = "manga-reader-page";
  rightPage.parentElement = screen;
  const rightImg = makeElement("img", { left: 520, top: 50, right: 950, bottom: 750, width: 430, height: 700 });
  rightImg.setAttribute("src", "/image/666/image");
  rightImg.parentElement = rightPage;

  runWithTarget({
    selectorResults: {
      '.manga-reader-page img[src*="/image/"], .manga-reader-scroll-page img[src*="/image/"]': [
        leftImg,
        rightImg,
      ],
      '.Lightbox-carousel-image-wrapper img[src*="/image/"], .Lightbox img[src*="/image/"]': [
        leftImg,
        rightImg,
      ],
    },
  });

  const leftOverlay = leftPage.children.find(
    (c) => c.id === "booru-notes-overlay" || c.className.includes("booru-notes-overlay")
  );
  assert.ok(leftOverlay, "Expected overlay mounted in first visible double-page");
  const rightOverlay = rightPage.children.find(
    (c) => c.id === "booru-notes-overlay" || c.className.includes("booru-notes-overlay")
  );
  assert.ok(rightOverlay, "Expected overlay mounted in second visible double-page");
}

async function testScrollOverlayReuse() {
  const screen = makeElement("div");
  screen.className = "manga-reader-screen";
  const pages = [];
  const makeScrollPage = (id, top) => {
    const page = makeElement("div");
    page.className = "manga-reader-scroll-page";
    const image = makeElement("img", {
      left: 100,
      top,
      right: 900,
      bottom: top + 700,
      width: 800,
      height: 700,
    });
    image.setAttribute("src", `/image/${id}/image`);
    page.appendChild(image);
    screen.appendChild(page);
    pages.push({ id, page, image });
  };
  makeScrollPage(700, 0);
  makeScrollPage(701, 900);
  makeScrollPage(702, 1500);
  makeScrollPage(703, 1700);

  const fetchCalls = [];
  const readerImages = pages.map(({ image }) => image);
  const { triggerScroll, triggerMutation, getAnimationFrames } = runWithTarget({
    selectorResults: {
      '.manga-reader-page img[src*="/image/"], .manga-reader-scroll-page img[src*="/image/"]': readerImages,
    },
    fetchImpl: async (_url, options) => {
      const { id } = JSON.parse(options.body).variables;
      fetchCalls.push(id);
      const raw = JSON.stringify({
        version: 1,
        notes: [
          { id: `note-${id}`, text: `Note ${id}`, x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
        ],
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { findImage: { id, custom_fields: { booruNotes: raw } } },
        }),
      };
    },
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();

  const overlayFor = (page) =>
    page.children.find(
      (child) => child.id === "booru-notes-overlay" || child.className.includes("booru-notes-overlay")
    );
  assert.equal(fetchCalls.length, 3, "Expected notes to preload for three nearby pages");
  assert.ok(fetchCalls.includes("701"), "Expected the page below the viewport to preload");
  assert.ok(!fetchCalls.includes("703"), "Expected the distant page to remain unloaded");
  assert.equal(overlayFor(pages[1].page).children[0].children.length, 1);
  assert.equal(overlayFor(pages[2].page).children[0].children.length, 1);

  const secondOverlay = overlayFor(pages[2].page);
  const framesBeforeMutation = getAnimationFrames();
  triggerMutation([
    { target: pages[2].page, addedNodes: [secondOverlay], removedNodes: [] },
  ]);
  assert.equal(
    getAnimationFrames(),
    framesBeforeMutation,
    "Expected BooruNotes overlay mutations to be ignored"
  );
  triggerMutation([
    { target: screen, addedNodes: [makeElement("div")], removedNodes: [] },
  ]);
  assert.equal(
    getAnimationFrames(),
    framesBeforeMutation + 1,
    "Expected external reader mutations to schedule an update"
  );

  triggerScroll();
  await flush();
  assert.equal(fetchCalls.length, 3, "Expected repeated scroll updates to reuse cached notes");
  assert.strictEqual(overlayFor(pages[2].page), secondOverlay);

  pages[0].image._rect = { ...pages[0].image._rect, top: -1600, bottom: -900 };
  pages[1].image._rect = { ...pages[1].image._rect, top: 0, bottom: 700 };
  pages[2].image._rect = { ...pages[2].image._rect, top: 750, bottom: 1450 };
  triggerScroll();
  await flush();
  assert.equal(fetchCalls.length, 3, "Expected the new primary page to use cached notes");
  assert.strictEqual(
    overlayFor(pages[2].page),
    secondOverlay,
    "Expected the secondary overlay to survive a primary-page change"
  );
  assert.equal(overlayFor(pages[1].page).id, "booru-notes-overlay");

  const oldPage = pages[2].page;
  const replacementPage = makeElement("div");
  replacementPage.className = "manga-reader-scroll-page";
  const replacementImage = makeElement("img", { ...pages[2].image._rect });
  replacementImage.setAttribute("src", "/image/702/image");
  replacementPage.appendChild(replacementImage);
  screen.removeChild(oldPage);
  screen.appendChild(replacementPage);
  readerImages[2] = replacementImage;
  pages[2].page = replacementPage;
  pages[2].image = replacementImage;
  triggerMutation([
    { target: screen, addedNodes: [replacementPage], removedNodes: [oldPage] },
  ]);
  await flush();
  assert.strictEqual(
    overlayFor(replacementPage),
    secondOverlay,
    "Expected a virtualized page to reattach its existing overlay"
  );
  assert.equal(fetchCalls.length, 3, "Expected reconnection to reuse cached notes");
  assert.equal(replacementPage.style.position, "relative");
}

testScrollOverlayReuse()
  .then(() => console.log("BooruNotes reader target tests passed"))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
