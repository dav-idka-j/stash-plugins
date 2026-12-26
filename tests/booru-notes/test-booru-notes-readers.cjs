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

function runWithTarget({ selectorResults, pathname = "/galleries/1" }) {
  const head = makeElement("head");
  const body = makeElement("body");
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
    addEventListener() {},
  };

  const sandbox = {
    window: {
      location: { pathname },
      innerWidth: 1000,
      innerHeight: 800,
      addEventListener() {},
    },
    document,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    fetch: async () => ({
      json: async () => ({ data: { findImage: { custom_fields: {} } } }),
    }),
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => fn(),
  };

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { body };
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

console.log("BooruNotes reader target tests passed");
