(async function () {
  "use strict";

  if (window.stashUnwindPluginLoaded) {
    console.log("Unwind Plugin is already loaded");
    return;
  }
  window.stashUnwindPluginLoaded = true;
  console.log("Unwind Plugin started");

  const PLUGIN_ID = "Unwind";
  const MAX_SECTIONS = 12;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const MONTHS_SHORT = MONTHS.map((month) => month.slice(0, 3));
  const DEFAULT_SETTINGS = { ignoredTags: [], ignoredPerformers: [], ignoredGenders: [] };

  let settings = { ...DEFAULT_SETTINGS };
  let libraryPromise = null;
  let currentStats = null;
  let currentYear = null;

  const UNWIND_ITEMS_QUERY = `
    query UnwindItems {
      findScenes(filter: {per_page: -1}) {
        scenes {
          __typename id title date created_at rating100 o_history play_history
          files { duration }
          performers { id name image_path gender }
          tags { id name image_path }
          studio { id name image_path }
          paths { screenshot preview }
        }
      }
      findImages(filter: {per_page: -1}) {
        images {
          __typename id title date created_at rating100
          performers { id name image_path gender }
          tags { id name image_path }
          studio { id name image_path }
          paths { thumbnail preview image }
        }
      }
    }
  `;

  // =================
  // Small utilities
  // =================

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function htmlContent(value) {
    return { __unwindHtml: value };
  }

  function renderContent(value) {
    if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "__unwindHtml")) {
      return value.__unwindHtml;
    }
    return escapeHtml(value ?? "");
  }

  function cssUrl(value) {
    return String(value ?? "").replace(/['"\\]/g, (character) =>
      character === "'" ? "%27" : character === '"' ? "%22" : "%5C");
  }

  function imageStyle(url) {
    return url ? `background-image:url('${cssUrl(url)}');` : "";
  }

  function asArray(value) { return Array.isArray(value) ? value : []; }

  function uniqueBy(items, getter) {
    const result = new Map();
    items.forEach((item) => {
      const key = getter(item);
      if (key !== undefined && key !== null && !result.has(key)) result.set(key, item);
    });
    return Array.from(result.values());
  }

  function sum(values) { return values.reduce((total, value) => total + value, 0); }
  function clamp(value, min = 0, max = 1) { return Math.min(max, Math.max(min, value)); }
  function pct(value) { return `${Math.round(clamp(value) * 100)}%`; }

  function formatNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value ?? "");
    const rounded = Number(number.toFixed(2));
    return String(Object.is(rounded, -0) ? 0 : rounded);
  }

  function dateYear(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.getFullYear();
  }

  function dateKey(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Unknown date";
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  function formatShortDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Unknown";
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "Unknown";
    if (seconds < 60) return `${Math.round(seconds)}s`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.round(seconds % 60);
    if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
    return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
  }

  function itemImage(item) {
    return item?.paths?.screenshot || item?.paths?.thumbnail || item?.paths?.image || null;
  }
  function itemPreview(item) { return item?.paths?.preview || null; }
  function itemDuration(item) {
    const duration = asArray(item?.files)[0]?.duration;
    return typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : null;
  }
  function itemType(item) { return item?.__typename === "Image" ? "Image" : "Scene"; }
  function itemUrl(item) { return itemType(item) === "Image" ? `/images/${item.id}` : `/scenes/${item.id}`; }
  function entityUrl(type, id) { return `/${type}/${id}`; }
  function titleOf(item) { return item?.title || `${itemType(item)} #${item?.id || "unknown"}`; }

  function normalizedList(value) {
    const values = Array.isArray(value) ? value : String(value || "").split(",");
    return values.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean);
  }

  function itemMatchesList(item, field, list) {
    if (list.length === 0) return false;
    return asArray(item?.[field]).some((entry) => {
      const id = String(entry.id || "").toLowerCase();
      const name = String(entry.name || "").toLowerCase();
      const gender = String(entry.gender || "").toLowerCase();
      return list.some((wanted) => field === "performers"
        ? wanted === id || wanted === name || wanted === gender
        : wanted === id || wanted === name);
    });
  }

  function itemAllowed(item) {
    // Filters are media-level: ignoring a tag or gender hides carrying media.
    return !(itemMatchesList(item, "tags", settings.ignoredTags) ||
      itemMatchesList(item, "performers", settings.ignoredPerformers) ||
      itemMatchesList(item, "performers", settings.ignoredGenders));
  }

  function eventsForYear(items, year, field) {
    const events = [];
    items.forEach((item) => {
      asArray(item[field]).forEach((eventDate) => {
        if (dateYear(eventDate) === Number(year)) {
          events.push({ item, event: eventDate, type: field === "o_history" ? "o" : "play" });
        }
      });
    });
    return events.sort((a, b) => new Date(a.event) - new Date(b.event));
  }

  function countBy(events, getter) {
    const counts = new Map();
    events.forEach((event) => {
      const key = getter(event.item);
      if (key !== undefined && key !== null) counts.set(key, (counts.get(key) || 0) + 1);
    });
    return counts;
  }

  function topEntries(counts, limit = 5) {
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, limit);
  }

  function seedableRandom(seed) {
    const value = Math.sin(seed) * 10000;
    return value - Math.floor(value);
  }

  // =================
  // Data calculations
  // =================

  function calculateGeneralStats(stats, oEvents, scenes, images, year) {
    const newScenes = scenes.filter((scene) => dateYear(scene.created_at) === year);
    const newImages = images.filter((image) => dateYear(image.created_at) === year);
    const yearItems = uniqueBy(oEvents.filter((event) => itemImage(event.item)),
      (event) => `${itemType(event.item)}-${event.item.id}`).map((event) => event.item);
    const randomIndex = yearItems.length ? Math.floor(seedableRandom(year) * yearItems.length) : 0;
    stats.newScenes = newScenes.length;
    stats.newScenesImage = newScenes[0] ? itemImage(newScenes[0]) : null;
    stats.newImages = newImages.length;
    stats.newImagesImage = newImages[0] ? itemImage(newImages[0]) : null;
    stats.totalOCounts = oEvents.length;
    stats.totalOCountsImage = yearItems[randomIndex] ? itemImage(yearItems[randomIndex]) : null;
    const counts = countBy(oEvents, (item) => item.id);
    const top = topEntries(counts, 1)[0];
    const topItem = top ? oEvents.find((event) => event.item.id === top[0])?.item : null;
    stats.topOScene = topItem ? { ...topItem, count: top[1], image_path: itemImage(topItem) } : null;
    stats.newScenesItems = newScenes;
    stats.newImagesItems = newImages;
  }

  function entityMap(events, field) {
    const entities = new Map();
    events.forEach((event) => {
      asArray(event.item[field]).forEach((entity) => {
        if (!entities.has(entity.id)) {
          entities.set(entity.id, { ...entity, count: 0, items: new Set() });
        }
        const entry = entities.get(entity.id);
        entry.count++;
        entry.items.add(`${itemType(event.item)}-${event.item.id}`);
      });
    });
    return entities;
  }

  function calculateTopEntities(stats, oEvents, playEvents) {
    const useOCounts = oEvents.length > 0;
    const events = useOCounts ? oEvents : playEvents;
    const performers = entityMap(events, "performers");
    stats.topPerformers = Array.from(performers.values())
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5)
      .map((performer) => ({ ...performer, items: undefined, itemCount: performer.items.size }));

    const media = new Map();
    events.forEach((event) => {
      const key = `${itemType(event.item)}-${event.item.id}`;
      if (!media.has(key)) media.set(key, { item: event.item, count: 0, o_count: 0, play_count: 0 });
      const entry = media.get(key);
      entry.count++;
      if (event.type === "o") entry.o_count++;
      if (event.type === "play") entry.play_count++;
    });
    if (useOCounts) {
      playEvents.forEach((event) => {
        const key = `${itemType(event.item)}-${event.item.id}`;
        if (media.has(key)) media.get(key).play_count++;
      });
    }
    stats.topMedia = Array.from(media.values())
      .sort((a, b) => b.count - a.count || titleOf(a.item).localeCompare(titleOf(b.item))).slice(0, 5)
      .map((entry) => ({ ...entry.item, count: entry.count, o_count: entry.o_count,
        play_count: entry.play_count, image_path: itemImage(entry.item) }));
    stats.activityMetric = useOCounts ? "Big Os" : "Plays";
  }

  function buildDelta(current, previous) {
    const delta = current - previous;
    return { current, previous, delta, pct: previous > 0 ? Math.round((delta / previous) * 100) : null };
  }

  function findRiser(currentEvents, previousEvents, field, direction = "up") {
    const current = entityMap(currentEvents, field);
    const previous = entityMap(previousEvents, field);
    const ids = new Set([...current.keys(), ...previous.keys()]);
    let best = null;
    ids.forEach((id) => {
      const currentEntry = current.get(id);
      const previousEntry = previous.get(id);
      const currentCount = currentEntry?.count || 0;
      const previousCount = previousEntry?.count || 0;
      const diff = currentCount - previousCount;
      if (direction === "up" ? diff <= 0 : diff >= 0) return;
      const entity = currentEntry || previousEntry;
      const candidate = { id, name: entity.name, image_path: entity.image_path || null,
        current: currentCount, previous: previousCount, diff: Math.abs(diff) };
      if (!best || candidate.diff > best.diff ||
        (candidate.diff === best.diff && candidate.current > best.current)) best = candidate;
    });
    return best;
  }

  function calculateYearOverYear(stats, scenes, oEvents, playEvents, previousOEvents, previousPlayEvents, year) {
    const previousYear = year - 1;
    if (!oEvents.length && !playEvents.length && !previousOEvents.length && !previousPlayEvents.length) {
      stats.yearOverYear = null;
      return;
    }
    const currentNewScenes = scenes.filter((scene) => dateYear(scene.created_at) === year).length;
    const previousNewScenes = scenes.filter((scene) => dateYear(scene.created_at) === previousYear).length;
    const currentPerformers = entityMap(oEvents.length ? oEvents : playEvents, "performers");
    const previousPerformers = entityMap(previousOEvents.length ? previousOEvents : previousPlayEvents, "performers");
    const averageRating = (events) => {
      const rated = events.filter((event) => Number.isFinite(event.item.rating100) && event.item.rating100 > 0);
      return rated.length ? sum(rated.map((event) => event.item.rating100)) / rated.length : null;
    };
    const currentRating = averageRating(oEvents.length ? oEvents : playEvents);
    const previousRating = averageRating(previousOEvents.length ? previousOEvents : previousPlayEvents);
    stats.yearOverYear = {
      previousYear,
      oCounts: buildDelta(oEvents.length, previousOEvents.length),
      plays: buildDelta(playEvents.length, previousPlayEvents.length),
      newScenes: buildDelta(currentNewScenes, previousNewScenes),
      performers: buildDelta(currentPerformers.size, previousPerformers.size),
      averageRating: currentRating !== null && previousRating !== null
        ? buildDelta(Math.round(currentRating * 10) / 10, Math.round(previousRating * 10) / 10) : null,
      // Rises/falls are changes in year-over-year O-count attribution.
      risingPerformer: findRiser(oEvents, previousOEvents, "performers", "up"),
      risingTag: findRiser(oEvents, previousOEvents, "tags", "up"),
      fallingTag: findRiser(oEvents, previousOEvents, "tags", "down"),
    };
  }

  function calculateMonthlyMomentum(stats, oEvents, playEvents) {
    const monthlyOCounts = Array(12).fill(0);
    const monthlyPlays = Array(12).fill(0);
    const activeWeeks = new Set();
    const record = (event, target) => {
      const date = new Date(event.event);
      if (Number.isNaN(date.getTime())) return;
      target[date.getMonth()]++;
      const start = new Date(date.getFullYear(), 0, 1);
      const day = Math.floor((date - start) / MS_PER_DAY);
      activeWeeks.add(Math.floor(Math.max(0, day) / 7));
    };
    oEvents.forEach((event) => record(event, monthlyOCounts));
    playEvents.forEach((event) => record(event, monthlyPlays));
    let busiestIndex = -1;
    for (let index = 0; index < 12; index++) {
      if (monthlyOCounts[index] + monthlyPlays[index] === 0) continue;
      if (busiestIndex === -1 || monthlyOCounts[index] + monthlyPlays[index] >
        monthlyOCounts[busiestIndex] + monthlyPlays[busiestIndex]) busiestIndex = index;
    }
    stats.monthlyMomentum = {
      monthlyOCounts, monthlyPlays, activeWeeks: activeWeeks.size,
      busiestMonth: busiestIndex >= 0 ? { name: MONTHS[busiestIndex],
        oCounts: monthlyOCounts[busiestIndex], plays: monthlyPlays[busiestIndex] } : null,
      avgOsPerActiveWeek: activeWeeks.size ? oEvents.length / activeWeeks.size : 0,
      avgPlaysPerActiveWeek: activeWeeks.size ? playEvents.length / activeWeeks.size : 0,
    };
  }

  function calculateLibraryAgeSplit(stats, oEvents, playEvents, year) {
    const useOCounts = oEvents.length > 0;
    const events = useOCounts ? oEvents : playEvents;
    if (!events.length) { stats.libraryAgeSplit = null; return; }
    const groups = { current: new Map(), older: new Map() };
    events.forEach((event) => {
      const created = new Date(event.item.created_at);
      if (Number.isNaN(created.getTime())) return;
      const group = created.getFullYear() === year ? groups.current : groups.older;
      const key = `${itemType(event.item)}-${event.item.id}`;
      if (!group.has(key)) group.set(key, { item: event.item, count: 0 });
      group.get(key).count++;
    });
    const simplify = (map) => Array.from(map.values())
      .map((entry) => ({ ...entry.item, count: entry.count, image_path: itemImage(entry.item) }))
      .sort((a, b) => b.count - a.count);
    const current = simplify(groups.current);
    const older = simplify(groups.older);
    const currentCount = sum(current.map((entry) => entry.count));
    const olderCount = sum(older.map((entry) => entry.count));
    const total = currentCount + olderCount;
    if (!total) { stats.libraryAgeSplit = null; return; }
    stats.libraryAgeSplit = {
      metricLabel: useOCounts ? "Big Os" : "Plays", newCount: currentCount, backCount: olderCount,
      newPct: Math.round((currentCount / total) * 100), backPct: Math.round((olderCount / total) * 100),
      newItems: current.slice(0, 3), oldItems: older.slice(0, 3),
    };
  }

  function calculateReleaseEra(stats, oEvents, playEvents) {
    const useOCounts = oEvents.length > 0;
    const events = useOCounts ? oEvents : playEvents;
    if (!events.length) { stats.releaseEra = null; return; }
    const years = new Map();
    let missingCount = 0;
    events.forEach((event) => {
      const match = typeof event.item.date === "string" ? event.item.date.match(/^\s*(\d{4})/) : null;
      const releaseYear = match ? Number.parseInt(match[1], 10) : null;
      if (!releaseYear || releaseYear < 1900 || releaseYear > 2200) { missingCount++; return; }
      if (!years.has(releaseYear)) years.set(releaseYear, { count: 0, items: new Map() });
      const entry = years.get(releaseYear);
      entry.count++;
      entry.items.set(`${itemType(event.item)}-${event.item.id}`, event.item);
    });
    if (!years.size) { stats.releaseEra = null; return; }
    const counts = Array.from(years.entries()).map(([year, entry]) => ({ year, count: entry.count,
      items: Array.from(entry.items.values()).map((item) => ({ ...item, image_path: itemImage(item) })) }));
    counts.sort((a, b) => a.year - b.year);
    const top = [...counts].sort((a, b) => b.count - a.count || b.year - a.year)[0];
    let chartCounts = counts;
    if (counts.length > 16) {
      const recent = counts.slice(-15);
      const earlier = counts.slice(0, -15);
      chartCounts = [{ year: `≤${recent[0].year - 1}`, count: sum(earlier.map((entry) => entry.count)), items: [] }, ...recent];
    }
    stats.releaseEra = {
      metricLabel: useOCounts ? "Big Os" : "Plays", labels: chartCounts.map((entry) => String(entry.year)),
      data: chartCounts.map((entry) => entry.count), years: counts, topYear: top.year, topCount: top.count,
      topPct: Math.round((top.count / sum(counts.map((entry) => entry.count))) * 100),
      topItems: top.items.slice(0, 4), missingCount,
    };
  }

  function calculateStreaks(stats, oEvents, year) {
    const byDay = new Map();
    oEvents.forEach((event) => {
      const key = dateKey(event.event);
      if (!key) return;
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(event);
    });
    const start = new Date(year, 0, 1);
    const end = new Date(year, 11, 31);
    let bestStreak = { length: 0, start: null, end: null, events: [] };
    let bestDrySpell = { length: 0, start: null, end: null };
    let streakStart = null;
    let streakDays = 0;
    let streakEvents = [];
    let dryStart = null;
    const finishStreak = (streakEnd) => {
      if (streakStart && streakDays > bestStreak.length) bestStreak = {
        length: streakDays, start: streakStart, end: dateKey(streakEnd), events: streakEvents };
    };
    const finishDrySpell = (dryEnd) => {
      if (dryStart) {
        const length = Math.round((dryEnd - dryStart) / MS_PER_DAY) + 1;
        if (length > bestDrySpell.length) bestDrySpell = { length, start: dateKey(dryStart), end: dateKey(dryEnd) };
      }
    };
    for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
      const key = dateKey(date);
      const events = byDay.get(key) || [];
      if (events.length) {
        if (!streakStart) {
          streakStart = key;
          streakDays = 0;
        }
        streakDays++;
        streakEvents.push(...events);
        if (dryStart) { finishDrySpell(new Date(date.getTime() - MS_PER_DAY)); dryStart = null; }
      } else {
        if (streakStart) {
          finishStreak(new Date(date.getTime() - MS_PER_DAY));
          streakStart = null;
          streakDays = 0;
          streakEvents = [];
        }
        if (!dryStart) dryStart = new Date(date);
      }
    }
    finishStreak(end);
    finishDrySpell(end);
    stats.longestStreak = bestStreak;
    stats.longestDrySpell = bestDrySpell;
  }

  function calculateTagStats(stats, scenes, images, oEvents, previousOEvents, year) {
    if (!oEvents.length) { stats.topTags = []; stats.top3Tags = []; return; }
    const contributing = uniqueBy(oEvents, (event) => `${itemType(event.item)}-${event.item.id}`);
    const contributingIds = new Set(contributing.map((event) => `${itemType(event.item)}-${event.item.id}`));
    const outside = [...scenes, ...images].filter((item) =>
      !contributingIds.has(`${itemType(item)}-${item.id}`));
    const tags = new Map();
    const ensureTag = (tag) => {
      if (!tags.has(tag.id)) tags.set(tag.id, { id: tag.id, name: tag.name, image_path: tag.image_path || null,
        rawOCount: 0, byMonth: Array(12).fill(0), contributingItems: new Set(), outsideItems: new Set(),
        previousCount: 0, representativeImage: null });
      return tags.get(tag.id);
    };
    oEvents.forEach((event) => asArray(event.item.tags).forEach((tag) => {
      const entry = ensureTag(tag);
      entry.rawOCount++;
      entry.byMonth[new Date(event.event).getMonth()]++;
      entry.contributingItems.add(`${itemType(event.item)}-${event.item.id}`);
      if (!entry.representativeImage && itemImage(event.item)) entry.representativeImage = itemImage(event.item);
    }));
    previousOEvents.forEach((event) => asArray(event.item.tags).forEach((tag) => {
      if (tags.has(tag.id)) tags.get(tag.id).previousCount++;
    }));
    outside.forEach((item) => asArray(item.tags).forEach((tag) => {
      if (tags.has(tag.id)) tags.get(tag.id).outsideItems.add(`${itemType(item)}-${item.id}`);
    }));
    const outsideCount = outside.length;
    const result = Array.from(tags.values()).map((entry) => {
      const outsideTagCount = entry.outsideItems.size;
      // Add-one smoothing and a floor prevent rare tags from dominating.
      const outsidePrevalence = (outsideTagCount + 1) / (outsideCount + 2);
      const weight = 1 / (outsidePrevalence + 0.05);
      return { ...entry, contributingItems: entry.contributingItems.size, outsideItems: outsideTagCount,
        outsidePrevalence, weight, weightedScore: entry.rawOCount * weight,
        image_path: entry.image_path || entry.representativeImage,
        isNew: entry.previousCount === 0 && outsideTagCount === 0 };
    });
    result.sort((a, b) => b.weightedScore - a.weightedScore || b.rawOCount - a.rawOCount || a.name.localeCompare(b.name));
    stats.topTags = result.slice(0, 5);
    stats.top3Tags = result.slice(0, 3);
    stats.tagNote = `Associated with ${year} activity; tags are not summed because media can have several tags.`;
  }

  function calculateSessions(stats, playEvents, oEvents) {
    const source = playEvents.length ? playEvents : oEvents;
    const sorted = [...source].sort((a, b) => new Date(a.event) - new Date(b.event));
    const sessions = [];
    let session = [];
    sorted.forEach((event) => {
      const time = new Date(event.event).getTime();
      if (session.length && time - new Date(session[session.length - 1].event).getTime() > 2 * 60 * 60 * 1000) {
        if (session.length) sessions.push(session);
        session = [];
      }
      session.push(event);
    });
    if (session.length) sessions.push(session);
    const durations = [];
    sessions.forEach((events) => {
      if (events.length < 2) return;
      const start = new Date(events[0].event).getTime();
      const end = new Date(events[events.length - 1].event).getTime();
      if (end > start) durations.push((end - start) / 1000);
    });
    stats.sessionDurations = durations;
    const starterCounts = new Map();
    const enderCounts = new Map();
    const addPerformer = (map, performer) => {
      if (!map.has(performer.id)) map.set(performer.id, { ...performer, count: 0 });
      map.get(performer.id).count++;
    };
    sessions.forEach((events) => {
      const sceneEvents = uniqueBy(events, (event) => event.item.id);
      if (sceneEvents.length < 2) return;
      asArray(sceneEvents[0].item.performers).forEach((performer) => addPerformer(starterCounts, performer));
      asArray(sceneEvents[sceneEvents.length - 1].item.performers).forEach((performer) => addPerformer(enderCounts, performer));
    });
    const simplify = (map) => Array.from(map.values())
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5);
    stats.sessionStarters = simplify(starterCounts);
    stats.sessionEnders = simplify(enderCounts);
  }

  function calculateSleeperHits(stats, scenes, year) {
    const threshold = 365 * MS_PER_DAY;
    stats.sleeperHits = scenes.map((scene) => {
      const history = asArray(scene.o_history).map((value) => new Date(value).getTime()).filter(Number.isFinite).sort((a, b) => a - b);
      const created = new Date(scene.created_at).getTime();
      if (!history.length || !Number.isFinite(created)) return null;
      const first = history[0];
      if (new Date(first).getFullYear() !== year || first - created < threshold) return null;
      return { ...scene, firstOAt: first, ageDays: Math.floor((first - created) / MS_PER_DAY), image_path: itemImage(scene) };
    }).filter(Boolean).sort((a, b) => b.ageDays - a.ageDays).slice(0, 5);
  }

  function calculateDeepCuts(stats, scenes, images, oEvents) {
    const libraryCounts = { tags: new Map(), performers: new Map() };
    [...scenes, ...images].forEach((item) => {
      ["tags", "performers"].forEach((field) => asArray(item[field]).forEach((entity) => {
        libraryCounts[field].set(entity.id, (libraryCounts[field].get(entity.id) || 0) + 1);
      }));
    });
    const candidates = new Map();
    oEvents.forEach((event) => {
      ["tags", "performers"].forEach((field) => asArray(event.item[field]).forEach((entity) => {
        const key = `${field}-${entity.id}`;
        if (!candidates.has(key)) candidates.set(key, { ...entity,
          kind: field === "tags" ? "tag" : "performer", oCount: 0, bestItem: null, bestItemCount: 0, itemCounts: new Map() });
        const entry = candidates.get(key);
        entry.oCount++;
        const itemKey = `${itemType(event.item)}-${event.item.id}`;
        entry.itemCounts.set(itemKey, (entry.itemCounts.get(itemKey) || 0) + 1);
        const itemCount = entry.itemCounts.get(itemKey);
        if (itemCount > entry.bestItemCount) {
          entry.bestItemCount = itemCount;
          entry.bestItem = { ...event.item, image_path: itemImage(event.item) };
        }
      }));
    });
    const ranked = Array.from(candidates.values()).map((entry) => ({ ...entry,
      libraryCount: libraryCounts[entry.kind === "tag" ? "tags" : "performers"].get(entry.id) || 0,
      itemCounts: undefined })).sort((a, b) => a.libraryCount - b.libraryCount ||
        b.bestItemCount - a.bestItemCount || b.oCount - a.oCount);
    stats.deepCuts = ["tag", "performer"]
      .map((kind) => ranked.find((entry) => entry.kind === kind))
      .filter(Boolean);
  }

  function calculateGuiltyPleasures(stats, oEvents) {
    const byScene = new Map();
    oEvents.forEach((event) => {
      if (!byScene.has(event.item.id)) byScene.set(event.item.id, { item: event.item, count: 0 });
      byScene.get(event.item.id).count++;
    });
    stats.guiltyPleasures = Array.from(byScene.values())
      .filter((entry) => { const rating = entry.item.rating100;
        return entry.count >= 2 && Number.isFinite(rating) && rating > 0 && rating <= 40; })
      .sort((a, b) => b.count - a.count || a.item.rating100 - b.item.rating100).slice(0, 5)
      .map((entry) => ({ ...entry.item, count: entry.count, image_path: itemImage(entry.item) }));
  }

  function calculateStudios(stats, oEvents) {
    const studios = new Map();
    oEvents.forEach((event) => {
      const studio = event.item.studio;
      if (!studio) return;
      if (!studios.has(studio.id)) studios.set(studio.id, { ...studio, count: 0, scenes: new Set() });
      const entry = studios.get(studio.id);
      entry.count++;
      entry.scenes.add(event.item.id);
    });
    stats.topStudios = Array.from(studios.values())
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5)
      .map((studio) => ({ ...studio, sceneCount: studio.scenes.size, scenes: undefined }));
  }

  function profileCandidate(name, eligible, strength, reason, stats) {
    return { name, eligible, score: eligible ? 100 + strength : strength / 10, reason, stats };
  }

  function calculateStashProfile(stats, scenes, images, oEvents, playEvents, newScenes, newImages, year) {
    const useOCounts = oEvents.length > 0;
    const events = useOCounts ? oEvents : playEvents;
    if (!events.length && !newScenes.length && !newImages.length) { stats.stashProfile = null; return; }
    const added = newScenes.length + newImages.length;
    const activityCount = events.length;
    const activityDenominator = Math.max(activityCount, 1);
    const uniqueItems = uniqueBy(events, (event) => `${itemType(event.item)}-${event.item.id}`);
    const uniqueCount = uniqueItems.length;
    const repeatShare = activityCount ? clamp(1 - uniqueCount / activityCount) : 0;
    const performers = entityMap(events, "performers");
    const tags = entityMap(events, "tags");
    const topPerformerShare = activityCount && performers.size
      ? Math.max(...Array.from(performers.values()).map((entry) => entry.count)) / activityCount : 0;
    const topTagShare = activityCount && tags.size
      ? Math.max(...Array.from(tags.values()).map((entry) => entry.count)) / activityCount : 0;
    const selectedYear = year || dateYear(events[0]?.event) || new Date().getFullYear();
    const recent = activityCount
      ? events.filter((event) => dateYear(event.item.created_at) === selectedYear).length / activityCount : 0;
    const older = activityCount ? events.filter((event) => {
      const createdYear = dateYear(event.item.created_at);
      return createdYear && createdYear < selectedYear;
    }).length / activityCount : 0;
    const durations = stats.sessionDurations || [];
    const shortSessionShare = durations.length ? durations.filter((duration) => duration < 300).length / durations.length : 0;
    const longSessionShare = durations.length ? durations.filter((duration) => duration > 1800).length / durations.length : 0;
    const durationEvents = events.filter((event) => itemDuration(event.item) !== null);
    const shortVideoShare = durationEvents.length
      ? durationEvents.filter((event) => itemDuration(event.item) < 30).length / durationEvents.length : 0;
    const longVideoShare = durationEvents.length
      ? durationEvents.filter((event) => itemDuration(event.item) > 3600).length / durationEvents.length : 0;
    const ratedEvents = events.filter((event) => Number.isFinite(event.item.rating100) && event.item.rating100 > 0);
    const lowRatingShare = ratedEvents.length
      ? ratedEvents.filter((event) => event.item.rating100 <= 40).length / ratedEvents.length : 0;
    const averageTags = uniqueCount
      ? sum(uniqueItems.map((event) => asArray(event.item.tags).length)) / uniqueCount : 0;
    const additionStats = `${added} ${added === 1 ? "addition" : "additions"}`;
    const activityStats = htmlContent(`${activityCount} ${metricIcon(useOCounts ? "Big Os" : "Plays")}`);
    const uniqueStats = `${uniqueCount} unique ${uniqueCount === 1 ? "scene" : "scenes"}`;
    const additionBreakdown = [
      newScenes.length ? `${newScenes.length} new scenes` : null,
      newImages.length ? `${newImages.length} new images` : null,
    ].filter(Boolean);
    const recentCount = events.filter((event) => dateYear(event.item.created_at) === selectedYear).length;
    const olderCount = events.filter((event) => {
      const createdYear = dateYear(event.item.created_at);
      return createdYear && createdYear < selectedYear;
    }).length;
    const shortSessionCount = durations.filter((duration) => duration < 300).length;
    const longSessionCount = durations.filter((duration) => duration > 1800).length;
    const shortVideoCount = durationEvents.filter((event) => itemDuration(event.item) < 30).length;
    const longVideoCount = durationEvents.filter((event) => itemDuration(event.item) > 3600).length;
    const lowRatingCount = ratedEvents.filter((event) => event.item.rating100 <= 40).length;
    const topPerformer = Array.from(performers.values()).sort((a, b) => b.count - a.count)[0] || null;
    const topTag = Array.from(tags.values()).sort((a, b) => b.count - a.count)[0] || null;
    const candidates = [
      profileCandidate("The Curator", added >= 3 && added > activityCount * 0.75,
        Math.min(100, added * 5 + (added / activityDenominator) * 20), "A year focused on growing the library.",
        [additionStats, ...additionBreakdown]),
      profileCandidate("The Back-Catalog Buff", activityCount >= 5 && added < activityCount * 0.5,
        Math.min(100, activityCount * 2 + (1 - added / activityDenominator) * 30), "Lots of plays from an established collection.",
        [activityStats, `${pct(older)} from older additions`, additionStats]),
      profileCandidate("The Explorer", uniqueCount >= 8 && repeatShare < 0.6,
        Math.min(100, uniqueCount * 3 + (1 - repeatShare) * 30), "High variety across scenes, performers, and tags.",
        [uniqueStats, `${pct(1 - repeatShare)} one-time scenes`, `${performers.size} performers · ${tags.size} tags`]),
      profileCandidate("The Comfort Rewatcher", activityCount >= 5 && repeatShare >= 0.5,
        Math.min(100, repeatShare * 100 + activityCount), "A strong repeat-favorite streak.",
        [activityStats, `${pct(repeatShare)} repeat activity`, uniqueStats]),
      profileCandidate("The All-Rounder", added >= 3 && activityCount >= 5 && added / activityDenominator >= 0.25 && added / activityDenominator <= 2,
        Math.min(100, Math.min(added, activityCount) * 5 + 30), "A busy year for both collecting and viewing.",
        [additionStats, activityStats]),
      profileCandidate("The Casual Browser", added < 5 && activityCount < 10,
        50 + Math.max(0, 10 - activityCount) * 2 + Math.max(0, 5 - added) * 2, "A quieter year across both measures.",
        [additionStats, activityStats]),
      profileCandidate("The Specialist", topPerformerShare >= 0.3 || topTagShare >= 0.3,
        Math.min(100, Math.max(topPerformerShare, topTagShare) * 150), "Activity concentrated in particular interests.",
        [`${pct(Math.max(topPerformerShare, topTagShare))} top-interest share`,
          topPerformer ? `${topPerformer.name}: ${topPerformer.count}` : null,
          topTag ? `${topTag.name}: ${topTag.count}` : null].filter(Boolean)),
      profileCandidate("The New-Arrival Fan", recent >= 0.5 && activityCount >= 3, recent * 100,
        "Plays skewed toward newer additions.",
        [`${pct(recent)} from ${selectedYear} additions`, `${recentCount} recent activities`, additionStats]),
      profileCandidate("The Nostalgia Replayer", older >= 0.5 && activityCount >= 3, older * 100,
        "Plays skewed toward older parts of the collection.",
        [`${pct(older)} from older additions`, `${olderCount} older-library activities`]),
      profileCandidate("The Quickie", durations.length >= 3 && shortSessionShare >= 0.5, shortSessionShare * 100,
        "A lot of short (< 5 min) sessions.",
        [`${pct(shortSessionShare)} sessions under 5 min`, `${shortSessionCount} short sessions`, `${durations.length} timed sessions`]),
      profileCandidate("The Marathoner", durations.length >= 3 && longSessionShare >= 0.25, longSessionShare * 200,
        "A lot of long (> 30 min) sessions.",
        [`${pct(longSessionShare)} sessions over 30 min`, `${longSessionCount} long sessions`, `${durations.length} timed sessions`]),
      profileCandidate("The iPad Kid", durationEvents.length >= 3 && shortVideoShare >= 0.5, shortVideoShare * 100,
        "Preferred short content (< 30 sec).",
        [`${pct(shortVideoShare)} videos under 30 sec`, `${shortVideoCount} short videos`, `${durationEvents.length} videos with durations`]),
      profileCandidate("The Cinephile", durationEvents.length >= 3 && longVideoShare >= 0.25, longVideoShare * 200,
        "Preferred long content (> 1 hour).",
        [`${pct(longVideoShare)} videos over 1 hour`, `${longVideoCount} long videos`, `${durationEvents.length} videos with durations`]),
      profileCandidate("The Critic", ratedEvents.length >= 3 && lowRatingShare >= 0.4, lowRatingShare * 100,
        "A high percentage of low scores.",
        [`${pct(lowRatingShare)} rated 40 or below`, `${lowRatingCount} low-rated scenes`, `${ratedEvents.length} rated scenes`]),
      profileCandidate("The Librarian", tags.size >= 10 && averageTags >= 3,
        Math.min(100, tags.size * 3 + averageTags * 5), "Tagged a lot for the releases of this year.",
        [`${tags.size} tags`, `${averageTags.toFixed(1)} tags/item`]),
    ];
    candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let selected = candidates[0];
    if (!selected.eligible) {
      selected = profileCandidate("The All-Rounder", true, 20,
        "A mix of collecting and viewing without a stronger pattern.", [additionStats, activityStats]);
      const index = candidates.findIndex((candidate) => candidate.name === selected.name);
      if (index >= 0) candidates[index] = selected;
      candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    }
    stats.stashProfile = { ...selected,
      alternatives: candidates.filter((candidate) => candidate.name !== selected.name).slice(0, 2),
      metricLabel: useOCounts ? "Big Os" : "Plays" };
  }

  function buildStats(data, year) {
    const scenes = (data?.findScenes?.scenes || []).filter(itemAllowed);
    const images = (data?.findImages?.images || []).filter(itemAllowed);
    const oEvents = eventsForYear(scenes, year, "o_history");
    const playEvents = eventsForYear(scenes, year, "play_history");
    const previousOEvents = eventsForYear(scenes, year - 1, "o_history");
    const previousPlayEvents = eventsForYear(scenes, year - 1, "play_history");
    const stats = { year, scenes, images, oEvents, playEvents };
    calculateGeneralStats(stats, oEvents, scenes, images, year);
    calculateTopEntities(stats, oEvents, playEvents);
    calculateYearOverYear(stats, scenes, oEvents, playEvents, previousOEvents, previousPlayEvents, year);
    calculateMonthlyMomentum(stats, oEvents, playEvents);
    calculateLibraryAgeSplit(stats, oEvents, playEvents, year);
    calculateReleaseEra(stats, oEvents, playEvents);
    calculateStreaks(stats, oEvents, year);
    calculateTagStats(stats, scenes, images, oEvents, [...previousOEvents, ...previousPlayEvents], year);
    calculateSessions(stats, playEvents, oEvents);
    calculateSleeperHits(stats, scenes, year);
    calculateDeepCuts(stats, scenes, images, oEvents);
    calculateGuiltyPleasures(stats, oEvents);
    calculateStudios(stats, oEvents);
    calculateStashProfile(stats, scenes, images, oEvents, playEvents,
      scenes.filter((scene) => dateYear(scene.created_at) === year),
      images.filter((image) => dateYear(image.created_at) === year),
      year);
    stats.timeline = Array(12).fill(0).map(() => []);
    oEvents.forEach((event) => stats.timeline[new Date(event.event).getMonth()].push(event));
    return stats;
  }

  // =================
  // Reusable UI
  // =================

  const O_COUNT_PATH = "M22.855.758L7.875 7.024l12.537 9.733c2.633 2.224 6.377 2.937 9.77 1.518c4.826-2.018 7.096-7.576 5.072-12.413C33.232 1.024 27.68-1.261 22.855.758zm-9.962 17.924L2.05 10.284L.137 23.529a7.993 7.993 0 0 0 2.958 7.803a8.001 8.001 0 0 0 9.798-12.65zm15.339 7.015l-8.156-4.69l-.033 9.223c-.088 2 .904 3.98 2.75 5.041a5.462 5.462 0 0 0 7.479-2.051c1.499-2.644.589-6.013-2.04-7.523z";
  const O_COUNT_SYMBOL = `<svg viewBox="0 0 38 38" width="1.25em" height="1.25em" role="img" aria-label="Big Os"><path d="${O_COUNT_PATH}" fill="currentColor"></path></svg>`;
  const PLAY_ICON_PATH = "M288 32c-80.8 0-145.5 36.8-192.6 80.6C48.6 156 17.3 208 2.5 243.7c-3.3 7.9-3.3 16.7 0 24.6C17.3 304 48.6 356 95.4 399.4C142.5 443.2 207.2 480 288 480s145.5-36.8 192.6-80.6c46.8-43.5 78.1-95.4 93-131.1c3.3-7.9 3.3-16.7 0-24.6c-14.9-35.7-46.2-87.7-93-131.1C433.5 68.8 368.8 32 288 32zM144 256a144 144 0 1 1 288 0 144 144 0 1 1 -288 0zm144-64c0 35.3-28.7 64-64 64c-7.1 0-13.9-1.2-20.3-3.3c-5.5-1.8-11.9 1.6-11.7 7.4c.3 6.9 1.3 13.8 3.2 20.7c13.7 51.2 66.4 81.6 117.6 67.9s81.6-66.4 67.9-117.6c-11.1-41.5-47.8-69.4-88.6-71.1c-5.8-.2-9.2 6.1-7.4 11.7c2.1 6.4 3.3 13.2 3.3 20.3z";
  const PLAY_SYMBOL = `<svg viewBox="0 0 576 512" width="1.25em" height="1.25em" role="img" aria-label="Plays"><path d="${PLAY_ICON_PATH}" fill="currentColor"></path></svg>`;
  const SCENE_ICON = `<svg viewBox="0 0 24 24" width="1.25em" height="1.25em" role="img" aria-label="Scenes" fill="currentColor"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm5.5 4.5v7l6-3.5-6-3.5z"/></svg>`;
  const IMAGE_ICON = `<svg viewBox="0 0 24 24" width="1.25em" height="1.25em" role="img" aria-label="Images" fill="currentColor"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 14h16l-5.2-6.9-3.9 5.1-2.5-3.1L4 18zm4.5-8.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5z"/></svg>`;

  function metricIcon(metric) {
    const label = String(metric || "").toLowerCase();
    if (label.includes("play")) return PLAY_SYMBOL;
    if (label.includes("scene")) return SCENE_ICON;
    if (label.includes("image")) return IMAGE_ICON;
    return O_COUNT_SYMBOL;
  }

  function section(id, title, subtitle, body) {
    return `<section class="unwind-section-card" data-unwind-section="${escapeHtml(id)}">
      <header class="unwind-section-heading"><h3 class="section-title">${escapeHtml(title)}</h3>
      ${subtitle ? `<p class="section-subtitle">${subtitle}</p>` : ""}</header>${body}</section>`;
  }

  function mediaCard(item, label, meta, extraClass = "") {
    const image = itemImage(item) || item.image_path;
    const preview = itemPreview(item);
    const type = itemType(item);
    const fallback = `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`;
    return `<a href="${entityUrl(type === "Image" ? "images" : "scenes", item.id)}" class="unwind-clickable unwind-media-card unwind-hover-lift ${extraClass}">
      <div class="unwind-media-visual unwind-preview ${image ? "" : "no-image"}" ${preview ? `data-preview="${escapeHtml(preview)}" data-kind="${type}"` : ""} style="${imageStyle(image)}">
        ${image ? "" : fallback}<span class="unwind-media-label">${renderContent(label || "")}</span>
      </div><div class="unwind-media-card-body"><strong>${escapeHtml(titleOf(item))}</strong>
      ${meta ? `<span>${renderContent(meta)}</span>` : ""}</div></a>`;
  }

  function entityCard(entity, type, label, meta, extraClass = "") {
    const image = entity.image_path || entity.image;
    return `<a href="${entityUrl(type, entity.id)}" class="unwind-clickable unwind-entity-card unwind-hover-lift ${extraClass}">
      <div class="unwind-entity-image ${image ? "" : "no-image"}" style="${imageStyle(image)}">
      ${image ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}</div>
      <div class="unwind-entity-body"><span class="unwind-kpi-label">${renderContent(label)}</span>
      <strong>${escapeHtml(entity.name || entity.title || "Unknown")}</strong>${meta ? `<span>${renderContent(meta)}</span>` : ""}</div></a>`;
  }

  function mediaGrid(items, labeler, metaer) {
    if (!items?.length) return `<p class="unwind-empty">No media with images or activity for this card.</p>`;
    return `<div class="unwind-media-grid">${items.map((item) =>
      mediaCard(item, labeler?.(item) || "", metaer?.(item) || "")).join("")}</div>`;
  }

  function kpi(label, value, meta = "") {
    return `<div class="unwind-kpi-tile"><div class="unwind-kpi-label">${renderContent(label)}</div>
      <div class="unwind-kpi-value">${value}</div>${meta ? `<div class="unwind-kpi-meta">${meta}</div>` : ""}</div>`;
  }

  // =================
  // Section renderers
  // =================

  function renderGeneralStats(stats) {
    const boxes = [
      { title: SCENE_ICON, subtitle: "Added", value: stats.newScenes, image: stats.newScenesImage, empty: "No new scenes" },
      { title: O_COUNT_SYMBOL, subtitle: "Achieved", value: stats.totalOCounts, image: stats.totalOCountsImage, empty: `No ${O_COUNT_SYMBOL}` },
      { title: IMAGE_ICON, subtitle: "Added", value: stats.newImages, image: stats.newImagesImage, empty: "No new images" },
    ];
    return section("research-material", "Research Material", "The year in three numbers",
      `<div class="stat-box-container">${boxes.map((box) => `<div class="stat-box unwind-hover-lift ${box.image ? "" : "no-image"}" style="${imageStyle(box.image)}">
        <div class="stat-box-overlay">${box.image ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}
        <div class="stat-box-value">${box.value}</div><div class="stat-box-title">${box.title}</div>
        <div class="stat-box-subtitle">${box.value ? box.subtitle : box.empty}</div></div></div>`).join("")}</div>`);
  }

  function renderYearOverYear(stats) {
    const data = stats.yearOverYear;
    if (!data) return "";
    const delta = (metric, label) => {
      if (!metric) return "";
      const difference = formatNumber(metric.delta);
      const numericDifference = Number(difference);
      const sign = numericDifference > 0 ? "+" : "";
      const className = numericDifference > 0 ? "up" : numericDifference < 0 ? "down" : "flat";
      const percent = metric.pct !== null ? ` (${sign}${metric.pct}%)` : "";
      return kpi(label, formatNumber(metric.current), `<span class="unwind-delta unwind-delta-${className}">${sign}${difference}${percent}</span> vs ${data.previousYear}`);
    };
    const riser = (label, entity, falling = false) => {
      if (!entity) return "";
      return `<div class="unwind-kpi-tile unwind-riser-tile"><div class="unwind-kpi-label">${label}</div>
        <div class="unwind-kpi-value unwind-kpi-value-text">${escapeHtml(entity.name)}</div>
        <div class="unwind-kpi-meta"><span class="unwind-delta ${falling ? "unwind-delta-down" : "unwind-delta-up"}">${falling ? "−" : "+"}${entity.diff}</span> · ${entity.previous} → ${entity.current} ${O_COUNT_SYMBOL}</div></div>`;
    };
    return section("then-and-now", "Then & Now",
      `Compared with ${data.previousYear}. Rising/falling tags and performers are the biggest year-over-year changes in ${O_COUNT_SYMBOL}.`,
      `<div class="unwind-kpi-grid">${delta(data.oCounts, htmlContent(O_COUNT_SYMBOL))}${delta(data.plays, htmlContent(PLAY_SYMBOL))}
      ${data.averageRating ? delta(data.averageRating, "Avg rating") : ""}${riser("Rising performer", data.risingPerformer)}
      ${riser("Rising tag", data.risingTag)}${riser("Biggest tag drop", data.fallingTag, true)}</div>`);
  }

  function renderMonthlyMomentum(stats) {
    const data = stats.monthlyMomentum;
    if (!data || (!data.activeWeeks && !data.monthlyOCounts.some(Boolean) && !data.monthlyPlays.some(Boolean))) return "";
    const busiest = data.busiestMonth;
    return section("a-year-in-motion", "A Year in Motion", `${PLAY_SYMBOL} and ${O_COUNT_SYMBOL} across the year · active days intentionally omitted`,
      `<div class="unwind-kpi-grid unwind-kpi-grid-compact">${kpi("Busiest month", busiest ? escapeHtml(busiest.name) : "N/A", busiest ? `${busiest.oCounts} ${O_COUNT_SYMBOL} · ${busiest.plays} ${PLAY_SYMBOL}` : "")}
      ${kpi("Active weeks", data.activeWeeks, "Weeks with any activity")}${kpi("Avg / active week", data.avgOsPerActiveWeek.toFixed(1), `${O_COUNT_SYMBOL} · ${data.avgPlaysPerActiveWeek.toFixed(1)} ${PLAY_SYMBOL}`)}</div>
      <div class="unwind-chart-wrapper"><canvas id="monthly-momentum-chart" aria-label="Monthly plays and Big Os"></canvas></div>`);
  }

  function renderStreaks(stats) {
    const streak = stats.longestStreak;
    const dry = stats.longestDrySpell;
    if (!streak?.length && !dry?.length) return "";
    const renderTimeline = (data, title, className) => {
      if (!data?.length) return "";
      const eventsByDay = new Map();
      asArray(data.events).forEach((event) => {
        const key = dateKey(event.event);
        if (!eventsByDay.has(key)) eventsByDay.set(key, []);
        eventsByDay.get(key).push(event);
      });
      const start = new Date(data.start);
      const pips = [];
      for (let index = 0; index < data.length; index++) {
        const date = new Date(start.getTime() + index * MS_PER_DAY);
        const key = dateKey(date);
        const events = eventsByDay.get(key) || [];
        const titles = events.map((event) => titleOf(event.item));
        const images = uniqueBy(events, (event) => event.item.id).map((event) => itemImage(event.item)).filter(Boolean).slice(0, 3);
        const tooltip = `${formatShortDate(date)}${titles.length ? ` · ${titles.join(", ")}` : ""}`;
        pips.push(`<span class="streak-pip ${className}" title="${escapeHtml(tooltip)}" tabindex="0">
          ${images.length ? `<span class="streak-pip-preview">${images.map((image) => `<img src="${escapeHtml(image)}" alt="">`).join("")}</span>` : ""}</span>`);
      }
      return `<div class="streak-timeline-wrapper"><p class="streak-timeline-title">${escapeHtml(title)} · ${data.length} days</p>
        <div class="streak-timeline-date-row"><span>${formatShortDate(data.start)}</span><span>${formatShortDate(data.end)}</span></div>
        <div class="streak-pips">${pips.join("")}</div>${className === "streak-green" ? `<p class="unwind-footnote">Hover a pip to see the media behind that day.</p>` : ""}</div>`;
    };
    return section("anticipation-and-release", "Anticipation & Release", "A day-by-day view of your longest Big O streak and dry spell",
      renderTimeline(streak, "Anticipation streak", "streak-green") + renderTimeline(dry, "Dry spell", "streak-red"));
  }

  function renderLibraryAgeSplit(stats) {
    const data = stats.libraryAgeSplit;
    if (!data) return "";
    return section("old-favourites-new-additions", "Old Favourites vs. New Additions", `${metricIcon(data.metricLabel)} split by when scenes were added to Stash`,
      `<div class="unwind-split-wrapper"><div class="unwind-split-legend"><span><strong>${data.newPct}%</strong> New this year (${data.newCount})</span><span><strong>${data.backPct}%</strong> Back catalog (${data.backCount})</span></div>
      <div class="unwind-split-bar" role="img" aria-label="${data.newPct}% new this year, ${data.backPct}% back catalog"><div class="unwind-split-bar-new" style="width:${data.newPct}%"></div><div class="unwind-split-bar-back" style="width:${data.backPct}%"></div></div></div>
      <div class="unwind-spotlight-grid"><div><h4 class="unwind-subheading">New additions</h4>${data.newItems.length ? mediaGrid(data.newItems, () => "New", (item) => htmlContent(`${item.count} ${metricIcon(data.metricLabel)}`)) : `<p class="unwind-empty">No new additions in this activity.</p>`}</div>
      <div><h4 class="unwind-subheading">Old favourites</h4>${data.oldItems.length ? mediaGrid(data.oldItems, () => "Back catalog", (item) => htmlContent(`${item.count} ${metricIcon(data.metricLabel)}`)) : `<p class="unwind-empty">No back-catalog activity.</p>`}</div></div>`);
  }

  function renderReleaseEra(stats) {
    const data = stats.releaseEra;
    if (!data) return "";
    return section("release-era", "Release Era Breakdown", `${metricIcon(data.metricLabel)} grouped by release year · median and span removed`,
      `<div class="unwind-chart-wrapper"><canvas id="release-era-chart" aria-label="Big Os by release year"></canvas></div>
      <div class="unwind-release-highlight">${kpi("Most represented release year", data.topYear, `${data.topCount} ${metricIcon(data.metricLabel)} · ${data.topPct}% of dated activity`)}</div>
      <h4 class="unwind-subheading">From ${data.topYear}</h4>${data.topItems.length ? mediaGrid(data.topItems, () => String(data.topYear), () => htmlContent(`${metricIcon(data.metricLabel)} from this release year`)) : `<p class="unwind-empty">No dated media for this year.</p>`}
      ${data.missingCount ? `<p class="unwind-footnote">Excludes ${data.missingCount} ${metricIcon(data.metricLabel)} without a valid release date.</p>` : ""}`);
  }

  function renderStashProfile(stats) {
    const profile = stats.stashProfile;
    if (!profile) return "";
    const renderCandidate = (candidate, index) => `<div class="unwind-profile-candidate ${index === 0 ? "is-winner" : ""}">
      <div class="unwind-profile-rank">${index === 0 ? "Best fit" : `Runner-up #${index + 1}`}</div><h4>${escapeHtml(candidate.name)}</h4>
      <p>${escapeHtml(candidate.reason)}</p><div class="unwind-profile-stats">${candidate.stats.map((stat) => `<span>${renderContent(stat)}</span>`).join("")}</div></div>`;
    return section("stash-profile", "Stash Profile", "Your strongest pattern, plus the two titles that would have won instead",
      `<div class="unwind-profile-grid">${[profile, ...profile.alternatives].map(renderCandidate).join("")}</div>`);
  }

  function renderTagStats(stats) {
    if (!stats.topTags?.length) return "";
    const topThree = stats.top3Tags.map((tag) => entityCard(tag, "tags", tag.isNew ? `New in ${stats.year}` : "Distinctive tag",
      htmlContent(`${tag.rawOCount} ${O_COUNT_SYMBOL} · ${tag.contributingItems} items${tag.isNew ? " · only this year" : ""}`), "unwind-tag-card")).join("");
    const rows = stats.topTags.map((tag) => `<tr><td><strong>${escapeHtml(tag.name)}</strong>${tag.isNew ? ` <span class="unwind-new-badge">New</span>` : ""}</td>
      <td>${tag.rawOCount}</td><td>${tag.contributingItems}</td><td>${pct(tag.outsidePrevalence)}</td><td>${tag.weightedScore.toFixed(1)}</td></tr>`).join("");
    return section("tag-trends", "Tag Trends", "Distinctive tags, weighted by how uncommon they are outside this year’s contributing media",
      `<div class="unwind-tag-highlights">${topThree}</div><div class="unwind-chart-wrapper"><canvas id="tag-trends-chart" aria-label="Monthly distinctive tag trends"></canvas></div>
      <div class="unwind-table-wrapper"><table class="unwind-table"><thead><tr><th>Tag</th><th>${O_COUNT_SYMBOL}</th><th>Items</th><th>Outside prevalence</th><th>Weighted score</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="unwind-footnote">${escapeHtml(stats.tagNote)} Association, not causation. “New” means no previous-year or outside-library use.</p>`);
  }

  function renderTopPerformers(stats) {
    if (!stats.topPerformers?.length) return "";
    return section("top-performers", "Top Performers", `Ranked by ${metricIcon(stats.activityMetric)} this year`,
      `<div class="unwind-entity-grid">${stats.topPerformers.map((performer, index) =>
        entityCard(performer, "performers", `#${index + 1} · ${performer.itemCount} ${performer.itemCount === 1 ? "scene" : "scenes"}`, htmlContent(`${performer.count} ${metricIcon(stats.activityMetric)}`))).join("")}</div>`);
  }

  function renderTopMedia(stats) {
    if (!stats.topMedia?.length) return "";
    return section("top-media", "Top Media", `Your most replayed scenes by ${metricIcon(stats.activityMetric)}`,
      `<div class="unwind-media-grid">${stats.topMedia.map((media, index) => mediaCard(media, `#${index + 1}`,
        htmlContent(`${media.count} ${metricIcon(stats.activityMetric)}${media.play_count ? ` · ${media.play_count} ${PLAY_SYMBOL}` : ""}`))).join("")}</div>`);
  }

  function renderSleeperHits(stats) {
    if (!stats.sleeperHits?.length) return "";
    return section("sleeper-hits", "Sleeper Hits", `Scenes that waited at least a year in your library before their first-ever ${O_COUNT_SYMBOL}`,
      `<div class="unwind-media-grid">${stats.sleeperHits.map((scene) =>
        mediaCard(scene, `${scene.ageDays} days waiting`, htmlContent(`First ${O_COUNT_SYMBOL} ${formatDate(scene.firstOAt)}`))).join("")}</div>`);
  }

  function renderDeepCuts(stats) {
    if (!stats.deepCuts?.length) return "";
    return section("deep-cuts", "Deep Cuts", `Highest-${O_COUNT_SYMBOL} scenes from the least-represented tags and performers in your library`,
      `<div class="unwind-deep-cut-grid">${stats.deepCuts.map((cut) => `<div class="unwind-deep-cut">${mediaCard(cut.bestItem,
        `${cut.kind} · ${cut.libraryCount} in library`, htmlContent(`${cut.bestItemCount} ${O_COUNT_SYMBOL} on this scene · ${escapeHtml(cut.name)}`))}<p class="unwind-deep-cut-name">${escapeHtml(cut.name)}</p></div>`).join("")}</div>`);
  }

  function renderGuiltyPleasures(stats) {
    if (!stats.guiltyPleasures?.length) return "";
    return section("guilty-pleasures", "Guilty Pleasure of the Year", `Low-rated scenes (40 or below) with at least two ${O_COUNT_SYMBOL}`,
      `<div class="unwind-media-grid">${stats.guiltyPleasures.map((scene) =>
        mediaCard(scene, htmlContent(`${scene.count} ${O_COUNT_SYMBOL}`), `Rating ${scene.rating100}/100`)).join("")}</div>`);
  }

  function renderSessionStarters(stats) {
    if (!stats.sessionStarters?.length && !stats.sessionEnders?.length) return "";
    return section("session-starters", "Came for This, Stayed for That", "Performers at the first and last scene of multi-scene sessions (two-hour gap)",
      `<div class="unwind-session-grid"><div><h4 class="unwind-subheading">Came for</h4><div class="unwind-entity-grid">${stats.sessionStarters.map((performer) =>
        entityCard(performer, "performers", "Session starter", `${performer.count} sessions`)).join("") || `<p class="unwind-empty">Not enough multi-scene sessions.</p>`}</div></div>
      <div><h4 class="unwind-subheading">Stayed for</h4><div class="unwind-entity-grid">${stats.sessionEnders.map((performer) =>
        entityCard(performer, "performers", "Session ender", `${performer.count} sessions`)).join("") || `<p class="unwind-empty">Not enough multi-scene sessions.</p>`}</div></div></div>`);
  }

  function renderStudios(stats) {
    if (!stats.topStudios?.length) return "";
    return section("favourite-studios", "Favourite Studios", `Studios ranked by ${O_COUNT_SYMBOL} on the content they produced this year`,
      `<div class="unwind-entity-grid">${stats.topStudios.map((studio, index) =>
        entityCard(studio, "studios", `#${index + 1} · ${studio.sceneCount} scenes`, htmlContent(`${studio.count} ${O_COUNT_SYMBOL}`))).join("")}</div>`);
  }

  function renderTimeline(stats) {
    if (!stats.totalOCounts) return "";
    const renderTimelineScreenshotGrid = (events) => {
      const validEvents = events.filter((event) => itemImage(event.item)).sort(
        (a, b) => new Date(a.event) - new Date(b.event),
      );
      if (!validEvents.length) return "";
      return `<div class="unwind-media-grid">${validEvents.map((event) => {
        const item = event.item;
        const preview = itemPreview(item);
        return `<a href="${itemUrl(item)}" class="unwind-clickable unwind-media-tile unwind-hover-lift">
          <div class="timeline-screenshot-item unwind-preview" ${preview ? `data-preview="${escapeHtml(preview)}" data-kind="${itemType(item)}"` : ""} style="${imageStyle(itemImage(item))}">
            <div class="timeline-item-overlay unwind-text-shadow"><span class="timeline-item-date">${formatShortDate(event.event)}</span></div>
          </div>
        </a>`;
      }).join("")}</div>`;
    };
    const months = stats.timeline.map((events, index) => {
      if (!events.length) return "";
      const side = index % 2 === 1 ? "timeline-left" : "timeline-right";
      return `<li class="${side}">
        <div class="timeline-badge">${events.length}</div>
        <div class="timeline-panel">
          <div class="timeline-heading"><h4 class="timeline-title">${MONTHS[index]}</h4></div>
          <div class="timeline-body">${renderTimelineScreenshotGrid(events)}</div>
        </div>
      </li>`;
    }).join("");
    return section("monthly-journey", "A Journey Through the Months", "All Big O moments", `<ul class="timeline">${months}</ul>`);
  }

  // =================
  // Charts, previews, and sharing
  // =================

  function chartDefaults() {
    return { responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#f5f8fa" } } },
      scales: { x: { ticks: { color: "#a7b6c2" }, grid: { color: "rgba(255,255,255,0.08)" } },
        y: { beginAtZero: true, ticks: { color: "#a7b6c2", precision: 0 }, grid: { color: "rgba(255,255,255,0.08)" } } } };
  }

  function makeChart(id, config) {
    const canvas = document.getElementById(id);
    if (!canvas || typeof Chart === "undefined") return;
    if (canvas.chart) canvas.chart.destroy();
    canvas.chart = new Chart(canvas, config);
  }

  function drawCharts(stats) {
    if (stats.monthlyMomentum) makeChart("monthly-momentum-chart", {
      type: "bar", data: { labels: MONTHS_SHORT, datasets: [
        { label: "Plays", data: stats.monthlyMomentum.monthlyPlays, backgroundColor: "rgba(72,175,240,0.55)", borderColor: "#48aff0", borderWidth: 1, borderRadius: 4 },
        { label: "Big Os", data: stats.monthlyMomentum.monthlyOCounts, backgroundColor: "rgba(61,204,145,0.55)", borderColor: "#3dcc91", borderWidth: 1, borderRadius: 4 } ] },
      options: chartDefaults() });
    if (stats.releaseEra) makeChart("release-era-chart", {
      type: "bar", data: { labels: stats.releaseEra.labels, datasets: [
        { label: stats.releaseEra.metricLabel, data: stats.releaseEra.data, backgroundColor: "rgba(245,196,81,0.55)", borderColor: "#f5c451", borderWidth: 1, borderRadius: 4 } ] },
      options: chartDefaults() });
    if (stats.topTags?.length) {
      const colors = ["#f5c451", "#48aff0", "#3dcc91", "#ff7373", "#c4a7e7"];
      makeChart("tag-trends-chart", { type: "line", data: { labels: MONTHS_SHORT,
        datasets: stats.topTags.map((tag, index) => ({ label: tag.name, data: tag.byMonth,
          borderColor: colors[index % colors.length], backgroundColor: colors[index % colors.length], tension: 0.25, pointRadius: 2 })) },
        options: chartDefaults() });
    }
  }

  function setupPreviews(root) {
    const activate = (element) => {
      if (element.querySelector(".unwind-preview-active")) return;
      const url = element.dataset.preview;
      if (!url) return;
      const kind = element.dataset.kind;
      const active = document.createElement(kind === "Image" ? "img" : "video");
      active.className = "unwind-preview-active";
      active.src = url;
      if (kind !== "Image") {
        active.muted = true; active.loop = true; active.playsInline = true; active.autoplay = true;
      }
      active.alt = "";
      element.appendChild(active);
      if (kind !== "Image") active.play?.().catch(() => {});
    };
    const deactivate = (element) => {
      const active = element.querySelector(".unwind-preview-active");
      if (!active) return;
      if (active.tagName === "VIDEO") active.pause();
      active.remove();
    };
    root.querySelectorAll(".unwind-preview[data-preview]").forEach((element) => {
      element.addEventListener("pointerenter", () => activate(element));
      element.addEventListener("pointerleave", () => deactivate(element));
      element.addEventListener("focus", () => activate(element));
      element.addEventListener("blur", () => deactivate(element));
    });
  }

  function wrapCanvasText(context, text, x, y, maxWidth, lineHeight, maxLines = 3) {
    const words = String(text || "").split(/\s+/);
    let line = "";
    let lines = 0;
    for (let index = 0; index < words.length; index++) {
      const test = line ? `${line} ${words[index]}` : words[index];
      if (context.measureText(test).width > maxWidth && line) {
        context.fillText(line, x, y + lines * lineHeight);
        lines++;
        line = words[index];
        if (lines >= maxLines - 1) break;
      } else line = test;
    }
    if (lines < maxLines && line) context.fillText(line, x, y + lines * lineHeight);
    return y + Math.min(lines + 1, maxLines) * lineHeight;
  }

  function loadShareImage(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = url;
    });
  }

  async function drawShareCard(stats, withImages = true) {
    const canvas = document.createElement("canvas");
    canvas.width = 1200; canvas.height = 1600;
    const context = canvas.getContext("2d");
    const gradient = context.createLinearGradient(0, 0, 1200, 1600);
    gradient.addColorStop(0, "#17232d"); gradient.addColorStop(1, "#302441");
    context.fillStyle = gradient; context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#f5f8fa"; context.font = "bold 76px sans-serif";
    context.fillText(`Unwind: ${stats.year} in Review`, 70, 125);
    context.fillStyle = "#48aff0"; context.font = "bold 42px sans-serif";
    context.fillText(stats.stashProfile?.name || "Your year in Stash", 70, 205);
    context.fillStyle = "#f5f8fa"; context.font = "32px sans-serif";
    context.fillText(`${stats.totalOCounts} Big Os  ·  ${stats.newScenes} new scenes  ·  ${stats.newImages} new images`, 70, 270);
    if (withImages) {
      const images = await Promise.all(stats.topMedia.slice(0, 3).map((media) => loadShareImage(itemImage(media))));
      images.forEach((image, index) => {
        if (!image) return;
        const x = 70 + index * 360; const y = 330; const width = 330; const height = 210;
        const scale = Math.max(width / image.width, height / image.height);
        const sourceWidth = width / scale; const sourceHeight = height / scale;
        context.drawImage(image, (image.width - sourceWidth) / 2, (image.height - sourceHeight) / 2,
          sourceWidth, sourceHeight, x, y, width, height);
      });
    }
    let y = withImages ? 610 : 350;
    context.fillStyle = "#f5c451"; context.font = "bold 36px sans-serif"; context.fillText("Top media", 70, y);
    y += 55; context.fillStyle = "#f5f8fa"; context.font = "28px sans-serif";
    stats.topMedia.slice(0, 5).forEach((media) => {
      y = wrapCanvasText(context, `${titleOf(media)} — ${media.count} ${stats.activityMetric.toLowerCase()}`, 70, y, 1060, 38, 2) + 12;
    });
    y += 25; context.fillStyle = "#3dcc91"; context.font = "bold 36px sans-serif"; context.fillText("Distinctive tags", 70, y);
    y += 55; context.fillStyle = "#f5f8fa"; context.font = "28px sans-serif";
    stats.topTags.slice(0, 5).forEach((tag) => {
      y = wrapCanvasText(context, `${tag.name} — ${tag.rawOCount} Big Os · weighted ${tag.weightedScore.toFixed(1)}`, 70, y, 1060, 38, 2) + 12;
    });
    context.fillStyle = "#a7b6c2"; context.font = "22px sans-serif"; context.fillText("Generated with Unwind for Stash", 70, 1530);
    return canvas;
  }

  async function shareRecap() {
    if (!currentStats) return;
    const button = document.getElementById("unwind-share-button");
    if (button) { button.disabled = true; button.textContent = "Rendering…"; }
    try {
      let canvas;
      try {
        canvas = await drawShareCard(currentStats, true);
        canvas.toDataURL("image/png"); // Detect cross-origin canvas tainting.
      } catch (error) { canvas = await drawShareCard(currentStats, false); }
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Could not render PNG");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `unwind-${currentStats.year}.png`;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error("Unable to share Unwind recap", error);
      window.alert("Sorry, the PNG could not be rendered. Please try again.");
    } finally {
      if (button) { button.disabled = false; button.textContent = "Share PNG"; }
    }
  }

  // =================
  // Settings and data loading
  // =================

  async function loadSettings() {
    let stored = {};
    try {
      if (window.csLib?.getConfiguration) stored = (await window.csLib.getConfiguration(PLUGIN_ID, {})) || {};
    } catch (error) { console.warn("Could not load Unwind settings; using local settings", error); }
    if (!Object.keys(stored).length) {
      try { stored = JSON.parse(window.localStorage.getItem("unwind-settings") || "{}"); }
      catch (_) { stored = {}; }
    }
    settings = { ignoredTags: normalizedList(stored.ignoredTags),
      ignoredPerformers: normalizedList(stored.ignoredPerformers), ignoredGenders: normalizedList(stored.ignoredGenders) };
  }

  async function saveSettings(form) {
    const next = { ignoredTags: normalizedList(form.querySelector("#unwind-ignore-tags").value),
      ignoredPerformers: normalizedList(form.querySelector("#unwind-ignore-performers").value),
      ignoredGenders: normalizedList(form.querySelector("#unwind-ignore-genders").value) };
    try {
      if (window.csLib?.setConfiguration) await window.csLib.setConfiguration(PLUGIN_ID, next);
      else window.localStorage.setItem("unwind-settings", JSON.stringify(next));
    } catch (error) {
      console.warn("Could not save server settings; using local settings", error);
      window.localStorage.setItem("unwind-settings", JSON.stringify(next));
    }
    settings = next;
  }

  async function loadLibrary() {
    if (!libraryPromise) {
      libraryPromise = window.csLib.callGQL({ query: UNWIND_ITEMS_QUERY }).then((data) => {
        if (!data?.findScenes || !data?.findImages) throw new Error("Stash returned an unexpected library response");
        return data;
      });
      libraryPromise.catch(() => { libraryPromise = null; });
    }
    return libraryPromise;
  }

  async function getAvailableYears() {
    const data = await loadLibrary();
    const years = new Set();
    (data.findScenes.scenes || []).forEach((scene) => {
      asArray(scene.o_history).forEach((value) => years.add(dateYear(value)));
      asArray(scene.play_history).forEach((value) => years.add(dateYear(value)));
    });
    const current = new Date().getFullYear();
    return Array.from(years).filter((year) => year !== null && year <= current).sort((a, b) => b - a);
  }

  function sectionInterest(id, stats) {
    switch (id) {
      case "streaks": return (stats.longestStreak?.length || 0) * 3 + (stats.longestDrySpell?.length || 0);
      case "libraryAge": return Math.min(stats.libraryAgeSplit?.newCount || 0, stats.libraryAgeSplit?.backCount || 0) * 4;
      case "releaseEra": return stats.releaseEra?.topCount || 0;
      case "sleeperHits": return (stats.sleeperHits?.length || 0) * 20;
      case "deepCuts": return (stats.deepCuts?.length || 0) * 15;
      case "guiltyPleasures": return (stats.guiltyPleasures?.length || 0) * 18;
      case "studios": return (stats.topStudios?.length || 0) * 12;
      case "timeline": return stats.totalOCounts;
      default: return 0;
    }
  }

  function renderSelectedSections(stats) {
    const renderers = [
      { id: "research", always: true, render: () => renderGeneralStats(stats) },
      { id: "profile", always: true, render: () => renderStashProfile(stats) },
      { id: "comparison", always: true, render: () => renderYearOverYear(stats) },
      { id: "motion", always: true, render: () => renderMonthlyMomentum(stats) },
      { id: "tags", always: true, render: () => renderTagStats(stats) },
      { id: "media", always: true, render: () => renderTopMedia(stats) },
      { id: "performers", always: true, render: () => renderTopPerformers(stats) },
      { id: "streaks", render: () => renderStreaks(stats) },
      { id: "libraryAge", render: () => renderLibraryAgeSplit(stats) },
      { id: "releaseEra", render: () => renderReleaseEra(stats) },
      { id: "sleeperHits", render: () => renderSleeperHits(stats) },
      { id: "deepCuts", render: () => renderDeepCuts(stats) },
      { id: "guiltyPleasures", render: () => renderGuiltyPleasures(stats) },
      { id: "studios", render: () => renderStudios(stats) },
      { id: "timeline", render: () => renderTimeline(stats) },
    ];
    const always = renderers.filter((entry) => entry.always).map((entry) => ({ ...entry, html: entry.render() })).filter((entry) => entry.html);
    const optional = renderers.filter((entry) => !entry.always)
      .map((entry) => ({ ...entry, html: entry.render(), interest: sectionInterest(entry.id, stats) }))
      .filter((entry) => entry.html).sort((a, b) => b.interest - a.interest);
    return [...always, ...optional].slice(0, MAX_SECTIONS).map((entry) => entry.html).join("");
  }

  async function generateStatsForYear(year) {
    const contentDiv = document.getElementById("unwind-stats-content");
    const safeYear = Number.parseInt(year, 10);
    if (!contentDiv || Number.isNaN(safeYear)) return;
    currentYear = safeYear;
    currentStats = null;
    const yearSelector = document.getElementById("unwind-year-selector");
    if (yearSelector) yearSelector.value = String(safeYear);
    contentDiv.replaceChildren();
    const loading = document.createElement("p"); loading.textContent = `Loading statistics for ${safeYear}…`; contentDiv.appendChild(loading);
    try {
      const data = await loadLibrary();
      currentStats = buildStats(data, safeYear);
      contentDiv.innerHTML = renderSelectedSections(currentStats);
      setupPreviews(contentDiv); drawCharts(currentStats);
    } catch (error) {
      console.error(error);
      contentDiv.innerHTML = `<p class="unwind-error">Error generating statistics: ${escapeHtml(error.message)}</p>`;
    }
  }

  function settingsMarkup() {
    return `<details class="unwind-settings"><summary>Settings</summary><form id="unwind-settings-form">
      <p>Filters hide media carrying any matching tag, performer, or gender. Save and regenerate to apply them.</p>
      <label for="unwind-ignore-tags">Ignored tags (IDs or names, comma separated)</label>
      <input id="unwind-ignore-tags" type="text" value="${escapeHtml(settings.ignoredTags.join(", "))}">
      <label for="unwind-ignore-performers">Ignored performers (IDs or names, comma separated)</label>
      <input id="unwind-ignore-performers" type="text" value="${escapeHtml(settings.ignoredPerformers.join(", "))}">
      <label for="unwind-ignore-genders">Ignored genders (comma separated)</label>
      <input id="unwind-ignore-genders" type="text" placeholder="FEMALE, MALE" value="${escapeHtml(settings.ignoredGenders.join(", "))}">
      <button type="submit" class="unwind-button">Save & apply</button></form></details>`;
  }

  async function renderUnwindStatsSection(targetElement) {
    if (targetElement.querySelector("#unwind-stats-section")) return;
    const statsContainer = document.createElement("div");
    statsContainer.id = "unwind-stats-section"; statsContainer.className = "unwind-plugin-container";
    statsContainer.innerHTML = `<header class="unwind-header">
      <div class="unwind-title">
        <h2>Unwind:</h2>
        <div class="year-selector-container">
          <select id="unwind-year-selector" class="form-control unwind-year-selector-style" aria-label="Review year"></select>
        </div>
        <h2>in Review</h2>
      </div>
      <div class="unwind-header-controls">
        <button id="unwind-share-button" type="button" class="unwind-button">Share PNG</button>
      </div>
    </header>
    <div id="unwind-stats-content"><p>Loading available years…</p></div>`;
    targetElement.appendChild(statsContainer);
    const yearSelector = statsContainer.querySelector("#unwind-year-selector");
    const contentDiv = statsContainer.querySelector("#unwind-stats-content");
    statsContainer.querySelector("#unwind-share-button").addEventListener("click", shareRecap);
    try {
      const availableYears = await getAvailableYears();
      if (!availableYears.length) {
        contentDiv.innerHTML = "<p>No years with activity are available to generate statistics.</p>"; yearSelector.style.display = "none"; return;
      }
      availableYears.forEach((year) => { const option = document.createElement("option"); option.value = year; option.textContent = year; yearSelector.appendChild(option); });
      yearSelector.addEventListener("change", (event) => generateStatsForYear(Number.parseInt(event.target.value, 10)));
      await generateStatsForYear(availableYears[0]);
    } catch (error) {
      console.error(error); contentDiv.innerHTML = `<p class="unwind-error">Error loading data: ${escapeHtml(error.message)}</p>`;
    }
  }

  if (window.csLib?.PathElementListener) {
    window.csLib.PathElementListener("/stats", "div.container-fluid div.mt-5", renderUnwindStatsSection);
  } else console.error("CommunityScriptsUILibrary (csLib) not found or PathElementListener is missing.");
  console.log("Unwind Plugin fully initialized");
})();
