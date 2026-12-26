(function () {
  "use strict";

  if (window.booruNotes) {
    console.log("BooruNotes plugin is already loaded");
    return;
  }

  window.booruNotes = {};
  console.log("BooruNotes plugin started");

  const OVERLAY_ROOT_ID = "booru-notes-overlay";
  const STATUS_ID = "booru-notes-status";
  const CUSTOM_FIELD = "booruNotes";
  const FIND_IMAGE_QUERY = `
    query BooruNotesFindImage($id: ID!) {
      findImage(id: $id) {
        id
        custom_fields
      }
    }
  `;
  const UPDATE_NOTES_MUTATION = `
    mutation BooruNotesUpdateNotes($input: ImageUpdateInput!) {
      imageUpdate(input: $input) {
        id
        custom_fields
      }
    }
  `;

  const state = {
    imageId: null,
    notes: [],
    raw: "",
    loading: false,
    saving: false,
    readOnly: false,
    conflict: false,
    editingNoteId: null,
    editDraft: null,
    draftNote: null,
    overlayVisible: true,
    loadRequested: false,
  };
  let overlay = null;
  let drag = null;
  let editorDrag = null;
  let suppressClickUntil = 0;
  let lastPointer = null;
  let statusFadeTimer = null;
  const visibleTooltips = new Set();
  const TOOLTIP_VIEWPORT_MARGIN = 8;
  const SAVED_FADE_DELAY = 2000;
  const STATUS_FADE_DURATION = 300;
  const MIN_NOTE_WIDTH = 0.02;
  const MIN_NOTE_HEIGHT = 0.03;

  function findLightboxTarget() {
    const imgs =
      document.querySelectorAll?.(
        '.Lightbox-carousel-image-wrapper img[src*="/image/"], .Lightbox img[src*="/image/"]'
      ) || [];
    if (!imgs.length) return null;
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const centerX = vw / 2;

    let best = null;
    for (const image of imgs) {
      const src = image.getAttribute("src") || image.src || "";
      const match = src.match(/\/image\/(\d+)\/image/);
      if (!match) continue;
      const rect = image.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (
        typeof image.checkVisibility === "function" &&
        !image.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      ) {
        continue;
      }
      if (rect.left <= centerX && rect.right >= centerX) {
        best = { image, imageId: match[1] };
        break;
      }
      if (!best) best = { image, imageId: match[1] };
    }
    if (!best) return null;
    const container =
      best.image.closest(".Lightbox-carousel, .Lightbox, .modal-body") ||
      best.image.parentElement;
    return container
      ? { imageId: best.imageId, container, image: best.image }
      : null;
  }

  function findMangaReaderTargets() {
    const imgs =
      document.querySelectorAll?.(
        '.manga-reader-page img[src*="/image/"], .manga-reader-scroll-page img[src*="/image/"]'
      ) || [];
    if (!imgs.length) return [];
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    const isScrollReader = Array.from(imgs).some((image) =>
      image.closest?.(".manga-reader-scroll-page")
    );
    // Load notes a viewport ahead so continuous-scroll pages are ready on arrival.
    const buffer = isScrollReader ? Math.max(100, vh) : 100;
    const targets = [];
    const seenIds = new Set();

    for (const image of imgs) {
      const src = image.getAttribute("src") || image.src || "";
      const match = src.match(/\/image\/(\d+)\/image/);
      if (!match) continue;
      const imageId = match[1];
      if (seenIds.has(imageId)) continue;
      const rect = image.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (
        typeof image.checkVisibility === "function" &&
        !image.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      ) {
        continue;
      }
      const inViewport =
        rect.bottom >= -buffer &&
        rect.top <= vh + buffer &&
        rect.right >= -buffer &&
        rect.left <= vw + buffer;
      if (!inViewport) continue;

      const container =
        image.closest(
          ".manga-reader-page, .manga-reader-scroll-page, .manga-reader-screen"
        ) || image.parentElement;
      if (container) {
        seenIds.add(imageId);
        targets.push({ imageId, container, image });
      }
    }
    return targets;
  }

  function findActiveTargets() {
    // MangaTools renders inside Stash's Lightbox, so prefer its per-page targets.
    const mangaReaderTargets = findMangaReaderTargets();
    if (mangaReaderTargets.length) return mangaReaderTargets;

    const lightbox = findLightboxTarget();
    if (lightbox) return [lightbox];

    const match = window.location.pathname.match(/^\/images\/(\d+)\/?$/);
    if (!match) return [];
    const container = document.querySelector(".image-container");
    const image = document.querySelector(".image-container .image-image");
    if (!container || !image) return [];
    return [{ imageId: match[1], container, image }];
  }

  function findActiveTarget() {
    return findActiveTargets()[0] ?? null;
  }

  function getImageId() {
    return findActiveTarget()?.imageId ?? null;
  }

  function findImagePage() {
    return findActiveTarget()?.container ?? null;
  }

  async function callGraphQL(request) {
    const baseURL = document.querySelector("base")?.getAttribute("href") ?? "/";
    const response = await fetch(`${baseURL}graphql`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    const payload = await response.json();

    if (!response.ok || payload.errors?.length) {
      const message = payload.errors?.length
        ? payload.errors.map((error) => error.message ?? String(error)).join("; ")
        : `GraphQL request failed (${response.status})`;
      throw new Error(message);
    }

    return payload.data;
  }

  const notesCache = new Map();
  const notesRequests = new Map();

  function fetchNotes(imageId, force = false) {
    if (!force && notesCache.has(imageId)) {
      return Promise.resolve(notesCache.get(imageId));
    }
    if (!force && notesRequests.has(imageId)) {
      return notesRequests.get(imageId);
    }

    const request = callGraphQL({
      query: FIND_IMAGE_QUERY,
      variables: { id: imageId },
    }).then((data) => {
      const image = data?.findImage;
      if (!image) throw new Error("Image not found");
      const raw = image.custom_fields?.[CUSTOM_FIELD] ?? "";
      const result = { raw, notes: parseNotes(raw) };
      notesCache.set(imageId, result);
      return result;
    });
    const trackedRequest = request.finally(() => {
      if (notesRequests.get(imageId) === trackedRequest) {
        notesRequests.delete(imageId);
      }
    });
    notesRequests.set(imageId, trackedRequest);
    return trackedRequest;
  }

  function isCurrentImage(imageId) {
    return getImageId() === imageId && state.imageId === imageId && Boolean(overlay);
  }

  function clearStatusFade() {
    if (statusFadeTimer !== null) {
      clearTimeout(statusFadeTimer);
      statusFadeTimer = null;
    }
  }

  function setStatus(message) {
    clearStatusFade();
    if (!overlay) return;
    const currentOverlay = overlay;
    currentOverlay.statusText.textContent = message;
    currentOverlay.status.style.display = message ? "flex" : "none";
    currentOverlay.status.style.opacity = message ? "1" : "0";
    if (!message?.startsWith("Saved")) return;

    statusFadeTimer = setTimeout(() => {
      if (overlay !== currentOverlay || currentOverlay.statusText.textContent !== message) {
        statusFadeTimer = null;
        return;
      }
      currentOverlay.status.style.opacity = "0";
      statusFadeTimer = setTimeout(() => {
        if (overlay === currentOverlay && currentOverlay.statusText.textContent === message) {
          currentOverlay.status.style.display = "none";
        }
        statusFadeTimer = null;
      }, STATUS_FADE_DURATION);
    }, SAVED_FADE_DELAY);
  }

  function reportError(imageId, error, operation) {
    if (!isCurrentImage(imageId)) return;
    setStatus(`Error: ${error?.message ?? String(error)}`);
    console.error(`BooruNotes ${operation} failed`, error);
  }

  function clearConflict() {
    state.conflict = false;
    if (overlay) overlay.reloadButton.style.display = "none";
  }

  function showConflict() {
    state.conflict = true;
    if (overlay) overlay.reloadButton.style.display = "inline-block";
    setStatus("Notes changed elsewhere. Reload latest before saving.");
    renderFloatingNotes();
  }

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function roundCoordinate(value) {
    return Number(value.toFixed(6));
  }

  const NOTE_ALLOWED_TAGS = new Set([
    "div",
    "span",
    "font",
    "b",
    "strong",
    "i",
    "em",
    "u",
    "s",
    "br",
  ]);
  const NOTE_STYLE_PROPERTIES = new Map([
    ["color", "color"],
    ["background-color", "backgroundColor"],
    ["font-family", "fontFamily"],
    ["font-size", "fontSize"],
  ]);
  const NOTE_FONT_FAMILIES = new Set([
    "serif",
    "sans-serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "ui-serif",
    "ui-sans-serif",
    "ui-monospace",
    "ui-rounded",
    "arial",
    "helvetica",
    "georgia",
    "verdana",
    "times new roman",
    "courier new",
    "trebuchet ms",
    "tahoma",
  ]);
  const NOTE_FONT_SIZE_LIMITS = {
    px: [10, 32],
    rem: [0.75, 2],
    em: [0.75, 2],
    "%": [75, 200],
  };

  function appendNoteText(parent, value) {
    if (!value) return;
    if (typeof document.createTextNode === "function") {
      parent.appendChild(document.createTextNode(value));
      return;
    }
    // Fallback for non-browser DOM shims; textContent keeps this safe.
    const text = document.createElement("span");
    text.textContent = value;
    parent.appendChild(text);
  }

  function sanitizeNoteColor(value) {
    const color = value.trim();
    if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(color)) {
      return color;
    }
    if (/^[a-z]+$/i.test(color)) {
      const named = color.toLowerCase();
      if (!["expression", "url", "var", "attr", "env", "calc"].includes(named)) {
        return color;
      }
    }
    const functional = color.match(/^(rgb|rgba|hsl|hsla)\((.*)\)$/i);
    if (
      !functional ||
      !/^[0-9%,.\s+\-\/]+$/.test(functional[2]) ||
      !/\d/.test(functional[2])
    ) {
      return null;
    }
    return `${functional[1].toLowerCase()}(${functional[2]})`;
  }

  function sanitizeNoteFontFamily(value) {
    const family = value
      .trim()
      .replace(/^["']|["']$/g, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
    return NOTE_FONT_FAMILIES.has(family) ? family : null;
  }

  function sanitizeNoteFontSize(value) {
    const match = value.trim().match(/^((?:\d+(?:\.\d+)?|\.\d+))(px|rem|em|%)$/i);
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const [minimum, maximum] = NOTE_FONT_SIZE_LIMITS[unit];
    if (!Number.isFinite(amount) || amount < minimum || amount > maximum) {
      return null;
    }
    return `${amount}${unit}`;
  }

  function sanitizeNoteStyles(source) {
    const styles = {};
    for (const declaration of source.split(";")) {
      const colon = declaration.indexOf(":");
      if (colon === -1) continue;
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const target = NOTE_STYLE_PROPERTIES.get(property);
      if (!target) continue;
      const value = declaration.slice(colon + 1).trim();
      let sanitized = null;
      if (property === "color" || property === "background-color") {
        sanitized = sanitizeNoteColor(value);
      } else if (property === "font-family") {
        sanitized = sanitizeNoteFontFamily(value);
      } else if (property === "font-size") {
        sanitized = sanitizeNoteFontSize(value);
      }
      if (sanitized !== null) styles[target] = sanitized;
    }
    return styles;
  }

  function parseNoteAttributes(tag, source) {
    if (!source.trim()) return {};
    if (tag === "font") {
      const match = source.match(/^\s*color\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))\s*$/i);
      if (!match) return null;
      const color = sanitizeNoteColor(match[1] ?? match[2] ?? match[3] ?? "");
      return color === null ? null : { color };
    }
    if (tag !== "div" && tag !== "span") return null;
    const match = source.match(/^\s*style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))\s*$/i);
    if (!match) return null;
    return sanitizeNoteStyles(match[1] ?? match[2] ?? match[3] ?? "");
  }

  function parseNoteTag(token) {
    const closing = token.match(/^<\/([a-zA-Z][a-zA-Z0-9]*)\s*>$/);
    if (closing) return { type: "close", tag: closing[1].toLowerCase() };
    if (/^<br\s*\/?\s*>$/i.test(token)) return { type: "br" };
    const opening = token.match(/^<([a-zA-Z][a-zA-Z0-9]*)(?:\s+([\s\S]*?))?\s*>$/);
    if (!opening) return null;
    return {
      type: "open",
      tag: opening[1].toLowerCase(),
      attributes: opening[2] ?? "",
    };
  }

  function renderNoteContent(text) {
    // This is deliberately a small parser, not a general HTML sanitizer. It
    // creates only allowlisted elements; all other markup becomes text nodes.
    const root = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : document.createElement("div");
    const stack = [{ tag: null, node: root }];
    const tokens = text.match(/<[^>]*>|[^<]+|</g) ?? [];

    for (const token of tokens) {
      const parent = stack[stack.length - 1].node;
      if (!token.startsWith("<")) {
        appendNoteText(parent, token);
        continue;
      }

      const parsedTag = parseNoteTag(token);
      if (!parsedTag) {
        appendNoteText(parent, token);
        continue;
      }
      if (parsedTag.type === "br") {
        parent.appendChild(document.createElement("br"));
        continue;
      }
      if (parsedTag.type === "close") {
        if (!NOTE_ALLOWED_TAGS.has(parsedTag.tag) || parsedTag.tag === "br") {
          appendNoteText(parent, token);
          continue;
        }
        let matchingIndex = -1;
        for (let index = stack.length - 1; index > 0; index -= 1) {
          if (stack[index].tag === parsedTag.tag) {
            matchingIndex = index;
            break;
          }
        }
        if (matchingIndex === -1) appendNoteText(parent, token);
        else stack.length = matchingIndex;
        continue;
      }
      if (!NOTE_ALLOWED_TAGS.has(parsedTag.tag)) {
        appendNoteText(parent, token);
        continue;
      }

      const attributes = parseNoteAttributes(parsedTag.tag, parsedTag.attributes);
      if (attributes === null) {
        appendNoteText(parent, token);
        continue;
      }
      const element = document.createElement(parsedTag.tag);
      for (const [property, value] of Object.entries(attributes)) {
        element.style[property] = value;
      }
      parent.appendChild(element);
      stack.push({ tag: parsedTag.tag, node: element });
    }
    return root;
  }

  function normalizeNote(note, index) {
    const width = clamp(
      Number.isFinite(note.width) ? note.width : 0.16,
      MIN_NOTE_WIDTH,
      0.95
    );
    const height = clamp(
      Number.isFinite(note.height) ? note.height : 0.1,
      MIN_NOTE_HEIGHT,
      0.95
    );
    const defaultX = 0.04 + (index % 4) * 0.23;
    const defaultY = 0.04 + (Math.floor(index / 4) % 4) * 0.22;
    const x = clamp(
      Number.isFinite(note.x) ? note.x : defaultX,
      0,
      1 - width
    );
    const y = clamp(
      Number.isFinite(note.y) ? note.y : defaultY,
      0,
      1 - height
    );
    return { ...note, x, y, width, height };
  }

  function parseNotes(raw) {
    if (raw === undefined || raw === null || raw === "") return [];
    if (typeof raw !== "string") {
      throw new Error("Unsupported BooruNotes data format");
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error("Invalid BooruNotes JSON");
    }

    if (!data || data.version !== 1 || !Array.isArray(data.notes)) {
      throw new Error("Unsupported BooruNotes data version");
    }

    return data.notes.map((note, index) => {
      if (!note || typeof note.id !== "string" || typeof note.text !== "string") {
        throw new Error(`Invalid note at position ${index + 1}`);
      }
      return normalizeNote(note, index);
    });
  }

  function createNoteId() {
    return window.crypto?.randomUUID?.() ??
      `note-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function makeButton(text, className, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.className = className;
    button.addEventListener("click", handler);
    return button;
  }

  function clearEditing() {
    state.editingNoteId = null;
    state.editDraft = null;
    state.draftNote = null;
  }

  function startEdit(note) {
    if (
      !overlay ||
      state.saving ||
      state.loading ||
      state.readOnly ||
      state.conflict ||
      state.editingNoteId ||
      state.draftNote
    ) {
      return;
    }
    state.editingNoteId = note.id;
    state.editDraft = { ...note };
    renderFloatingNotes();
  }

  function cancelEdit() {
    if (state.saving) return;
    clearEditing();
    renderFloatingNotes();
    setStatus("");
  }

  function saveNoteEdit(noteId, text) {
    if (
      state.editingNoteId !== noteId ||
      state.saving ||
      state.loading ||
      state.readOnly ||
      state.conflict
    ) {
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      setStatus("Note text is required");
      return;
    }
    dismissHint();

    const draft = { ...state.editDraft, text: trimmed };
    state.editDraft = draft;
    const nextNotes = state.notes.map((note, index) =>
      note.id === noteId
        ? normalizeNote({ ...note, ...draft }, index)
        : note
    );
    saveNotes(state.imageId, nextNotes);
  }

  function saveDraftNote(text) {
    if (
      !state.draftNote ||
      state.saving ||
      state.loading ||
      state.readOnly ||
      state.conflict
    ) {
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      setStatus("Note text is required");
      return;
    }
    dismissHint();

    state.draftNote = { ...state.draftNote, text: trimmed };
    saveNotes(state.imageId, [...state.notes, state.draftNote]);
  }

  function deleteNote(noteId) {
    if (
      state.saving ||
      state.loading ||
      state.readOnly ||
      state.conflict ||
      state.draftNote ||
      (state.editingNoteId && state.editingNoteId !== noteId)
    ) {
      return;
    }
    saveNotes(
      state.imageId,
      state.notes.filter((note) => note.id !== noteId)
    );
  }

  async function loadNotes(imageId, force = false) {
    if (!isCurrentImage(imageId) || state.loading || state.saving) return;
    state.loading = true;
    if (overlay) overlay.reloadButton.style.display = "none";
    renderFloatingNotes();
    setStatus("Loading notes…");

    try {
      const { raw, notes } = await fetchNotes(imageId, force);
      if (!isCurrentImage(imageId)) return;

      state.notes = notes;
      state.raw = raw;
        state.readOnly = false;
      clearConflict();
      clearEditing();
      renderFloatingNotes();
      setStatus("");
    } catch (error) {
      if (!isCurrentImage(imageId)) return;
      state.notes = [];
        state.readOnly = true;
      clearEditing();
      renderFloatingNotes();
      reportError(imageId, error, "load");
      if (overlay) overlay.reloadButton.style.display = "inline-block";
    } finally {
      if (state.imageId === imageId) {
        state.loading = false;
        renderFloatingNotes();
      }
    }
  }

  async function saveNotes(imageId, nextNotes) {
    if (
      !isCurrentImage(imageId) ||
      state.saving ||
      state.loading ||
      state.readOnly ||
      state.conflict
    ) {
      return;
    }

    state.saving = true;
    if (state.editingNoteId || state.draftNote) renderFloatingNotes();
    setStatus("Saving…");
    const raw = JSON.stringify({ version: 1, notes: nextNotes });

    try {
      const latestData = await callGraphQL({
        query: FIND_IMAGE_QUERY,
        variables: { id: imageId },
      });
      const latestImage = latestData?.findImage;
      if (!latestImage) throw new Error("Image not found");
      if (!isCurrentImage(imageId)) return;

      const latestRaw = latestImage.custom_fields?.[CUSTOM_FIELD] ?? "";
      if (latestRaw !== state.raw) {
        showConflict();
        return;
      }

      const data = await callGraphQL({
        query: UPDATE_NOTES_MUTATION,
        variables: {
          input: {
            id: imageId,
            custom_fields: { partial: { [CUSTOM_FIELD]: raw } },
          },
        },
      });
      const image = data?.imageUpdate;
      if (!image) throw new Error("Image update failed");
      if (!isCurrentImage(imageId)) return;
      if (image.custom_fields?.[CUSTOM_FIELD] !== raw) {
        throw new Error("Save could not be confirmed");
      }

      const notes = parseNotes(raw);
      state.raw = raw;
      state.notes = notes;
      notesCache.set(imageId, { raw, notes });
        state.readOnly = false;
      clearConflict();
      clearEditing();
      renderFloatingNotes();
      setStatus("Saved - Reload page before using Edit Panel");
    } catch (error) {
      reportError(imageId, error, "save");
    } finally {
      if (state.imageId === imageId) {
        state.saving = false;
        renderFloatingNotes();
      }
    }
  }

  function setNoteBoxPosition(box, note) {
    const percent = (value) => `${Number((value * 100).toFixed(4))}%`;
    box.style.left = percent(note.x);
    box.style.top = percent(note.y);
    box.style.width = percent(note.width);
    box.style.height = percent(note.height);
  }

  function getTooltipVisibleRect(tooltip, viewportWidth, viewportHeight) {
    let left = 0;
    let top = 0;
    let right = viewportWidth;
    let bottom = viewportHeight;
    let node = tooltip.parentElement;

    while (node) {
      const style = window.getComputedStyle?.(node);
      const overflowX = style?.overflowX ?? style?.overflow;
      const overflowY = style?.overflowY ?? style?.overflow;
      if (
        (overflowX && overflowX !== "visible") ||
        (overflowY && overflowY !== "visible")
      ) {
        const rect = node.getBoundingClientRect?.();
        if (
          rect &&
          Number.isFinite(rect.left) &&
          Number.isFinite(rect.top) &&
          Number.isFinite(rect.width) &&
          Number.isFinite(rect.height)
        ) {
          const rectRight = Number.isFinite(rect.right)
            ? rect.right
            : rect.left + rect.width;
          const rectBottom = Number.isFinite(rect.bottom)
            ? rect.bottom
            : rect.top + rect.height;
          if (overflowX && overflowX !== "visible") {
            left = Math.max(left, rect.left);
            right = Math.min(right, rectRight);
          }
          if (overflowY && overflowY !== "visible") {
            top = Math.max(top, rect.top);
            bottom = Math.min(bottom, rectBottom);
          }
        }
      }
      node = node.parentElement;
    }

    if (right <= left || bottom <= top) {
      return { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight };
    }
    return { left, top, right, bottom };
  }

  function positionTooltip(tooltip) {
    if (tooltip.style.display === "none") return;
    tooltip.style.transform = "translate(0px, 0px)";
    const rect = tooltip.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
    if (!rect.width || !rect.height || !viewportWidth || !viewportHeight) return;

    const margin = TOOLTIP_VIEWPORT_MARGIN;
    const tooltipOverlay =
      tooltip.closest?.(".booru-notes-overlay, #booru-notes-overlay") ?? overlay?.root;
    const overlayRect = tooltipOverlay?.getBoundingClientRect?.();
    const visibleRect = getTooltipVisibleRect(
      tooltip,
      viewportWidth,
      viewportHeight
    );
    const hasOverlayBounds =
      overlayRect &&
      overlayRect.width > 0 &&
      overlayRect.height > 0 &&
      Number.isFinite(overlayRect.left) &&
      Number.isFinite(overlayRect.top) &&
      Number.isFinite(overlayRect.right) &&
      Number.isFinite(overlayRect.bottom);
    const minLeft = hasOverlayBounds
      ? Math.max(margin, overlayRect.left + margin)
      : margin;
    const minTop = hasOverlayBounds
      ? Math.max(margin, overlayRect.top + margin)
      : margin;
    const maxLeftBound = hasOverlayBounds
      ? Math.min(viewportWidth - rect.width - margin, overlayRect.right - rect.width - margin)
      : viewportWidth - rect.width - margin;
    const maxTopBound = hasOverlayBounds
      ? Math.min(viewportHeight - rect.height - margin, overlayRect.bottom - rect.height - margin)
      : viewportHeight - rect.height - margin;

    const maxLeft = Math.max(minLeft, maxLeftBound);
    const maxTop = Math.max(minTop, maxTopBound);
    const boxRect = tooltip.parentElement?.getBoundingClientRect();

    let targetLeft = clamp(rect.left, minLeft, maxLeft);
    let targetTop = clamp(rect.top, minTop, maxTop);

    if (boxRect) {
      if (boxRect.bottom + rect.height <= maxTop + rect.height) {
        targetLeft = clamp(boxRect.left, minLeft, maxLeft);
        targetTop = boxRect.bottom;
      } else if (boxRect.top - rect.height >= minTop) {
        targetLeft = clamp(boxRect.left, minLeft, maxLeft);
        targetTop = boxRect.top - rect.height;
      } else if (boxRect.right + rect.width <= maxLeft + rect.width) {
        targetLeft = boxRect.right;
        targetTop = clamp(boxRect.top, minTop, maxTop);
      } else if (boxRect.left - rect.width >= minLeft) {
        targetLeft = boxRect.left - rect.width;
        targetTop = clamp(boxRect.top, minTop, maxTop);
      }
    }

    // Placement branches can move the tooltip after the initial clamp.
    targetLeft = clamp(targetLeft, minLeft, maxLeft);
    targetTop = clamp(targetTop, minTop, maxTop);
    // Respect both the viewport and any scrolling/clipping ancestors.
    const visibleMinLeft = visibleRect.left + margin;
    const visibleMinTop = visibleRect.top + margin;
    targetLeft = clamp(
      targetLeft,
      visibleMinLeft,
      Math.max(visibleMinLeft, visibleRect.right - rect.width - margin)
    );
    targetTop = clamp(
      targetTop,
      visibleMinTop,
      Math.max(visibleMinTop, visibleRect.bottom - rect.height - margin)
    );
    tooltip.style.transform = `translate(${targetLeft - rect.left}px, ${targetTop - rect.top}px)`;
  }

  function positionVisibleTooltips() {
    for (const tooltip of visibleTooltips) positionTooltip(tooltip);
  }

  function hideVisibleTooltips() {
    for (const tooltip of visibleTooltips) tooltip.style.display = "none";
    visibleTooltips.clear();
  }

  function createFloatingNote(note) {
    const box = document.createElement("div");
    box.className = "booru-notes-floating-note";
    box.dataset.noteId = note.id;
    box.style.position = "absolute";
    box.style.boxSizing = "border-box";
    box.style.background = "rgba(0, 0, 0, 0.78)";
    box.style.color = "#fff";
    box.style.border = "1px solid rgba(255, 255, 255, 0.8)";
    box.style.borderRadius = "4px";
    box.style.pointerEvents = "auto";
    box.style.touchAction = "none";
    setNoteBoxPosition(box, note);

    box.style.overflow = "visible";
    box.style.background = "rgba(0, 0, 0, 0.25)";
    box.style.border = "1px solid rgba(255, 255, 255, 0.35)";
    box.tabIndex = 0;

    const label = document.createElement("div");
    label.textContent = "";
    label.style.padding = "0.25rem";
    label.style.textAlign = "center";
    label.style.opacity = "0.65";
    label.style.pointerEvents = "none";
    box.appendChild(label);

    const tooltip = document.createElement("div");
    tooltip.replaceChildren();
    tooltip.appendChild(renderNoteContent(note.text));
    tooltip.style.display = "none";
    tooltip.style.position = "absolute";
    tooltip.style.left = "0";
    tooltip.style.top = "100%";
    tooltip.style.zIndex = "40";
    tooltip.style.width = "max-content";
    tooltip.style.maxWidth = "min(280px, 80vw)";
    tooltip.style.boxSizing = "border-box";
    tooltip.style.padding = "0.5rem";
    tooltip.style.border = "1px solid rgba(255, 255, 255, 0.35)";
    tooltip.style.borderRadius = "4px";
    tooltip.style.background = "rgba(0, 0, 0, 0.92)";
    tooltip.style.color = "#fff";
    tooltip.style.whiteSpace = "pre-wrap";
    tooltip.style.overflowWrap = "anywhere";
    tooltip.style.pointerEvents = "auto";
    box.appendChild(tooltip);
    box.setAttribute("aria-label", tooltip.textContent || "Empty note");

    const isActiveNote =
      (!state.editingNoteId && !state.draftNote) ||
      state.editingNoteId === note.id ||
      state.draftNote?.id === note.id;
    const canDrag =
      !state.readOnly &&
      !state.conflict &&
      !state.saving &&
      !state.loading &&
      isActiveNote;
    box.style.cursor = canDrag ? "grab" : "default";
    let resizeHandle = null;
    if (canDrag) {
      resizeHandle = document.createElement("div");
      resizeHandle.textContent = "↘";
      resizeHandle.style.display = "none";
      resizeHandle.style.position = "absolute";
      resizeHandle.style.right = "0";
      resizeHandle.style.bottom = "0";
      resizeHandle.style.padding = "0.1rem 0.25rem";
      resizeHandle.style.cursor = "nwse-resize";
      resizeHandle.style.background = "rgba(0, 0, 0, 0.65)";
      resizeHandle.style.touchAction = "none";
      resizeHandle.addEventListener("pointerdown", (event) =>
        startDrag(event, note, box, "resize")
      );
      box.appendChild(resizeHandle);
    }

    box.addEventListener("pointerdown", (event) => {
      if (
        (event.button !== undefined && event.button !== 0) ||
        event.target === resizeHandle
      ) {
        return;
      }
      startDrag(event, note, box, "move");
    });

    const showTooltip = () => {
      tooltip.style.display = "block";
      visibleTooltips.add(tooltip);
      positionTooltip(tooltip);
      box.style.background = "rgba(0, 0, 0, 0.45)";
      box.style.borderColor = "rgba(255, 255, 255, 0.7)";
      box.style.zIndex = "40";
      if (resizeHandle) resizeHandle.style.display = "block";
    };
    const hideTooltip = () => {
      visibleTooltips.delete(tooltip);
      tooltip.style.display = "none";
      box.style.background = "rgba(0, 0, 0, 0.25)";
      box.style.borderColor = "rgba(255, 255, 255, 0.35)";
      box.style.zIndex = "auto";
      if (resizeHandle) resizeHandle.style.display = "none";
    };
    box.addEventListener("mouseenter", showTooltip);
    box.addEventListener("mouseleave", hideTooltip);
    tooltip.addEventListener("mouseenter", showTooltip);
    tooltip.addEventListener("mouseleave", hideTooltip);
    tooltip.addEventListener("click", (event) => {
      event.stopPropagation?.();
      if (Date.now() < suppressClickUntil) return;
      startEdit(note);
    });
    box.addEventListener("focus", showTooltip);
    box.addEventListener("blur", hideTooltip);
    box.addEventListener("click", (event) => {
      if (Date.now() < suppressClickUntil) {
        event.stopPropagation?.();
        return;
      }
      if (event.target === resizeHandle) return;
      startEdit(note);
    });
    box.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        startEdit(note);
      }
    });
    return box;
  }

  const HINT_DISMISSED_KEY = "booruNotes.hintDismissed";

  function isHintDismissed() {
    try {
      return window.localStorage?.getItem(HINT_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  }

  function dismissHint() {
    try {
      window.localStorage?.setItem(HINT_DISMISSED_KEY, "1");
    } catch {
      // Ignore storage errors in restricted environments.
    }
    hideHint();
  }

  function canShowHint() {
    return !isHintDismissed() && state.notes.length === 0 && !state.draftNote;
  }

  function showHint() {
    if (!overlay) return;
    if (!canShowHint()) {
      hideHint();
      return;
    }
    overlay.hintVisible = true;
    overlay.hint.style.display = state.overlayVisible ? "block" : "none";
  }

  function hideHint() {
    if (!overlay) return;
    overlay.hintVisible = false;
    overlay.hint.style.display = "none";
  }

  function updateHintFromPointer(event) {
    if (!overlay) return;
    lastPointer = { clientX: event.clientX, clientY: event.clientY };
    const rect = overlay.image.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.left + rect.width &&
      event.clientY >= rect.top &&
      event.clientY <= rect.top + rect.height;
    if (inside) showHint();
    else hideHint();
  }

  function positionOverlay() {
    if (!overlay) return;
    const { root, image, container } = overlay;
    root.style.display = state.overlayVisible ? "block" : "none";
    overlay.hint.style.display =
      state.overlayVisible && overlay.hintVisible && canShowHint()
        ? "block"
        : "none";
    if (!state.overlayVisible) hideVisibleTooltips();
    const imageRect = image.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    if (!imageRect.width || !imageRect.height) {
      root.style.visibility = "hidden";
      hideVisibleTooltips();
      hideHint();
      return;
    }

    root.style.visibility = "visible";
    root.style.left = `${imageRect.left - containerRect.left}px`;
    root.style.top = `${imageRect.top - containerRect.top}px`;
    root.style.width = `${imageRect.width}px`;
    root.style.height = `${imageRect.height}px`;
    if (lastPointer) updateHintFromPointer(lastPointer);
    positionVisibleTooltips();
  }

  function renderEditor() {
    if (!overlay) return;
    cancelEditorDrag();
    overlay.editorLayer.replaceChildren();

    const isDraft = Boolean(state.draftNote);
    const note = isDraft
      ? state.draftNote
      : state.notes.find((item) => item.id === state.editingNoteId);
    if (!note || (!isDraft && !state.editingNoteId)) return;

    const disabled = state.saving || state.loading || state.readOnly || state.conflict;
    const panel = document.createElement("div");
    panel.id = "booru-notes-editor";
    panel.style.position = "absolute";
    panel.style.left = "50%";
    panel.style.top = "50%";
    panel.style.transform = "translate(-50%, -50%)";
    panel.style.width = "320px";
    panel.style.maxWidth = "80%";
    panel.style.maxHeight = "80%";
    panel.style.overflowY = "auto";
    panel.style.padding = "0.75rem";
    panel.style.border = "1px solid rgba(255, 255, 255, 0.35)";
    panel.style.borderRadius = "4px";
    panel.style.background = "rgba(0, 0, 0, 0.92)";
    panel.style.color = "#fff";
    panel.style.boxShadow = "0 4px 16px rgba(0, 0, 0, 0.4)";
    panel.style.pointerEvents = "auto";
    panel.style.zIndex = "40";

    const heading = document.createElement("div");
    heading.textContent = isDraft ? "New note" : "Edit note";
    heading.style.marginBottom = "0.5rem";
    heading.style.cursor = "grab";
    heading.style.touchAction = "none";
    heading.style.userSelect = "none";
    heading.addEventListener("pointerdown", (event) =>
      startEditorDrag(event, panel, heading)
    );
    panel.appendChild(heading);

    const editor = document.createElement("textarea");
    editor.value = isDraft ? note.text : state.editDraft?.text ?? note.text;
    editor.placeholder = "Note text…";
    editor.disabled = disabled;
    editor.rows = 6;
    editor.style.boxSizing = "border-box";
    editor.style.width = "100%";
    editor.style.minHeight = "120px";
    editor.style.resize = "vertical";
    editor.style.touchAction = "auto";
    panel.appendChild(editor);

    const footer = document.createElement("div");
    footer.style.display = "flex";
    footer.style.gap = "0.25rem";
    footer.style.marginTop = "0.5rem";
    panel.appendChild(footer);

    const saveButton = makeButton("Save", "btn btn-sm btn-primary", () => {
      if (isDraft) saveDraftNote(editor.value);
      else saveNoteEdit(note.id, editor.value);
    });
    saveButton.disabled = disabled;
    footer.appendChild(saveButton);

    const cancelButton = makeButton("Cancel", "btn btn-sm btn-secondary", cancelEdit);
    cancelButton.disabled = state.saving;
    footer.appendChild(cancelButton);

    if (!isDraft) {
      const deleteButton = makeButton("Delete", "btn btn-sm btn-danger", () =>
        deleteNote(note.id)
      );
      deleteButton.disabled = disabled;
      footer.appendChild(deleteButton);
    }

    editor.addEventListener("input", () => {
      if (isDraft) {
        state.draftNote = { ...state.draftNote, text: editor.value };
      } else if (state.editDraft) {
        state.editDraft = { ...state.editDraft, text: editor.value };
      }
    });

    editor.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.stopPropagation();
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelEdit();
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (isDraft) saveDraftNote(editor.value);
        else saveNoteEdit(note.id, editor.value);
      }
    });
    overlay.editorLayer.appendChild(panel);
    positionEditorPanel(panel, note);
    setTimeout(() => {
      if (!editor.disabled) editor.focus();
    }, 0);
  }

  function positionEditorPanel(panel, note) {
    if (!overlay) return;
    const layerRect = overlay.editorLayer.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (!layerRect.width || !layerRect.height || !panelRect.width || !panelRect.height) {
      return;
    }

    const gap = 8;
    const noteLeft = note.x * layerRect.width;
    const noteTop = note.y * layerRect.height;
    const noteRight = (note.x + note.w) * layerRect.width;
    const noteBottom = (note.y + note.h) * layerRect.height;
    const maxLeft = Math.max(0, layerRect.width - panelRect.width);
    const maxTop = Math.max(0, layerRect.height - panelRect.height);

    let left;
    let top;
    if (noteRight + gap + panelRect.width <= layerRect.width) {
      left = noteRight + gap;
      top = clamp(noteTop, 0, maxTop);
    } else if (noteLeft - gap - panelRect.width >= 0) {
      left = noteLeft - gap - panelRect.width;
      top = clamp(noteTop, 0, maxTop);
    } else if (noteBottom + gap + panelRect.height <= layerRect.height) {
      left = clamp(noteLeft, 0, maxLeft);
      top = noteBottom + gap;
    } else if (noteTop - gap - panelRect.height >= 0) {
      left = clamp(noteLeft, 0, maxLeft);
      top = noteTop - gap - panelRect.height;
    } else {
      left = clamp(noteRight + gap, 0, maxLeft);
      top = clamp(noteTop, 0, maxTop);
    }

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.transform = "none";
  }

  function renderFloatingNotes() {
    if (!overlay) return;
    visibleTooltips.clear();
    overlay.notesLayer.replaceChildren();
    for (const note of state.notes) {
      const displayedNote =
        state.editingNoteId === note.id && state.editDraft
          ? { ...note, ...state.editDraft }
          : note;
      overlay.notesLayer.appendChild(createFloatingNote(displayedNote));
    }
    if (state.draftNote) {
      overlay.notesLayer.appendChild(createFloatingNote(state.draftNote));
    }
    renderEditor();
    positionOverlay();
  }

  function ensureOverlay(target = findActiveTarget()) {
    if (!target) {
      removeOverlay();
      return;
    }
    const { container, image } = target;

    if (
      overlay &&
      overlay.image === image &&
      overlay.container === container &&
      document.getElementById(OVERLAY_ROOT_ID) === overlay.root
    ) {
      positionOverlay();
      return;
    }

    removeOverlay();
    const computed = window.getComputedStyle?.(container);
    if (!computed || computed.position === "static") {
      container.style.position = "relative";
    }

    const root = document.createElement("div");
    root.id = OVERLAY_ROOT_ID;
    root.style.position = "absolute";
    root.style.pointerEvents = "none";
    root.style.overflow = "visible";
    root.style.zIndex = "20";

    const notesLayer = document.createElement("div");
    notesLayer.style.position = "absolute";
    notesLayer.style.inset = "0";
    notesLayer.style.pointerEvents = "none";
    notesLayer.style.zIndex = "20";

    const editorLayer = document.createElement("div");
    editorLayer.style.position = "absolute";
    editorLayer.style.inset = "0";
    editorLayer.style.pointerEvents = "none";
    editorLayer.style.zIndex = "40";

    const status = document.createElement("div");
    status.id = STATUS_ID;
    status.style.display = "none";
    status.style.transition = `opacity ${STATUS_FADE_DURATION}ms ease`;
    status.style.position = "absolute";
    status.style.top = "0.5rem";
    status.style.left = "0.5rem";
    status.style.zIndex = "50";
    status.style.alignItems = "center";
    status.style.gap = "0.25rem";
    status.style.padding = "0.35rem";
    status.style.borderRadius = "0.25rem";
    status.style.background = "rgba(0, 0, 0, 0.85)";
    status.style.color = "#fff";
    status.style.pointerEvents = "auto";

    const statusText = document.createElement("span");
    status.appendChild(statusText);
    const reloadButton = makeButton("Reload latest", "btn btn-sm btn-secondary", () =>
      loadNotes(state.imageId, true)
    );
    reloadButton.style.display = "none";
    status.appendChild(reloadButton);

    const hint = document.createElement("div");
    hint.style.display = "none";
    hint.style.position = "absolute";
    hint.style.left = "0.5rem";
    hint.style.bottom = "0.5rem";
    hint.style.zIndex = "50";
    hint.style.padding = "0.2rem 0.4rem";
    hint.style.borderRadius = "0.25rem";
    hint.style.background = "rgba(0, 0, 0, 0.65)";
    hint.style.color = "#fff";
    hint.style.fontSize = "0.75rem";
    hint.style.pointerEvents = "none";

    const hintText = document.createElement("span");
    hintText.textContent = "Double-click image to add a note · Shift+C hides notes";
    hint.appendChild(hintText);

    const hintClose = document.createElement("button");
    hintClose.type = "button";
    hintClose.textContent = "×";
    hintClose.ariaLabel = "Dismiss hint";
    hintClose.style.marginLeft = "0.4rem";
    hintClose.style.padding = "0 0.2rem";
    hintClose.style.border = "none";
    hintClose.style.background = "transparent";
    hintClose.style.color = "inherit";
    hintClose.style.cursor = "pointer";
    hintClose.style.pointerEvents = "auto";
    hintClose.addEventListener("click", (event) => {
      event.stopPropagation?.();
      dismissHint();
    });
    hint.appendChild(hintClose);

    root.appendChild(notesLayer);
    root.appendChild(editorLayer);
    root.appendChild(status);
    root.appendChild(hint);
    container.appendChild(root);
    overlay = { root, image, container, notesLayer, editorLayer, status, statusText, reloadButton, hint, hintVisible: false, resizeObserver: null };

    if (window.ResizeObserver) {
      const resizeObserver = new window.ResizeObserver(() => {
        if (overlay?.root === root) positionOverlay();
      });
      resizeObserver.observe(image);
      resizeObserver.observe(container);
      overlay.resizeObserver = resizeObserver;
    }
    image.addEventListener("load", positionOverlay);
    image.addEventListener("dblclick", onImageDoubleClick);
    window.addEventListener?.("pointermove", updateHintFromPointer);
    window.addEventListener?.("blur", hideHint);
    window.addEventListener?.("resize", positionOverlay);
    window.addEventListener?.("scroll", positionVisibleTooltips, true);
    renderFloatingNotes();
  }

  function removeDragListeners() {
    if (!drag) return;
    document.removeEventListener("pointermove", drag.moveHandler);
    document.removeEventListener("pointerup", drag.endHandler);
    document.removeEventListener("pointercancel", drag.endHandler);
  }

  function removeEditorDragListeners() {
    if (!editorDrag) return;
    document.removeEventListener("pointermove", editorDrag.moveHandler);
    document.removeEventListener("pointerup", editorDrag.endHandler);
    document.removeEventListener("pointercancel", editorDrag.endHandler);
  }

  function cancelEditorDrag() {
    if (!editorDrag) return;
    removeEditorDragListeners();
    editorDrag.heading.style.cursor = "grab";
    editorDrag = null;
  }

  function onEditorDragMove(event) {
    if (
      !editorDrag ||
      (editorDrag.pointerId !== undefined && event.pointerId !== editorDrag.pointerId)
    ) {
      return;
    }
    const deltaX = event.clientX - editorDrag.startX;
    const deltaY = event.clientY - editorDrag.startY;
    if (!editorDrag.moved && Math.abs(deltaX) < 3 && Math.abs(deltaY) < 3) return;
    editorDrag.moved = true;
    event.preventDefault();

    const maxLeft = Math.max(0, editorDrag.layerWidth - editorDrag.panelWidth);
    const maxTop = Math.max(0, editorDrag.layerHeight - editorDrag.panelHeight);
    const left = clamp(editorDrag.startLeft + deltaX, 0, maxLeft);
    const top = clamp(editorDrag.startTop + deltaY, 0, maxTop);
    editorDrag.panel.style.left = `${left}px`;
    editorDrag.panel.style.top = `${top}px`;
    editorDrag.panel.style.transform = "none";
  }

  function endEditorDrag(event) {
    if (
      !editorDrag ||
      (editorDrag.pointerId !== undefined && event.pointerId !== editorDrag.pointerId)
    ) {
      return;
    }
    cancelEditorDrag();
  }

  function startEditorDrag(event, panel, heading) {
    if (
      editorDrag ||
      drag ||
      !overlay ||
      state.readOnly ||
      state.conflict ||
      state.saving ||
      state.loading ||
      (event.button !== undefined && event.button !== 0)
    ) {
      return;
    }
    const layerRect = overlay.editorLayer.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (
      !layerRect.width ||
      !layerRect.height ||
      !panelRect.width ||
      !panelRect.height
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation?.();
    editorDrag = {
      panel,
      heading,
      layerWidth: layerRect.width,
      layerHeight: layerRect.height,
      panelWidth: panelRect.width,
      panelHeight: panelRect.height,
      startLeft: panelRect.left - layerRect.left,
      startTop: panelRect.top - layerRect.top,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      moved: false,
      moveHandler: null,
      endHandler: null,
    };
    heading.style.cursor = "grabbing";
    editorDrag.moveHandler = onEditorDragMove;
    editorDrag.endHandler = endEditorDrag;
    document.addEventListener("pointermove", editorDrag.moveHandler);
    document.addEventListener("pointerup", editorDrag.endHandler);
    document.addEventListener("pointercancel", editorDrag.endHandler);
  }

  function removeOverlay() {
    hideVisibleTooltips();
    cancelEditorDrag();
    removeDragListeners();
    drag = null;
    clearStatusFade();
    if (!overlay) return;
    overlay.resizeObserver?.disconnect();
    overlay.image.removeEventListener("load", positionOverlay);
    overlay.image.removeEventListener("dblclick", onImageDoubleClick);
    window.removeEventListener?.("pointermove", updateHintFromPointer);
    window.removeEventListener?.("blur", hideHint);
    window.removeEventListener?.("resize", positionOverlay);
    window.removeEventListener?.("scroll", positionVisibleTooltips, true);
    overlay.root.remove();
    overlay = null;
    lastPointer = null;
  }

  function onImageDoubleClick(event) {
    if (
      !overlay ||
      state.readOnly ||
      state.conflict ||
      state.saving ||
      state.loading ||
      state.editingNoteId ||
      state.draftNote
    ) {
      return;
    }
    event.preventDefault();
    const rect = overlay.root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const width = 0.16;
    const height = 0.1;
    const x = clamp((event.clientX - rect.left) / rect.width, 0, 1 - width);
    const y = clamp((event.clientY - rect.top) / rect.height, 0, 1 - height);
    state.draftNote = normalizeNote(
      { id: createNoteId(), text: "", x, y, width, height },
      state.notes.length
    );
    setStatus("Enter note text");
    renderFloatingNotes();
  }

  function onDragMove(event) {
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== drag.pointerId)) {
      return;
    }
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(deltaX) < 3 && Math.abs(deltaY) < 3) return;
    drag.moved = true;
    event.preventDefault();
    const note = drag.notes.find((item) => item.id === drag.noteId);
    if (!note) return;

    const dx = deltaX / drag.rect.width;
    const dy = deltaY / drag.rect.height;
    if (drag.mode === "move") {
      note.x = roundCoordinate(clamp(drag.start.x + dx, 0, 1 - note.width));
      note.y = roundCoordinate(clamp(drag.start.y + dy, 0, 1 - note.height));
    } else {
      note.width = roundCoordinate(clamp(drag.start.width + dx, MIN_NOTE_WIDTH, 1 - drag.start.x));
      note.height = roundCoordinate(clamp(drag.start.height + dy, MIN_NOTE_HEIGHT, 1 - drag.start.y));
    }
    if (drag.editing) state.editDraft = { ...note };
    if (drag.isDraft) state.draftNote = { ...note };
    setNoteBoxPosition(drag.box, note);
  }

  function endDrag(event) {
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== drag.pointerId)) {
      return;
    }
    const current = drag;
    removeDragListeners();
    drag = null;
    current.box.style.cursor = "grab";

    if (event.type === "pointercancel") {
      renderFloatingNotes();
      return;
    }

    if (current.moved) suppressClickUntil = Date.now() + 300;
    if (current.editing || current.isDraft) return;

    const changed = current.notes.some((note, index) => {
      const original = current.originalNotes[index];
      return (
        note.x !== original.x ||
        note.y !== original.y ||
        note.width !== original.width ||
        note.height !== original.height
      );
    });
    if (!changed) return;

    saveNotes(state.imageId, current.notes).finally(() => renderFloatingNotes());
  }

  function startDrag(event, note, box, mode) {
    if (
      drag ||
      editorDrag ||
      !overlay ||
      state.readOnly ||
      state.conflict ||
      state.saving ||
      state.loading ||
      (state.editingNoteId && state.editingNoteId !== note.id) ||
      (state.draftNote && state.draftNote.id !== note.id)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation?.();
    const rect = overlay.root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    let originalNotes;
    let notes;
    let editing = false;
    let isDraft = false;
    if (state.draftNote?.id === note.id) {
      originalNotes = [{ ...state.draftNote }];
      notes = [{ ...state.draftNote }];
      isDraft = true;
    } else if (state.editingNoteId === note.id && state.editDraft) {
      originalNotes = [{ ...state.editDraft }];
      notes = [{ ...state.editDraft }];
      editing = true;
    } else {
      if (state.editingNoteId || state.draftNote) return;
      originalNotes = state.notes.map((item) => ({ ...item }));
      notes = state.notes.map((item) => ({ ...item }));
    }

    const current = notes.find((item) => item.id === note.id);
    if (!current) return;
    box.style.cursor = "grabbing";

    drag = {
      noteId: note.id,
      mode,
      box,
      rect,
      notes,
      originalNotes,
      editing,
      isDraft,
      start: { ...current },
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      moved: false,
      moveHandler: null,
      endHandler: null,
    };
    drag.moveHandler = onDragMove;
    drag.endHandler = endDrag;
    document.addEventListener("pointermove", drag.moveHandler);
    document.addEventListener("pointerup", drag.endHandler);
    document.addEventListener("pointercancel", drag.endHandler);
  }

  function toggleOverlay() {
    state.overlayVisible = !state.overlayVisible;
    if (overlay) {
      overlay.root.style.display = state.overlayVisible ? "block" : "none";
      positionOverlay();
    }
  }

  function handleKeyboard(event) {
    if (
      !overlay ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.key?.toLowerCase() !== "c"
    ) {
      return;
    }
    const target = event.target;
    if (
      target &&
      (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
        target.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
    toggleOverlay();
  }

  const extraOverlays = new Map();

  function removeExtraOverlays(keepIds = new Set()) {
    for (const [id, entry] of extraOverlays.entries()) {
      if (!keepIds.has(id)) {
        entry.root.remove();
        extraOverlays.delete(id);
      }
    }
  }

  function positionExtraOverlay(entry) {
    const imgRect = entry.image.getBoundingClientRect();
    const containerRect = entry.container.getBoundingClientRect();
    if (!imgRect.width || !imgRect.height) return;
    entry.root.style.left = `${imgRect.left - containerRect.left}px`;
    entry.root.style.top = `${imgRect.top - containerRect.top}px`;
    entry.root.style.width = `${imgRect.width}px`;
    entry.root.style.height = `${imgRect.height}px`;
  }

  async function loadExtraOverlayNotes(entry) {
    try {
      const { notes } = await fetchNotes(entry.imageId);
      if (extraOverlays.get(entry.imageId) !== entry) return;
      entry.notesLayer.replaceChildren();
      for (const note of notes) {
        entry.notesLayer.appendChild(createFloatingNote(note));
      }
      positionExtraOverlay(entry);
    } catch (error) {
      console.error("BooruNotes extra overlay load failed", error);
    }
  }

  function syncExtraOverlays(extraTargets) {
    const keepIds = new Set(extraTargets.map((t) => t.imageId));
    removeExtraOverlays(keepIds);
    for (const target of extraTargets) {
      const existing = extraOverlays.get(target.imageId);
      if (existing) {
        const containerChanged = existing.container !== target.container;
        const isConnected =
          typeof existing.root.isConnected === "boolean"
            ? existing.root.isConnected
            : existing.root.parentElement === target.container;
        existing.image = target.image;
        existing.container = target.container;
        const computed = window.getComputedStyle?.(target.container);
        if (!computed || computed.position === "static") {
          target.container.style.position = "relative";
        }
        if (containerChanged || !isConnected) {
          existing.root.remove();
          target.container.appendChild(existing.root);
        }
        positionExtraOverlay(existing);
        continue;
      }
      const root = document.createElement("div");
      root.className = "booru-notes-overlay";
      root.style.position = "absolute";
      root.style.pointerEvents = "none";
      root.style.zIndex = "20";
      root.style.overflow = "visible";

      const notesLayer = document.createElement("div");
      notesLayer.className = "booru-notes-layer";
      notesLayer.style.position = "relative";
      notesLayer.style.width = "100%";
      notesLayer.style.height = "100%";
      root.appendChild(notesLayer);

      if (
        typeof getComputedStyle === "function" &&
        getComputedStyle(target.container).position === "static"
      ) {
        target.container.style.position = "relative";
      }
      target.container.appendChild(root);
      const entry = {
        imageId: target.imageId,
        image: target.image,
        container: target.container,
        root,
        notesLayer,
      };
      extraOverlays.set(target.imageId, entry);
      positionExtraOverlay(entry);
      loadExtraOverlayNotes(entry);
    }
  }

  function resetPrimaryState() {
    state.imageId = null;
    state.notes = [];
    state.raw = "";
    state.loading = false;
    state.saving = false;
    state.readOnly = false;
    state.conflict = false;
    state.editingNoteId = null;
    state.editDraft = null;
    state.draftNote = null;
    state.loadRequested = false;
  }

  function removeControl() {
    removeExtraOverlays();
    removeOverlay();
    resetPrimaryState();
  }

  function update() {
    const targets = findActiveTargets();
    const target = targets[0] ?? null;
    if (!target) {
      removeControl();
      return;
    }
    const { imageId } = target;

    if (state.imageId !== imageId) {
      // Keep secondary overlays alive while the primary page changes in scroll mode.
      removeOverlay();
      resetPrimaryState();
      state.imageId = imageId;
    }
    ensureOverlay(target);
    if (overlay && !state.loadRequested && !state.loading && !state.saving) {
      state.loadRequested = true;
      loadNotes(imageId);
    }
    syncExtraOverlays(targets.slice(1));
  }

  let updatePending = false;
  function scheduleUpdate() {
    if (updatePending) return;
    updatePending = true;
    requestAnimationFrame(() => {
      updatePending = false;
      update();
    });
  }

  function isBooruNotesNode(node) {
    let current = node;
    while (current) {
      if (
        current.id === OVERLAY_ROOT_ID ||
        current.id === STATUS_ID ||
        current.classList?.contains("booru-notes-overlay") ||
        (typeof current.className === "string" &&
          current.className.split(/\s+/).includes("booru-notes-overlay"))
      ) {
        return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  function isBooruNotesMutation(mutation) {
    if (isBooruNotesNode(mutation.target)) return true;
    for (const node of mutation.addedNodes ?? []) {
      if (isBooruNotesNode(node)) return true;
    }
    for (const node of mutation.removedNodes ?? []) {
      if (isBooruNotesNode(node)) return true;
    }
    return false;
  }

  document.addEventListener("keydown", handleKeyboard);
  document.addEventListener("transitionend", scheduleUpdate, true);
  document.addEventListener("load", scheduleUpdate, true);
  window.addEventListener?.("scroll", scheduleUpdate, true);
  const observer = new MutationObserver((mutations) => {
    if (mutations.every(isBooruNotesMutation)) return;
    scheduleUpdate();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "src"],
  });
  update();
})();
