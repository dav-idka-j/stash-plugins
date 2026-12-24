(async function () {
  "use strict";

  if (window.stashUnwindPluginLoaded) {
    console.log("Unwind Plugin is already loaded");
    return;
  }

  window.stashUnwindPluginLoaded = true;
  console.log("Unwind Plugin started");

  const DEBUG = false;
  const MAX_SECTIONS = 6;
  const MAX_CACHED_YEARS = 4;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const MONTHS_SHORT = MONTHS.map((month) => month.slice(0, 3));
  let librarySummaryPromise = null;
  let libraryDetailsPromise = null;
  let libraryPromise = null;
  const statsCache = new Map();
  let itemIndexCache = new WeakMap();
  let statsRequestId = 0;
  let statsPageId = 0;

  function getCachedStats(year) {
    if (!statsCache.has(year)) return null;
    const stats = statsCache.get(year);
    // Map insertion order provides a small, dependency-free LRU cache.
    statsCache.delete(year);
    statsCache.set(year, stats);
    return stats;
  }

  function cacheStats(year, stats) {
    statsCache.delete(year);
    statsCache.set(year, stats);
    while (statsCache.size > MAX_CACHED_YEARS) {
      statsCache.delete(statsCache.keys().next().value);
    }
  }

  // Load lightweight library data first; relationship-heavy details are merged later.
  const UNWIND_SUMMARY_QUERY = `
    query UnwindSummary {
      findScenes(filter: {per_page: -1}) {
        scenes {
          __typename id title date created_at rating100 o_history play_history
          files { duration }
          paths { screenshot preview }
        }
      }
      findImages(filter: {per_page: -1}) {
        images {
          __typename id created_at
          paths { thumbnail image }
        }
      }
    }
  `;

  const UNWIND_DETAILS_QUERY = `
    query UnwindDetails {
      findScenes(filter: {per_page: -1}) {
        scenes {
          __typename id
          performers { id name image_path }
          tags { id name image_path }
          studio { id name image_path }
        }
      }
      findImages(filter: {per_page: -1}) {
        images {
          __typename id
          performers { id }
          tags { id }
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

  function eventTimestamp(event) {
    return event.timestamp ?? new Date(event.event).getTime();
  }

  // Parse each item's histories once. The resulting event records are reused
  // for year selection, comparisons, streaks, and timeline rendering.
  function getItemIndex(item) {
    const cached = itemIndexCache.get(item);
    if (cached) return cached;
    const byYear = new Map();
    const years = new Set();
    let firstO = null;
    const addHistory = (field, type) => {
      asArray(item[field]).forEach((eventDate) => {
        const date = new Date(eventDate);
        const timestamp = date.getTime();
        if (!Number.isFinite(timestamp)) return;
        const year = date.getFullYear();
        const start = new Date(year, 0, 1);
        const day = Math.floor((date - start) / MS_PER_DAY);
        const event = {
          item, event: eventDate, type, timestamp, key: dateKey(date), year,
          month: date.getMonth(), week: Math.floor(Math.max(0, day) / 7),
        };
        if (!byYear.has(year)) {
          byYear.set(year, { o: [], play: [] });
          years.add(year);
        }
        byYear.get(year)[type].push(event);
        if (type === "o" && (!firstO || timestamp < firstO.timestamp)) firstO = event;
      });
    };
    addHistory("o_history", "o");
    addHistory("play_history", "play");
    const createdDate = new Date(item.created_at);
    const createdAt = createdDate.getTime();
    const releaseMatch = typeof item.date === "string" ? item.date.match(/^\s*(\d{4})/) : null;
    const parsedReleaseYear = releaseMatch ? Number.parseInt(releaseMatch[1], 10) : null;
    const index = {
      byYear, years, firstO,
      createdAt, createdYear: Number.isFinite(createdAt) ? createdDate.getFullYear() : null,
      releaseYear: parsedReleaseYear >= 1900 && parsedReleaseYear <= 2200 ? parsedReleaseYear : null,
    };
    itemIndexCache.set(item, index);
    return index;
  }

  function eventsForYear(items, year, field) {
    const events = [];
    const numericYear = Number(year);
    const type = field === "o_history" ? "o" : "play";
    items.forEach((item) => {
      const yearEvents = getItemIndex(item).byYear.get(numericYear);
      if (yearEvents) yearEvents[type].forEach((event) => events.push(event));
    });
    return events.sort((a, b) => a.timestamp - b.timestamp);
  }

  function seedableRandom(seed) {
    const value = Math.sin(seed) * 10000;
    return value - Math.floor(value);
  }

  function shuffled(values, seed) {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(seedableRandom(seed + index * 101) * (index + 1));
      [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
    }
    return result;
  }

  function getYearImageOrder(stats) {
    if (Array.isArray(stats.yearImageOrder)) return stats.yearImageOrder;
    const year = Number(stats.year) || 0;
    const items = [
      ...asArray(stats.oEvents).map((event) => event.item),
      ...asArray(stats.playEvents).map((event) => event.item),
      ...asArray(stats.scenes).filter((item) => getItemIndex(item).createdYear === year),
      ...asArray(stats.images).filter((item) => getItemIndex(item).createdYear === year),
    ];
    const images = uniqueBy(items, (item) => itemImage(item)).map(itemImage);
    if (stats.totalOCountsImage && !images.includes(stats.totalOCountsImage)) images.unshift(stats.totalOCountsImage);
    stats.yearImageOrder = shuffled(images, year);
    return stats.yearImageOrder;
  }

  function markYearImageUsed(stats, image) {
    if (!image) return;
    if (!stats.usedYearImages) stats.usedYearImages = new Set();
    stats.usedYearImages.add(image);
  }

  function nextYearImage(stats, preferred = null) {
    const images = getYearImageOrder(stats);
    if (!stats.usedYearImages) stats.usedYearImages = new Set();
    const used = stats.usedYearImages;
    if (preferred && !used.has(preferred)) {
      used.add(preferred);
      return preferred;
    }
    if (!images.length) return null;
    const cursor = stats.yearImageCursor || 0;
    for (let offset = 0; offset < images.length; offset++) {
      const index = (cursor + offset) % images.length;
      const image = images[index];
      if (!used.has(image)) {
        used.add(image);
        stats.yearImageCursor = index + 1;
        return image;
      }
    }
    const image = images[cursor % images.length];
    stats.yearImageCursor = cursor + 1;
    return image;
  }

  // =================
  // Data calculations
  // =================

  function calculateGeneralStats(stats, oEvents, scenes, images, year) {
    const newScenes = scenes.filter((scene) => getItemIndex(scene).createdYear === year);
    const newImages = images.filter((image) => getItemIndex(image).createdYear === year);
    const yearImageOrder = getYearImageOrder(stats);
    stats.newScenes = newScenes.length;
    stats.newScenesImage = newScenes[0] ? itemImage(newScenes[0]) : null;
    stats.newImages = newImages.length;
    stats.newImagesImage = newImages[0] ? itemImage(newImages[0]) : null;
    stats.totalOCounts = oEvents.length;
    stats.totalOCountsImage = yearImageOrder[0] || null;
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
    const currentNewScenes = scenes.filter((scene) => getItemIndex(scene).createdYear === year).length;
    const previousNewScenes = scenes.filter((scene) => getItemIndex(scene).createdYear === previousYear).length;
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
      if (Number.isInteger(event.month) && Number.isInteger(event.week)) {
        target[event.month]++;
        activeWeeks.add(event.week);
        return;
      }
      const date = new Date(eventTimestamp(event));
      if (!Number.isFinite(date.getTime())) return;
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
      const createdYear = getItemIndex(event.item).createdYear;
      if (createdYear === null) return;
      const group = createdYear === year ? groups.current : groups.older;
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
      const releaseYear = getItemIndex(event.item).releaseYear;
      if (!releaseYear) { missingCount++; return; }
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
      data: chartCounts.map((entry) => entry.count), topYear: top.year, topCount: top.count,
      topItems: top.items.slice(0, 4), missingCount,
    };
  }

  function calculateStreaks(stats, oEvents, year) {
    const byDay = new Map();
    oEvents.forEach((event) => {
      const key = event.key || dateKey(event.event);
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

  function calculateTagStats(stats, scenes, images, oEvents, previousOEvents) {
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
      entry.byMonth[Number.isInteger(event.month) ? event.month : new Date(event.event).getMonth()]++;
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
      return {
        id: entry.id, name: entry.name, image_path: entry.image_path || entry.representativeImage,
        rawOCount: entry.rawOCount, byMonth: entry.byMonth,
        contributingItems: entry.contributingItems.size, weightedScore: entry.rawOCount * weight,
        isNew: entry.previousCount === 0 && outsideTagCount === 0,
      };
    });
    result.sort((a, b) => b.weightedScore - a.weightedScore || b.rawOCount - a.rawOCount || a.name.localeCompare(b.name));
    stats.topTags = result.slice(0, 5);
    stats.top3Tags = result.slice(0, 3);
  }

  function calculateSessions(stats, playEvents, oEvents) {
    const source = playEvents.length ? playEvents : oEvents;
    // eventsForYear already returns events in chronological order.
    const sorted = source;
    const sessions = [];
    let session = [];
    sorted.forEach((event) => {
      const time = eventTimestamp(event);
      if (session.length && time - eventTimestamp(session[session.length - 1]) > 2 * 60 * 60 * 1000) {
        if (session.length) sessions.push(session);
        session = [];
      }
      session.push(event);
    });
    if (session.length) sessions.push(session);
    const durations = [];
    sessions.forEach((events) => {
      if (events.length < 2) return;
      const start = eventTimestamp(events[0]);
      const end = eventTimestamp(events[events.length - 1]);
      if (end > start) durations.push((end - start) / 1000);
    });
    stats.sessionDurations = durations;
  }

  function calculateSleeperHits(stats, scenes, year) {
    const threshold = 365 * MS_PER_DAY;
    stats.sleeperHits = scenes.map((scene) => {
      const index = getItemIndex(scene);
      const firstEvent = index.firstO;
      if (!firstEvent || !Number.isFinite(index.createdAt)) return null;
      const first = firstEvent.timestamp;
      if (firstEvent.year !== year || first - index.createdAt < threshold) return null;
      return { ...scene, firstOAt: first, ageDays: Math.floor((first - index.createdAt) / MS_PER_DAY), image_path: itemImage(scene) };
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
      if (!studios.has(studio.id)) studios.set(studio.id, { ...studio, count: 0, scenes: new Set(), media: null });
      const entry = studios.get(studio.id);
      entry.count++;
      entry.scenes.add(event.item.id);
      if (!entry.media && itemImage(event.item)) entry.media = event.item;
    });
    stats.topStudios = Array.from(studios.values())
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5)
      .map((studio) => ({ ...studio, sceneCount: studio.scenes.size, scenes: undefined }));
  }

  function profileCandidate(name, eligible, strength, stats) {
    return { name, eligible, score: eligible ? 100 + strength : strength / 10, stats };
  }

  function calculateStashProfile(stats, oEvents, playEvents, newScenes, newImages, year) {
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
    const createdYear = (item) => getItemIndex(item).createdYear;
    let recentCount = 0;
    let olderCount = 0;
    events.forEach((event) => {
      const itemYear = createdYear(event.item);
      if (itemYear === selectedYear) recentCount++;
      else if (itemYear && itemYear < selectedYear) olderCount++;
    });
    const recent = activityCount ? recentCount / activityCount : 0;
    const older = activityCount ? olderCount / activityCount : 0;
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
    const shortSessionCount = durations.filter((duration) => duration < 300).length;
    const longSessionCount = durations.filter((duration) => duration > 1800).length;
    const shortVideoCount = durationEvents.filter((event) => itemDuration(event.item) < 30).length;
    const longVideoCount = durationEvents.filter((event) => itemDuration(event.item) > 3600).length;
    const lowRatingCount = ratedEvents.filter((event) => event.item.rating100 <= 40).length;
    const topPerformer = Array.from(performers.values()).sort((a, b) => b.count - a.count)[0] || null;
    const topTag = Array.from(tags.values()).sort((a, b) => b.count - a.count)[0] || null;
    const candidates = [
      // A year focused on growing the library.
      profileCandidate("The Curator", added >= 3 && added > activityCount * 0.75,
        Math.min(100, added * 5 + (added / activityDenominator) * 20),
        [additionStats, ...additionBreakdown]),
      // Lots of plays from an established collection.
      profileCandidate("The Back-Catalog Buff", activityCount >= 5 && added < activityCount * 0.5,
        Math.min(100, activityCount * 2 + (1 - added / activityDenominator) * 30),
        [activityStats, `${pct(older)} from older additions`, additionStats]),
      // High variety across scenes, performers, and tags.
      profileCandidate("The Explorer", uniqueCount >= 8 && repeatShare < 0.6,
        Math.min(100, uniqueCount * 3 + (1 - repeatShare) * 30),
        [uniqueStats, `${pct(1 - repeatShare)} one-time scenes`, `${performers.size} performers · ${tags.size} tags`]),
      // A strong repeat-favorite streak.
      profileCandidate("The Comfort Rewatcher", activityCount >= 5 && repeatShare >= 0.5,
        Math.min(100, repeatShare * 100 + activityCount),
        [activityStats, `${pct(repeatShare)} repeat activity`, uniqueStats]),
      // A busy year for both collecting and viewing.
      profileCandidate("The All-Rounder", added >= 3 && activityCount >= 5 && added / activityDenominator >= 0.25 && added / activityDenominator <= 2,
        Math.min(100, Math.min(added, activityCount) * 5 + 30),
        [additionStats, activityStats]),
      // A quieter year across both measures.
      profileCandidate("The Casual Browser", added < 5 && activityCount < 10,
        50 + Math.max(0, 10 - activityCount) * 2 + Math.max(0, 5 - added) * 2,
        [additionStats, activityStats]),
      // Activity concentrated in particular interests.
      profileCandidate("The Specialist", topPerformerShare >= 0.3 || topTagShare >= 0.3,
        Math.min(100, Math.max(topPerformerShare, topTagShare) * 150),
        [`${pct(Math.max(topPerformerShare, topTagShare))} top-interest share`,
          topPerformer ? `${topPerformer.name}: ${topPerformer.count}` : null,
          topTag ? `${topTag.name}: ${topTag.count}` : null].filter(Boolean)),
      // Plays skewed toward newer additions.
      profileCandidate("The New-Arrival Fan", recent >= 0.5 && activityCount >= 3, recent * 100,
        [`${pct(recent)} from ${selectedYear} additions`, `${recentCount} recent activities`, additionStats]),
      // Plays skewed toward older parts of the collection.
      profileCandidate("The Nostalgia Replayer", older >= 0.5 && activityCount >= 3, older * 100,
        [`${pct(older)} from older additions`, `${olderCount} older-library activities`]),
      // A lot of short (< 5 min) sessions.
      profileCandidate("The Quickie", durations.length >= 3 && shortSessionShare >= 0.5, shortSessionShare * 100,
        [`${pct(shortSessionShare)} sessions under 5 min`, `${shortSessionCount} short sessions`, `${durations.length} timed sessions`]),
      // A lot of long (> 30 min) sessions.
      profileCandidate("The Marathoner", durations.length >= 3 && longSessionShare >= 0.25, longSessionShare * 200,
        [`${pct(longSessionShare)} sessions over 30 min`, `${longSessionCount} long sessions`, `${durations.length} timed sessions`]),
      // Preferred short content (< 30 sec).
      profileCandidate("The iPad Kid", durationEvents.length >= 3 && shortVideoShare >= 0.5, shortVideoShare * 100,
        [`${pct(shortVideoShare)} videos under 30 sec`, `${shortVideoCount} short videos`, `${durationEvents.length} videos with durations`]),
      // Preferred long content (> 1 hour).
      profileCandidate("The Cinephile", durationEvents.length >= 3 && longVideoShare >= 0.25, longVideoShare * 200,
        [`${pct(longVideoShare)} videos over 1 hour`, `${longVideoCount} long videos`, `${durationEvents.length} videos with durations`]),
      // A high percentage of low scores.
      profileCandidate("The Critic", ratedEvents.length >= 3 && lowRatingShare >= 0.4, lowRatingShare * 100,
        [`${pct(lowRatingShare)} rated 40 or below`, `${lowRatingCount} low-rated scenes`, `${ratedEvents.length} rated scenes`]),
      // Tagged a lot for the releases of this year.
      profileCandidate("The Librarian", tags.size >= 10 && averageTags >= 3,
        Math.min(100, tags.size * 3 + averageTags * 5),
        [`${tags.size} tags`, `${averageTags.toFixed(1)} tags/item`]),
    ];
    candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    let selected = candidates[0];
    if (!selected.eligible) {
      // A mix of collecting and viewing without a stronger pattern.
      selected = profileCandidate("The All-Rounder", true, 20, [additionStats, activityStats]);
      const index = candidates.findIndex((candidate) => candidate.name === selected.name);
      if (index >= 0) candidates[index] = selected;
      candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    }
    stats.stashProfile = { ...selected,
      alternatives: candidates.filter((candidate) => candidate.name !== selected.name).slice(0, 2),
      metricLabel: useOCounts ? "Big Os" : "Plays" };
  }

  function buildTimeline(stats, oEvents) {
    stats.timeline = Array(12).fill(0).map(() => []);
    oEvents.forEach((event) => stats.timeline[Number.isInteger(event.month) ? event.month : new Date(event.event).getMonth()].push(event));
  }

  const SECTION_IDS = [
    "profile", "comparison", "motion", "tags", "media", "performers", "streaks",
    "libraryAge", "releaseEra", "sleeperHits", "deepCuts", "guiltyPleasures", "studios", "timeline",
  ];

  function createStatsBuilder(data, year, withInterestScores = false) {
    const scenes = data?.findScenes?.scenes || [];
    const images = data?.findImages?.images || [];
    const oEvents = eventsForYear(scenes, year, "o_history");
    const playEvents = eventsForYear(scenes, year, "play_history");
    const stats = { year, scenes, images, oEvents, playEvents };
    calculateGeneralStats(stats, oEvents, scenes, images, year);
    buildTimeline(stats, oEvents);

    let previousEventsLoaded = false;
    let previousOEvents = [];
    let previousPlayEvents = [];
    let topEntitiesCalculated = false;
    let sessionsCalculated = false;
    const calculated = new Set(["research", "timeline"]);
    const ensurePreviousEvents = () => {
      if (previousEventsLoaded) return;
      previousOEvents = eventsForYear(scenes, year - 1, "o_history");
      previousPlayEvents = eventsForYear(scenes, year - 1, "play_history");
      previousEventsLoaded = true;
    };
    const ensureTopEntities = () => {
      if (topEntitiesCalculated) return;
      calculateTopEntities(stats, oEvents, playEvents);
      topEntitiesCalculated = true;
    };
    const ensureSessions = () => {
      if (sessionsCalculated) return;
      calculateSessions(stats, playEvents, oEvents);
      sessionsCalculated = true;
    };
    const ensureSection = (id) => {
      if (calculated.has(id)) return;
      switch (id) {
        case "profile":
          ensureSessions();
          calculateStashProfile(stats, oEvents, playEvents,
            stats.newScenesItems || [], stats.newImagesItems || [], year);
          break;
        case "comparison":
          ensurePreviousEvents();
          calculateYearOverYear(stats, scenes, oEvents, playEvents, previousOEvents, previousPlayEvents, year);
          break;
        case "motion": calculateMonthlyMomentum(stats, oEvents, playEvents); break;
        case "tags":
          ensurePreviousEvents();
          calculateTagStats(stats, scenes, images, oEvents, [...previousOEvents, ...previousPlayEvents]);
          break;
        case "media":
        case "performers": ensureTopEntities(); break;
        case "streaks": calculateStreaks(stats, oEvents, year); break;
        case "libraryAge": calculateLibraryAgeSplit(stats, oEvents, playEvents, year); break;
        case "releaseEra": calculateReleaseEra(stats, oEvents, playEvents); break;
        case "sleeperHits": calculateSleeperHits(stats, scenes, year); break;
        case "deepCuts": calculateDeepCuts(stats, scenes, images, oEvents); break;
        case "guiltyPleasures": calculateGuiltyPleasures(stats, oEvents); break;
        case "studios": calculateStudios(stats, oEvents); break;
        case "timeline": break;
        default: return;
      }
      calculated.add(id);
    };
    const ensureAll = () => SECTION_IDS.forEach(ensureSection);
    Object.defineProperty(stats, "ensureSection", { value: ensureSection, enumerable: false });
    if (withInterestScores) stats.lightweightInterests = calculateLightweightInterests(stats);
    return { stats, ensureSection, ensureAll };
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
    const title = titleOf(item);
    const fallback = `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`;
    return `<a href="${entityUrl(type === "Image" ? "images" : "scenes", item.id)}" class="unwind-clickable unwind-media-card unwind-hover-lift ${extraClass}">
      <div class="unwind-media-visual unwind-preview ${image ? "" : "no-image"}" ${preview ? `data-preview="${escapeHtml(preview)}" data-kind="${type}"` : ""} style="${imageStyle(image)}">
        ${image ? "" : fallback}${label ? `<span class="unwind-media-label">${renderContent(label)}</span>` : ""}
      </div><div class="unwind-media-card-body"><strong title="${escapeHtml(title)}">${escapeHtml(title)}</strong>
      ${meta ? `<span>${renderContent(meta)}</span>` : ""}</div></a>`;
  }

  function kpi(label, value, meta = "", image = null, hover = false) {
    return `<div class="unwind-kpi-tile${image ? " unwind-kpi-tile-with-image" : ""}${hover ? " unwind-hover-lift" : ""}"${image ? ` style="${imageStyle(image)}"` : ""}><div class="unwind-kpi-label">${renderContent(label)}</div>
      <div class="unwind-kpi-value">${value}</div>${meta ? `<div class="unwind-kpi-meta">${meta}</div>` : ""}</div>`;
  }

  // =================
  // Section renderers
  // =================

  function renderGeneralStats(stats) {
    markYearImageUsed(stats, stats.newScenesImage);
    markYearImageUsed(stats, stats.newImagesImage);
    const boxes = [
      { title: SCENE_ICON, subtitle: "Added", value: stats.newScenes, image: stats.newScenesImage, empty: "No new scenes" },
      { title: O_COUNT_SYMBOL, subtitle: "Achieved", value: stats.totalOCounts, image: nextYearImage(stats), empty: `No ${O_COUNT_SYMBOL}` },
      { title: IMAGE_ICON, subtitle: "Added", value: stats.newImages, image: stats.newImagesImage, empty: "No new images" },
    ];
    return section("research-material", "Annual Inventory", "",
      `<div class="stat-box-container">${boxes.map((box) => `<div class="stat-box unwind-hover-lift ${box.image ? "" : "no-image"}" style="${imageStyle(box.image)}">
        <div class="stat-box-overlay">${box.image ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}
        <div class="stat-box-value">${box.value}</div><div class="stat-box-title">${box.title}</div>
        <div class="stat-box-subtitle">${box.value ? box.subtitle : box.empty}</div></div></div>`).join("")}</div>`);
  }

  function renderYearOverYear(stats) {
    const data = stats.yearOverYear;
    if (!data) return "";
    const delta = (metric, label, imageProvider = () => null) => {
      if (!metric) return "";
      const image = imageProvider();
      const difference = formatNumber(metric.delta);
      const numericDifference = Number(difference);
      const sign = numericDifference > 0 ? "+" : "";
      const className = numericDifference > 0 ? "up" : numericDifference < 0 ? "down" : "flat";
      const percent = metric.pct !== null ? ` (${sign}${metric.pct}%)` : "";
      return kpi(label, formatNumber(metric.current), `<span class="unwind-delta unwind-delta-${className}">${sign}${difference}${percent}</span> vs ${data.previousYear}`, image, true);
    };
    const riser = (label, entity, falling = false, imageProvider = () => null) => {
      if (!entity) return "";
      const image = imageProvider(entity.image_path);
      const tileImage = image || entity.image_path;
      return `<div class="unwind-kpi-tile unwind-riser-tile unwind-hover-lift${tileImage ? " unwind-kpi-tile-with-image" : ""}"${tileImage ? ` style="${imageStyle(tileImage)}"` : ""}><div class="unwind-kpi-label">${label}</div>
        <div class="unwind-kpi-value unwind-kpi-value-text">${escapeHtml(entity.name)}</div>
        <div class="unwind-kpi-meta"><span class="unwind-delta ${falling ? "unwind-delta-down" : "unwind-delta-up"}">${falling ? "−" : "+"}${entity.diff}</span> · ${entity.previous} → ${entity.current} ${O_COUNT_SYMBOL}</div></div>`;
    };
    return section("then-and-now", "Then & Now", "",
      `<div class="unwind-kpi-grid unwind-then-now-grid">${delta(data.oCounts, htmlContent(O_COUNT_SYMBOL), () => nextYearImage(stats))}${delta(data.plays, htmlContent(PLAY_SYMBOL), () => nextYearImage(stats))}
      ${data.averageRating ? delta(data.averageRating, "Avg rating", () => nextYearImage(stats)) : ""}${riser("Rising performer", data.risingPerformer, false, (preferred) => nextYearImage(stats, preferred))}
      ${riser("Rising tag", data.risingTag, false, (preferred) => nextYearImage(stats, preferred))}${riser("Biggest tag drop", data.fallingTag, true, (preferred) => nextYearImage(stats, preferred))}</div>`);
  }

  function renderMonthlyMomentum(stats) {
    const data = stats.monthlyMomentum;
    if (!data || (!data.activeWeeks && !data.monthlyOCounts.some(Boolean) && !data.monthlyPlays.some(Boolean))) return "";
    const busiest = data.busiestMonth;
    return section("a-year-in-motion", "A Year in Motion", "",
      `<div class="unwind-kpi-grid unwind-kpi-grid-compact">${kpi("Busiest month", busiest ? escapeHtml(busiest.name) : "N/A", "", nextYearImage(stats), true)}
      ${kpi("Active weeks", data.activeWeeks, "", nextYearImage(stats), true)}${kpi("Avg / active week", data.avgOsPerActiveWeek.toFixed(1), "", nextYearImage(stats), true)}</div>
      <div class="unwind-chart-wrapper"><canvas id="monthly-momentum-chart" aria-label="Monthly plays and Big Os"></canvas></div>`);
  }

  function renderStreaks(stats) {
    const streak = stats.longestStreak;
    const dry = stats.longestDrySpell;
    if (!streak?.length && !dry?.length) return "";
    const year = Number(stats.year) || dateYear(streak?.start) || dateYear(dry?.start) || new Date().getFullYear();
    const eventsByDay = new Map();
    asArray(streak?.events).forEach((event) => {
      const key = dateKey(event.event);
      if (!key) return;
      if (!eventsByDay.has(key)) eventsByDay.set(key, []);
      eventsByDay.get(key).push(event);
    });
    const inRange = (data, key) => {
      if (!data?.length || !data.start || !data.end) return false;
      const start = dateKey(data.start);
      const end = dateKey(data.end);
      return start && end && key >= start && key <= end;
    };
    const formatDays = (data) => `${data.length} ${data.length === 1 ? "day" : "days"}`;
    const weekdays = ["S", "M", "T", "W", "T", "F", "S"];
    const months = Array.from({ length: 12 }, (_, month) => {
      const days = Array.from({ length: new Date(year, month, 1).getDay() }, () => null);
      const dayCount = new Date(year, month + 1, 0).getDate();
      for (let day = 1; day <= dayCount; day++) days.push(day);
      while (days.length < 42) days.push(null);
      const cells = days.map((day) => {
        if (!day) return `<span class="streak-calendar-day is-empty" aria-hidden="true"></span>`;
        const date = new Date(year, month, day);
        const key = dateKey(date);
        const isBest = inRange(streak, key);
        const isDry = !isBest && inRange(dry, key);
        if (!isBest && !isDry) return `<span class="streak-calendar-day"></span>`;
        const events = isBest ? eventsByDay.get(key) || [] : [];
        const titles = events.map((event) => titleOf(event.item));
        const images = uniqueBy(events, (event) => event.item.id).map((event) => itemImage(event.item)).filter(Boolean).slice(0, 3);
        const label = `${formatDate(date)} · ${isBest ? "Best streak" : "Dry spell"}${titles.length ? ` · ${titles.join(", ")}` : ""}`;
        return `<span class="streak-calendar-day ${isBest ? "is-best" : "is-dry"}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" tabindex="0">
          ${images.length ? `<span class="streak-calendar-preview">${images.map((image) => `<img src="${escapeHtml(image)}" alt="">`).join("")}</span>` : ""}</span>`;
      }).join("");
      return `<div class="streak-calendar-month"><h4>${MONTHS[month]}</h4>
        <div class="streak-calendar-weekdays">${weekdays.map((day) => `<span>${day}</span>`).join("")}</div>
        <div class="streak-calendar-days">${cells}</div></div>`;
    }).join("");
    const legend = [
      streak?.length ? `<div class="streak-calendar-legend-item"><span class="streak-legend-dot streak-green"></span><span><strong>Best streak</strong> · ${formatDays(streak)} · ${formatShortDate(streak.start)} – ${formatShortDate(streak.end)}</span></div>` : "",
      dry?.length ? `<div class="streak-calendar-legend-item"><span class="streak-legend-dot streak-red"></span><span><strong>Dry spell</strong> · ${formatDays(dry)} · ${formatShortDate(dry.start)} – ${formatShortDate(dry.end)}</span></div>` : "",
    ].join("");
    return section("anticipation-and-release", "Anticipation & Release", "",
      `<div class="streak-calendar-legend">${legend}</div><div class="streak-calendar">${months}</div>`);
  }

  function renderLibraryAgeSplit(stats) {
    const data = stats.libraryAgeSplit;
    if (!data) return "";
    const renderItems = (items, label) => `<div class="unwind-media-grid unwind-library-age-grid">${items.map((item) =>
      mediaCard(item, label, htmlContent(`${item.count} ${metricIcon(data.metricLabel)}`), "unwind-featured-card unwind-library-age-card")).join("")}</div>`;
    return section("old-favourites-new-additions", "Old Favourites vs. New Additions", "",
      `<div class="unwind-split-wrapper"><div class="unwind-split-legend"><span><strong>${data.newPct}%</strong> New this year (${data.newCount})</span><span><strong>${data.backPct}%</strong> Back catalog (${data.backCount})</span></div>
      <div class="unwind-split-bar" role="img" aria-label="${data.newPct}% new this year, ${data.backPct}% back catalog"><div class="unwind-split-bar-new" style="width:${data.newPct}%"></div><div class="unwind-split-bar-back" style="width:${data.backPct}%"></div></div></div>
      <div class="unwind-spotlight-grid"><div><h4 class="unwind-subheading">New additions</h4>${data.newItems.length ? renderItems(data.newItems, "New") : `<p class="unwind-empty">No new additions in this activity.</p>`}</div>
      <div><h4 class="unwind-subheading">Old favourites</h4>${data.oldItems.length ? renderItems(data.oldItems, "Back catalog") : `<p class="unwind-empty">No back-catalog activity.</p>`}</div></div>`);
  }

  function renderReleaseEra(stats) {
    const data = stats.releaseEra;
    if (!data) return "";
    const highlightImage = itemImage(data.topItems[0]) || nextYearImage(stats);
    const renderItems = (items) => `<div class="unwind-media-grid unwind-release-media-grid">${items.map((item) =>
      mediaCard(item, "", "", "unwind-featured-card unwind-release-media-card")).join("")}</div>`;
    return section("release-era", "Release Era Breakdown", "",
      `<div class="unwind-chart-wrapper"><canvas id="release-era-chart" aria-label="Big Os by release year"></canvas></div>
      <div class="unwind-release-highlight">${kpi("Most represented release year", data.topYear, "", highlightImage, true)}</div>
      ${data.topItems.length ? renderItems(data.topItems) : `<p class="unwind-empty">No dated media for this year.</p>`}
      ${data.missingCount ? `<p class="unwind-footnote">Excludes ${data.missingCount} ${metricIcon(data.metricLabel)} without a valid release date.</p>` : ""}`);
  }

  function renderStashProfile(stats) {
    const profile = stats.stashProfile;
    if (!profile) return "";
    const renderCandidate = (candidate, index) => {
      const image = nextYearImage(stats);
      return `<div class="unwind-profile-candidate unwind-hover-lift ${index === 0 ? "is-winner" : ""} ${image ? "" : "no-image"}" style="${imageStyle(image)}">
        <div class="unwind-profile-candidate-overlay">
          <div class="unwind-profile-rank">#${index + 1}</div><h4 title="${escapeHtml(candidate.name)}">${escapeHtml(candidate.name)}</h4>
          <div class="unwind-profile-stats">${candidate.stats.map((stat) => `<span>${renderContent(stat)}</span>`).join("")}</div>
        </div></div>`;
    };
    return section("stash-profile", "Stash Profile", "",
      `<div class="unwind-profile-grid">${[profile, ...profile.alternatives].map(renderCandidate).join("")}</div>`);
  }

  function renderTagStats(stats) {
    if (!stats.topTags?.length) return "";
    const topThree = stats.top3Tags.map((tag, index) => {
      const image = nextYearImage(stats, tag.image_path || tag.image || null);
      return `<a href="${entityUrl("tags", tag.id)}" class="unwind-clickable unwind-tag-card unwind-hover-lift ${image ? "" : "no-image"}" style="${imageStyle(image)}">
        <span class="unwind-tag-rank">#${index + 1}</span><span class="unwind-tag-card-overlay">
        ${image ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}
        <strong title="${escapeHtml(tag.name)}">${escapeHtml(tag.name)}</strong>${tag.isNew ? " <span class=\"unwind-new-badge\">New</span>" : ""}
        <span class="unwind-tag-card-stats">${renderContent(htmlContent(`${tag.rawOCount} ${O_COUNT_SYMBOL} · ${tag.contributingItems} items${tag.isNew ? " · only this year" : ""}`))}</span>
        <span class="unwind-tag-card-score">Weighted score: ${tag.weightedScore.toFixed(1)}</span></span></a>`;
    }).join("");
    return section("tag-trends", "Tag Trends", "",
      `<div class="unwind-tag-highlights">${topThree}</div><div class="unwind-chart-wrapper"><canvas id="tag-trends-chart" aria-label="Monthly tag trends"></canvas></div>`);
  }

  function renderTopPerformers(stats) {
    if (!stats.topPerformers?.length) return "";
    const cards = stats.topPerformers.map((performer, index) => {
      const image = nextYearImage(stats, performer.image_path || performer.image || null);
      const scenes = `${performer.itemCount} ${performer.itemCount === 1 ? "scene" : "scenes"}`;
      return `<a href="${entityUrl("performers", performer.id)}" class="unwind-clickable unwind-media-card unwind-hover-lift unwind-top-media-card unwind-top-performer-card unwind-featured-card">
        <div class="unwind-media-visual ${image ? "" : "no-image"}" style="${imageStyle(image)}">
        ${image ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}<span class="unwind-media-label">#${index + 1}</span></div>
        <div class="unwind-media-card-body"><strong title="${escapeHtml(performer.name)}">${escapeHtml(performer.name)}</strong>
        <span>${renderContent(htmlContent(`${performer.count} ${metricIcon(stats.activityMetric)} · ${scenes}`))}</span></div></a>`;
    }).join("");
    return section("top-performers", "Top Performers", "",
      `<div class="unwind-media-grid unwind-top-media-grid unwind-top-performer-grid">${cards}</div>`);
  }

  function renderTopMedia(stats) {
    if (!stats.topMedia?.length) return "";
    return section("top-media", "Top Media", "",
      `<div class="unwind-media-grid unwind-top-media-grid">${stats.topMedia.map((media, index) => mediaCard(media, `#${index + 1}`,
        htmlContent(`${media.count} ${metricIcon(stats.activityMetric)}${media.play_count ? ` · ${media.play_count} ${PLAY_SYMBOL}` : ""}`), "unwind-top-media-card unwind-featured-card")).join("")}</div>`);
  }

  function renderSleeperHits(stats) {
    if (!stats.sleeperHits?.length) return "";
    return section("sleeper-hits", "Sleeper Hits", "",
      `<div class="unwind-media-grid unwind-top-media-grid unwind-sleeper-hits-grid">${stats.sleeperHits.map((scene, index) =>
        mediaCard(scene, `#${index + 1}`, htmlContent(`${scene.ageDays} days waiting · First ${O_COUNT_SYMBOL} ${formatDate(scene.firstOAt)}`), "unwind-top-media-card unwind-sleeper-hit-card unwind-featured-card")).join("")}</div>`);
  }

  function renderDeepCuts(stats) {
    if (!stats.deepCuts?.length) return "";
    const cards = stats.deepCuts.map((cut, index) => {
      const item = cut.bestItem;
      const image = itemImage(item);
      const preview = itemPreview(item);
      const type = cut.kind === "tag" ? "tags" : "performers";
      const kind = cut.kind === "tag" ? "Tag" : "Performer";
      return `<a href="${entityUrl(type, cut.id)}" class="unwind-clickable unwind-media-card unwind-hover-lift unwind-featured-card unwind-deep-cut-card">
        <div class="unwind-media-visual unwind-preview ${image ? "" : "no-image"}" ${preview ? `data-preview="${escapeHtml(preview)}" data-kind="${itemType(item)}"` : ""} style="${imageStyle(image)}">
        ${image ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}<span class="unwind-media-label">#${index + 1} · ${kind}</span></div>
        <div class="unwind-media-card-body"><strong title="${escapeHtml(cut.name)}">${escapeHtml(cut.name)}</strong>
        <span>${renderContent(htmlContent(`${cut.bestItemCount} ${O_COUNT_SYMBOL} on “${escapeHtml(titleOf(item))}” · ${cut.libraryCount} in library`))}</span></div></a>`;
    }).join("");
    return section("deep-cuts", "Deep Cuts", "Big Os from your least-represented tags and performers",
      `<div class="unwind-media-grid unwind-deep-cut-grid">${cards}</div>`);
  }

  function renderGuiltyPleasures(stats) {
    if (!stats.guiltyPleasures?.length) return "";
    return section("guilty-pleasures", "Guilty Pleasure of the Year", `Low-rated scenes (40 or below) with at least two ${O_COUNT_SYMBOL}`,
      `<div class="unwind-media-grid">${stats.guiltyPleasures.map((scene) =>
        mediaCard(scene, htmlContent(`${scene.count} ${O_COUNT_SYMBOL}`), `Rating ${scene.rating100}/100`)).join("")}</div>`);
  }

  function renderStudios(stats) {
    if (!stats.topStudios?.length) return "";
    const cards = stats.topStudios.map((studio, index) => {
      const logoUrl = studio.image_path || studio.image || null;
      const logo = logoUrl && !/[?&]default=true(?:&|$)/i.test(logoUrl) ? logoUrl : null;
      const media = studio.media;
      const background = itemImage(media) || logo;
      const preview = itemPreview(media);
      const scenes = `${studio.sceneCount} ${studio.sceneCount === 1 ? "scene" : "scenes"}`;
      return `<a href="${entityUrl("studios", studio.id)}" class="unwind-clickable unwind-media-card unwind-hover-lift unwind-top-media-card unwind-featured-card unwind-studio-card">
        <div class="unwind-media-visual unwind-preview ${background ? "" : "no-image"}" ${preview ? `data-preview="${escapeHtml(preview)}" data-kind="${itemType(media)}"` : ""} style="${imageStyle(background)}">
        ${background ? "" : `<span class="unwind-image-fallback" aria-hidden="true">✦</span>`}<span class="unwind-media-label">#${index + 1}</span>
        ${logo ? `<img class="unwind-studio-logo" src="${escapeHtml(logo)}" alt="" loading="lazy">` : ""}</div>
        <div class="unwind-media-card-body"><strong title="${escapeHtml(studio.name)}">${escapeHtml(studio.name)}</strong>
        <span>${renderContent(htmlContent(`${studio.count} ${O_COUNT_SYMBOL} · ${scenes}`))}</span></div></a>`;
    }).join("");
    return section("favourite-studios", "Favourite Studios", "",
      `<div class="unwind-media-grid unwind-top-media-grid unwind-studios-grid">${cards}</div>`);
  }

  function renderTimeline(stats) {
    if (!stats.totalOCounts) return "";
    const dateLabels = new Map();
    const dateLabel = (event) => {
      const key = event.key || dateKey(event.event);
      if (!dateLabels.has(key)) dateLabels.set(key, formatShortDate(event.event));
      return dateLabels.get(key);
    };
    const renderTimelineScreenshotGrid = (events) => {
      const cards = [];
      events.forEach((event) => {
        const item = event.item;
        const image = itemImage(item);
        if (!image) return;
        const preview = itemPreview(item);
        cards.push(`<a href="${itemUrl(item)}" class="unwind-clickable unwind-media-tile unwind-hover-lift timeline-screenshot-item unwind-preview" ${preview ? `data-preview="${escapeHtml(preview)}" data-kind="${itemType(item)}"` : ""}>
          <img class="timeline-screenshot-image" src="${escapeHtml(image)}" loading="lazy" decoding="async" alt="">
          <span class="timeline-item-overlay unwind-text-shadow">${dateLabel(event)}</span>
        </a>`);
      });
      return cards.length ? `<div class="unwind-media-grid">${cards.join("")}</div>` : "";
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
    return section("monthly-journey", "A Journey Through the Months", "", `<ul class="timeline">${months}</ul>`);
  }

  // =================
  // Charts and previews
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

  // =================
  // Data loading
  // =================

  function validateLibraryResponse(data) {
    if (!data?.findScenes || !data?.findImages) throw new Error("Stash returned an unexpected library response");
    return data;
  }

  function invalidateLibraryCache() {
    librarySummaryPromise = null;
    libraryDetailsPromise = null;
    libraryPromise = null;
    statsCache.clear();
    itemIndexCache = new WeakMap();
    // Prevent an older page's in-flight request from populating the new cache.
    statsRequestId++;
  }

  async function loadLibrarySummary() {
    if (!librarySummaryPromise) {
      const request = window.csLib.callGQL({ query: UNWIND_SUMMARY_QUERY }).then(validateLibraryResponse);
      librarySummaryPromise = request;
      request.catch(() => {
        if (librarySummaryPromise === request) librarySummaryPromise = null;
      });
    }
    return librarySummaryPromise;
  }

  async function loadLibraryDetails() {
    if (!libraryDetailsPromise) {
      const request = window.csLib.callGQL({ query: UNWIND_DETAILS_QUERY }).then(validateLibraryResponse);
      libraryDetailsPromise = request;
      request.catch(() => {
        if (libraryDetailsPromise === request) libraryDetailsPromise = null;
      });
    }
    return libraryDetailsPromise;
  }

  function mergeLibraryDetails(summary, details) {
    const mergeItems = (summaryItems, detailItems) => {
      const detailsById = new Map((detailItems || []).map((item) => [String(item.id), item]));
      return (summaryItems || []).map((item) => {
        const detail = detailsById.get(String(item.id));
        if (!detail) return item;
        // Preserve object identity so indexes built from the summary remain valid.
        Object.assign(item, {
          performers: detail.performers || [], tags: detail.tags || [], studio: detail.studio || null,
        });
        return item;
      });
    };
    return {
      findScenes: { ...summary.findScenes,
        scenes: mergeItems(summary.findScenes.scenes, details.findScenes.scenes) },
      findImages: { ...summary.findImages,
        images: mergeItems(summary.findImages.images, details.findImages.images) },
    };
  }

  async function loadLibrary() {
    if (!libraryPromise) {
      const request = loadLibrarySummary().then((summary) =>
        loadLibraryDetails().then((details) => mergeLibraryDetails(summary, details)));
      libraryPromise = request;
      request.catch(() => {
        if (libraryPromise === request) libraryPromise = null;
      });
    }
    return libraryPromise;
  }

  async function getAvailableYears() {
    const data = await loadLibrarySummary();
    const years = new Set();
    (data.findScenes.scenes || []).forEach((scene) => {
      getItemIndex(scene).years.forEach((year) => years.add(year));
    });
    const current = new Date().getFullYear();
    return Array.from(years).filter((year) => year <= current).sort((a, b) => b - a);
  }

  function calculateLightweightInterests(stats) {
    const scenes = asArray(stats.scenes);
    const oEvents = asArray(stats.oEvents);
    const playEvents = asArray(stats.playEvents);
    const year = Number(stats.year);
    const useOCounts = oEvents.length > 0;
    const activeWeeks = new Set();
    const activeODays = new Set();
    const media = new Map();
    const performers = new Map();
    const tags = new Map();
    const studios = new Set();
    const releaseYears = new Map();
    let currentAge = 0;
    let olderAge = 0;
    const addCount = (map, key) => map.set(key, (map.get(key) || 0) + 1);
    const topFiveTotal = (map, getter = (value) => value) => {
      const top = [];
      map.forEach((value) => {
        const count = getter(value);
        if (top.length < 5) {
          top.push(count);
          top.sort((a, b) => b - a);
        } else if (count > top[4]) {
          top[4] = count;
          top.sort((a, b) => b - a);
        }
      });
      return sum(top);
    };
    const recordActive = (event) => {
      if (event.type === "o" && event.key) activeODays.add(event.key);
      if (Number.isInteger(event.week)) {
        activeWeeks.add(event.week);
        return;
      }
      const date = new Date(eventTimestamp(event));
      if (!Number.isFinite(date.getTime())) return;
      const start = new Date(date.getFullYear(), 0, 1);
      const day = Math.floor((date - start) / MS_PER_DAY);
      activeWeeks.add(Math.floor(Math.max(0, day) / 7));
    };
    oEvents.forEach(recordActive);
    playEvents.forEach(recordActive);

    const entityEvents = useOCounts ? oEvents : playEvents;
    entityEvents.forEach((event) => {
      const item = event.item;
      const key = `${itemType(item)}-${item.id}`;
      const entry = media.get(key);
      if (entry) entry.count++;
      else media.set(key, { item, count: 1 });
      asArray(item.performers).forEach((performer) => addCount(performers, performer.id));
      const index = getItemIndex(item);
      if (index.createdYear === year) currentAge++;
      else if (index.createdYear !== null) olderAge++;
      if (index.releaseYear) addCount(releaseYears, index.releaseYear);
    });
    if (useOCounts) {
      oEvents.forEach((event) => {
        asArray(event.item.tags).forEach((tag) => addCount(tags, tag.id));
        if (event.item.studio) studios.add(event.item.studio.id);
      });
    }

    let previousActivity = false;
    let sleeperCount = 0;
    scenes.forEach((scene) => {
      const index = getItemIndex(scene);
      const previous = index.byYear.get(year - 1);
      if (previous && (previous.o.length || previous.play.length)) previousActivity = true;
      if (index.firstO && index.firstO.year === year && Number.isFinite(index.createdAt) &&
        index.firstO.timestamp - index.createdAt >= 365 * MS_PER_DAY) sleeperCount++;
    });
    let guiltyCount = 0;
    if (useOCounts) {
      media.forEach((entry) => {
        const rating = entry.item.rating100;
        if (entry.count >= 2 && Number.isFinite(rating) && rating > 0 && rating <= 40) guiltyCount++;
      });
    }
    const additions = (stats.newScenesItems?.length || 0) + (stats.newImagesItems?.length || 0);
    let largestReleaseYear = 0;
    releaseYears.forEach((count) => { if (count > largestReleaseYear) largestReleaseYear = count; });
    return {
      profile: (entityEvents.length || additions) ? 1 : 0,
      comparison: (entityEvents.length || previousActivity) ? 1 : 0,
      motion: activeWeeks.size,
      // These are inexpensive ranking signals, not replacements for card stats.
      tags: useOCounts ? topFiveTotal(tags) : 0,
      media: topFiveTotal(media, (entry) => entry.count),
      performers: topFiveTotal(performers),
      streaks: activeODays.size * 3,
      libraryAge: Math.min(currentAge, olderAge) * 4,
      releaseEra: largestReleaseYear,
      sleeperHits: Math.min(sleeperCount, 5) * 20,
      deepCuts: useOCounts ? (Math.min(tags.size, 1) + Math.min(performers.size, 1)) * 15 : 0,
      guiltyPleasures: Math.min(guiltyCount, 5) * 18,
      studios: Math.min(studios.size, 5) * 12,
      timeline: oEvents.length,
    };
  }

  function sectionInterest(id, stats) {
    if (stats.lightweightInterests && Object.prototype.hasOwnProperty.call(stats.lightweightInterests, id)) {
      return stats.lightweightInterests[id] || 0;
    }
    switch (id) {
      case "profile": return stats.stashProfile ? 1 : 0;
      case "comparison": return stats.yearOverYear ? 1 : 0;
      case "motion": return stats.monthlyMomentum?.activeWeeks || 0;
      case "tags": return sum(asArray(stats.topTags).map((tag) => tag.rawOCount || 0));
      case "media": return sum(asArray(stats.topMedia).map((media) => media.count || 0));
      case "performers": return sum(asArray(stats.topPerformers).map((performer) => performer.count || 0));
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

  function renderLoadingSpinner() {
    return `<div class="unwind-loading-spinner" role="status" aria-live="polite">
      <span class="unwind-spinner" aria-hidden="true"></span><span>Loading full recap…</span>
    </div>`;
  }

  function afterNextPaint() {
    return new Promise((resolve) => {
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => window.requestAnimationFrame(resolve));
      } else {
        setTimeout(resolve, 0);
      }
    });
  }

  function renderSelectedSections(stats, ensureSection = null) {
    const ensure = ensureSection || stats.ensureSection;
    stats.yearImageCursor = 0;
    stats.usedYearImages = new Set();
    const renderers = [
      { id: "research", pinned: "first", render: () => renderGeneralStats(stats) },
      { id: "profile", render: () => renderStashProfile(stats) },
      { id: "comparison", render: () => renderYearOverYear(stats) },
      { id: "motion", render: () => renderMonthlyMomentum(stats) },
      { id: "tags", render: () => renderTagStats(stats) },
      { id: "media", render: () => renderTopMedia(stats) },
      { id: "performers", render: () => renderTopPerformers(stats) },
      { id: "streaks", render: () => renderStreaks(stats) },
      { id: "libraryAge", render: () => renderLibraryAgeSplit(stats) },
      { id: "releaseEra", render: () => renderReleaseEra(stats) },
      { id: "sleeperHits", render: () => renderSleeperHits(stats) },
      { id: "deepCuts", render: () => renderDeepCuts(stats) },
      { id: "guiltyPleasures", render: () => renderGuiltyPleasures(stats) },
      { id: "studios", render: () => renderStudios(stats) },
      { id: "timeline", pinned: "last", render: () => renderTimeline(stats) },
    ];
    const renderEntry = (entry) => {
      if (ensure) ensure(entry.id);
      return { ...entry, html: entry.render() };
    };
    if (DEBUG) {
      const sections = [
        ...renderers.filter((entry) => entry.pinned !== "last").map(renderEntry),
        ...renderers.filter((entry) => entry.pinned === "last").map(renderEntry),
      ];
      return sections.filter((entry) => entry.html).map((entry) => entry.html).join("");
    }
    const first = renderers.find((entry) => entry.pinned === "first");
    const last = renderers.find((entry) => entry.pinned === "last");
    const firstRendered = first ? renderEntry(first) : null;
    const lastRendered = last ? renderEntry(last) : null;
    const middle = renderers.filter((entry) => !entry.pinned)
      .map((entry, order) => ({ ...entry, order, interest: sectionInterest(entry.id, stats) }))
      .sort((a, b) => b.interest - a.interest || a.order - b.order);
    const middleLimit = Math.max(0, MAX_SECTIONS - (firstRendered?.html ? 1 : 0) - (lastRendered?.html ? 1 : 0));
    const selectedMiddle = [];
    for (const entry of middle) {
      const rendered = renderEntry(entry);
      if (rendered.html) selectedMiddle.push(rendered);
      if (selectedMiddle.length >= middleLimit) break;
    }
    return [firstRendered, ...selectedMiddle, lastRendered]
      .filter((entry) => entry?.html).map((entry) => entry.html).join("");
  }

  async function generateStatsForYear(year) {
    const contentDiv = document.getElementById("unwind-stats-content");
    const safeYear = Number.parseInt(year, 10);
    if (!contentDiv || Number.isNaN(safeYear)) return;
    const requestId = ++statsRequestId;
    const yearSelector = document.getElementById("unwind-year-selector");
    if (yearSelector) yearSelector.value = String(safeYear);
    contentDiv.replaceChildren();
    const loading = document.createElement("p"); loading.textContent = `Loading statistics for ${safeYear}…`; contentDiv.appendChild(loading);
    const cachedStats = getCachedStats(safeYear);
    if (cachedStats) {
      contentDiv.innerHTML = renderSelectedSections(cachedStats);
      setupPreviews(contentDiv); drawCharts(cachedStats);
      return;
    }
    try {
      // Keep the loading state minimal: no partial recap is rendered ahead of
      // the detailed query. The spinner is replaced by the complete selection.
      contentDiv.innerHTML = renderLoadingSpinner();
      const detailedLibrary = loadLibrary();
      await afterNextPaint();
      const data = await detailedLibrary;
      if (requestId !== statsRequestId) return;
      const builder = createStatsBuilder(data, safeYear, true);
      if (DEBUG) builder.ensureAll();
      const stats = builder.stats;
      contentDiv.innerHTML = renderSelectedSections(stats, builder.ensureSection);
      cacheStats(safeYear, stats);
      setupPreviews(contentDiv); drawCharts(stats);
    } catch (error) {
      if (requestId !== statsRequestId) return;
      console.error(error);
      contentDiv.innerHTML = `<p class="unwind-error">Error generating statistics: ${escapeHtml(error.message)}</p>`;
    }
  }

  async function renderUnwindStatsSection(targetElement) {
    if (targetElement.querySelector("#unwind-stats-section")) return;
    const pageId = ++statsPageId;
    // The library can change while the user is elsewhere in Stash. A new Stats
    // page is a fresh visit, so do not reuse data or completed year calculations.
    invalidateLibraryCache();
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
    </header>
    <div id="unwind-stats-content"><p>Loading available years…</p></div>`;
    targetElement.appendChild(statsContainer);
    const yearSelector = statsContainer.querySelector("#unwind-year-selector");
    const contentDiv = statsContainer.querySelector("#unwind-stats-content");
    try {
      const availableYears = await getAvailableYears();
      if (pageId !== statsPageId) return;
      if (!availableYears.length) {
        contentDiv.innerHTML = "<p>No years with activity are available to generate statistics.</p>"; yearSelector.style.display = "none"; return;
      }
      availableYears.forEach((year) => { const option = document.createElement("option"); option.value = year; option.textContent = year; yearSelector.appendChild(option); });
      yearSelector.addEventListener("change", (event) => generateStatsForYear(Number.parseInt(event.target.value, 10)));
      await generateStatsForYear(availableYears[0]);
    } catch (error) {
      if (pageId !== statsPageId) return;
      console.error(error); contentDiv.innerHTML = `<p class="unwind-error">Error loading data: ${escapeHtml(error.message)}</p>`;
    }
  }

  if (window.csLib?.PathElementListener) {
    window.csLib.PathElementListener("/stats", "div.container-fluid div.mt-5", renderUnwindStatsSection);
  } else console.error("CommunityScriptsUILibrary (csLib) not found or PathElementListener is missing.");
  console.log("Unwind Plugin fully initialized");
})();
