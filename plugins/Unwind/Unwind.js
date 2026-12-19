(async function () {
  "use strict";

  if (window.stashUnwindPluginLoaded) {
    console.log("Unwind Plugin is already loaded");
    return;
  }
  window.stashUnwindPluginLoaded = true;
  console.log("Unwind Plugin started");

  // =================
  // GraphQL Queries
  // =================

  const HISTORY_QUERY = `
    query UnwindHistory($scene_filter: SceneFilterType!) {
      findScenes(filter: {per_page: -1}, scene_filter: $scene_filter) {
        scenes { o_history play_history }
      }
    }
  `;

  const UNWIND_ITEMS_QUERY = `
    query UnwindItems(
      $scene_filter: SceneFilterType
      $new_scene_filter: SceneFilterType
      $new_image_filter: ImageFilterType
    ) {
      findScenes(filter: {per_page: -1}, scene_filter: $scene_filter) {
        scenes { __typename id title date created_at o_history play_history files { duration } performers { id name } tags { id name } paths { screenshot } }
      }
      newScenes: findScenes(
        filter: {per_page: 1, sort: "created_at", direction: DESC}
        scene_filter: $new_scene_filter
      ) {
        count
        scenes { paths { screenshot } }
      }
      newImages: findImages(
        filter: {per_page: 1, sort: "created_at", direction: DESC}
        image_filter: $new_image_filter
      ) {
        count
        images { paths { thumbnail } }
      }
    }
  `;

  const PERFORMERS_IMAGES_QUERY = `
    query PerformersImages($performer_ids: [ID!]) {
      findPerformers(ids: $performer_ids) {
        performers {
          id
          image_path
        }
      }
    }
  `;

  // =================
  // Data Calculation
  // =================
  function seedableRandom(seed) {
    let x = Math.sin(seed) * 10000;
    return x - Math.floor(x);
  }

  function calculateGeneralStats(
    stats,
    oCountEvents,
    allScenes,
    newScenesData,
    newImagesData,
    year,
  ) {
    // New Scenes
    stats.newScenes = newScenesData?.count ?? 0;
    stats.newScenesImage = newScenesData?.scenes?.[0]?.paths?.screenshot || null;

    // New Images
    stats.newImages = newImagesData?.count ?? 0;
    stats.newImagesImage = newImagesData?.images?.[0]?.paths?.thumbnail || null;

    // Total O-Counts
    stats.totalOCounts = oCountEvents.length;
    stats.totalOCountsImage = null;
    if (oCountEvents.length > 0) {
      const uniqueYearOItems = Array.from(
        new Map(
          oCountEvents
            .filter((e) => e.item?.paths?.screenshot)
            .map((e) => [e.item.id, e.item]),
        ).values(),
      );
      if (uniqueYearOItems.length > 0) {
        const randomIndex = Math.floor(
          seedableRandom(year) * uniqueYearOItems.length,
        );
        stats.totalOCountsImage =
          uniqueYearOItems[randomIndex].paths?.screenshot || null;
      }
    }

    const oCountsByItem = oCountEvents.reduce((acc, curr) => {
      acc[curr.item.id] = (acc[curr.item.id] || 0) + 1;
      return acc;
    }, {});

    stats.topOScene = { id: null, title: "N/A", count: 0, image: null };
    for (const itemId in oCountsByItem) {
      const item = allScenes.find((i) => i.id === itemId);
      const count = oCountsByItem[itemId];
      if (item && count > stats.topOScene.count) {
        stats.topOScene = {
          id: item.id,
          title: item.title,
          count: count,
          image: item.paths?.screenshot || null,
        };
      }
    }
  }

  async function calculateTopPerformers(stats, oCountEvents) {
    const performerCounts = oCountEvents.reduce((acc, curr) => {
      if (curr.item.performers) {
        curr.item.performers.forEach((p) => {
          if (!acc[p.id]) {
            acc[p.id] = { name: p.name, count: 0, id: p.id };
          }
          acc[p.id].count++;
        });
      }
      return acc;
    }, {});

    const top5PerformersRaw = Object.values(performerCounts)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    // Extract IDs for the GraphQL query
    const performerIds = top5PerformersRaw.map((p) => p.id);

    // Fetch performer image paths
    let performerImagesMap = {};
    if (performerIds.length > 0) {
      const imageData = await csLib.callGQL({
        query: PERFORMERS_IMAGES_QUERY,
        variables: { performer_ids: performerIds },
      });
      if (imageData?.findPerformers?.performers) {
        imageData.findPerformers.performers.forEach((p) => {
          performerImagesMap[p.id] = p.image_path;
        });
      }
    }

    // Combine performer data with image paths
    stats.topPerformers = top5PerformersRaw.map((p) => ({
      id: p.id,
      name: p.name,
      count: p.count,
      image_path: performerImagesMap[p.id] || null, // Attach image path
    }));
  }

  async function calculateTopMedia(stats, oCountEvents, playEvents) {
    const mediaStats = {};

    // Aggregate O-counts for all media (scenes and images)
    oCountEvents.forEach((event) => {
      const item = event.item;
      if (!mediaStats[item.id]) {
        mediaStats[item.id] = {
          id: item.id,
          title: item.title,
          __typename: item.__typename,
          image_path: item.paths?.screenshot || item.paths?.thumbnail,
          o_count: 0,
          play_count: 0,
        };
      }
      mediaStats[item.id].o_count++;
    });

    playEvents.forEach((event) => {
      const item = event.item;
      if (mediaStats[item.id]) {
        mediaStats[item.id].play_count++;
      }
    });

    stats.topMedia = Object.values(mediaStats)
      .sort((a, b) => b.o_count - a.o_count)
      .slice(0, 5);
  }

  async function calculateEfficiencyStats(stats, oCountEvents, playEvents) {
    const efficiencyStats = {
      scenes: {},
      performers: {},
      tags: {},
    };

    // Scene Efficiency
    playEvents.forEach((event) => {
      const scene = event.item;
      if (!efficiencyStats.scenes[scene.id]) {
        efficiencyStats.scenes[scene.id] = {
          id: scene.id,
          title: scene.title,
          image_path: scene.paths?.screenshot,
          o_count: 0,
          play_count: 0,
        };
      }
      efficiencyStats.scenes[scene.id].play_count++;
    });

    oCountEvents.forEach((event) => {
      // Only scenes have play counts, so we only care about scenes for efficiency
      if (event.item.__typename === "Scene") {
        const scene = event.item;
        if (efficiencyStats.scenes[scene.id]) {
          efficiencyStats.scenes[scene.id].o_count++;
        }
      }
    });

    const sceneEfficiencies = Object.values(efficiencyStats.scenes).map((s) => {
      const efficiency = s.play_count > 0 ? s.o_count / s.play_count : 0;
      return { ...s, efficiency };
    });

    // Most efficient: higher is better. Must have at least one play.
    stats.top3MostEfficientScenes = sceneEfficiencies
      .filter((s) => s.play_count > 0)
      .sort((a, b) => b.efficiency - a.efficiency)
      .slice(0, 3);

    // Least efficient: lower is better. Must have at least one play.
    stats.top3LeastEfficientScenes = sceneEfficiencies
      .filter((s) => s.play_count > 0)
      .sort((a, b) => a.efficiency - b.efficiency)
      .slice(0, 3)
      .reverse();

    // Performer & Tag Efficiency
    const performerPlays = {};
    const performerOs = {};
    const tagPlays = {};
    const tagOs = {};

    playEvents.forEach((e) => {
      const scene = e.item;
      scene.performers.forEach((p) => {
        performerPlays[p.id] = performerPlays[p.id] || {
          name: p.name,
          count: 0,
        };
        performerPlays[p.id].count++;
      });
      scene.tags.forEach((t) => {
        tagPlays[t.id] = tagPlays[t.id] || { name: t.name, count: 0 };
        tagPlays[t.id].count++;
      });
    });

    oCountEvents.forEach((e) => {
      const item = e.item;
      if (item.__typename === "Scene") {
        item.performers.forEach((p) => {
          performerOs[p.id] = performerOs[p.id] || { name: p.name, count: 0 };
          performerOs[p.id].count++;
        });
        item.tags.forEach((t) => {
          tagOs[t.id] = tagOs[t.id] || { name: t.name, count: 0 };
          tagOs[t.id].count++;
        });
      }
    });
  }

  function toLocalDateKey(dateInput) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function calculateYearOverYear(
    stats,
    allScenes,
    oCountEvents,
    playEvents,
    year,
  ) {
    const prevYear = Number.parseInt(year, 10) - 1;
    const prevOEvents = [];
    const prevPlayEvents = [];

    allScenes.forEach((s) => {
      if (s.o_history) {
        s.o_history.forEach((o) => {
          if (new Date(o).getFullYear() === prevYear) {
            prevOEvents.push({ item: s, event: o });
          }
        });
      }
      if (s.play_history) {
        s.play_history.forEach((p) => {
          if (new Date(p).getFullYear() === prevYear) {
            prevPlayEvents.push({ item: s, event: p });
          }
        });
      }
    });

    if (prevOEvents.length === 0 && prevPlayEvents.length === 0) {
      stats.yearOverYear = null;
      return;
    }

    const buildDelta = (current, previous) => {
      const delta = current - previous;
      const pct = previous > 0 ? Math.round((delta / previous) * 100) : null;
      return { current, previous, delta, pct };
    };

    const currentActiveDays = new Set(
      [...oCountEvents, ...playEvents].map((e) => toLocalDateKey(e.event)),
    ).size;
    const prevActiveDays = new Set(
      [...prevOEvents, ...prevPlayEvents].map((e) => toLocalDateKey(e.event)),
    ).size;

    const findBiggestRiser = (currEvents, prevEvents, getter) => {
      const counts = new Map();
      const apply = (events, field) => {
        events.forEach((e) => {
          const list = getter(e.item) || [];
          list.forEach((entry) => {
            if (!counts.has(entry.id)) {
              counts.set(entry.id, {
                id: entry.id,
                name: entry.name,
                current: 0,
                previous: 0,
              });
            }
            counts.get(entry.id)[field]++;
          });
        });
      };
      apply(currEvents, "current");
      apply(prevEvents, "previous");

      let best = null;
      counts.forEach((entry) => {
        const diff = entry.current - entry.previous;
        if (diff <= 0) return;
        if (
          !best ||
          diff > best.diff ||
          (diff === best.diff && entry.current > best.current)
        ) {
          best = { ...entry, diff };
        }
      });
      return best;
    };

    stats.yearOverYear = {
      previousYear: prevYear,
      oCounts: buildDelta(oCountEvents.length, prevOEvents.length),
      plays: buildDelta(playEvents.length, prevPlayEvents.length),
      activeDays: buildDelta(currentActiveDays, prevActiveDays),
      risingPerformer: findBiggestRiser(
        oCountEvents,
        prevOEvents,
        (s) => s.performers,
      ),
      risingTag: findBiggestRiser(oCountEvents, prevOEvents, (s) => s.tags),
    };
  }

  function calculateMonthlyMomentum(stats, oCountEvents, playEvents, year) {
    const monthlyOCounts = Array(12).fill(0);
    const monthlyPlays = Array(12).fill(0);
    const activeDayKeys = new Set();
    const activeWeekKeys = new Set();
    const yearStart = new Date(year, 0, 1);

    const recordEvent = (e, arr) => {
      const d = new Date(e.event);
      arr[d.getMonth()]++;
      activeDayKeys.add(toLocalDateKey(d));
      const dayOfYear = Math.floor((d - yearStart) / (24 * 60 * 60 * 1000));
      activeWeekKeys.add(Math.floor(Math.max(dayOfYear, 0) / 7));
    };

    oCountEvents.forEach((e) => recordEvent(e, monthlyOCounts));
    playEvents.forEach((e) => recordEvent(e, monthlyPlays));

    const monthNames = [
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
    let busiestIndex = -1;
    for (let i = 0; i < 12; i++) {
      if (monthlyOCounts[i] === 0 && monthlyPlays[i] === 0) continue;
      if (
        busiestIndex === -1 ||
        monthlyOCounts[i] > monthlyOCounts[busiestIndex] ||
        (monthlyOCounts[i] === monthlyOCounts[busiestIndex] &&
          monthlyPlays[i] > monthlyPlays[busiestIndex])
      ) {
        busiestIndex = i;
      }
    }

    const activeWeeks = activeWeekKeys.size;
    stats.monthlyMomentum = {
      monthlyOCounts,
      monthlyPlays,
      activeDays: activeDayKeys.size,
      activeWeeks,
      busiestMonth:
        busiestIndex >= 0
          ? {
              name: monthNames[busiestIndex],
              oCounts: monthlyOCounts[busiestIndex],
              plays: monthlyPlays[busiestIndex],
            }
          : null,
      avgOsPerActiveWeek:
        activeWeeks > 0 ? oCountEvents.length / activeWeeks : 0,
      avgPlaysPerActiveWeek:
        activeWeeks > 0 ? playEvents.length / activeWeeks : 0,
    };
  }

  function calculateLibraryAgeSplit(stats, oCountEvents, playEvents, year) {
    const useOCounts = oCountEvents.length > 0;
    const events = useOCounts ? oCountEvents : playEvents;
    if (events.length === 0) {
      stats.libraryAgeSplit = null;
      return;
    }

    const targetYear = Number.parseInt(year, 10);
    let newCount = 0;
    let backCount = 0;
    const backCatalogByScene = new Map();

    events.forEach((e) => {
      const createdAt = e.item?.created_at;
      if (!createdAt) return;
      const createdDate = new Date(createdAt);
      if (Number.isNaN(createdDate.getTime())) return;
      const createdYear = createdDate.getFullYear();

      if (createdYear === targetYear) {
        newCount++;
      } else if (createdYear < targetYear) {
        backCount++;
        const id = e.item.id;
        if (!backCatalogByScene.has(id)) {
          backCatalogByScene.set(id, {
            id,
            title: e.item.title || `Scene #${id}`,
            createdAt,
            createdTime: createdDate.getTime(),
            count: 0,
            image_path: e.item.paths?.screenshot || null,
          });
        }
        backCatalogByScene.get(id).count++;
      }
    });

    const total = newCount + backCount;
    if (total === 0) {
      stats.libraryAgeSplit = null;
      return;
    }

    let oldestClassic = null;
    backCatalogByScene.forEach((scene) => {
      if (!oldestClassic || scene.createdTime < oldestClassic.createdTime) {
        oldestClassic = scene;
      }
    });

    stats.libraryAgeSplit = {
      metricLabel: useOCounts ? "O-Counts" : "Plays",
      newCount,
      backCount,
      total,
      newPct: Math.round((newCount / total) * 100),
      backPct: Math.round((backCount / total) * 100),
      oldestClassic,
    };
  }

  function calculateVarietyStats(stats, oCountEvents, playEvents) {
    const useOCounts = oCountEvents.length > 0;
    const events = useOCounts ? oCountEvents : playEvents;
    if (events.length === 0) {
      stats.varietyStats = null;
      return;
    }

    const countsByScene = new Map();
    events.forEach((e) => {
      countsByScene.set(e.item.id, (countsByScene.get(e.item.id) || 0) + 1);
    });

    const sortedCounts = Array.from(countsByScene.values()).sort(
      (a, b) => b - a,
    );
    const totalEvents = events.length;
    const uniqueScenes = countsByScene.size;
    const oneTimeScenes = sortedCounts.filter((c) => c === 1).length;
    const top5Sum = sortedCounts.slice(0, 5).reduce((sum, c) => sum + c, 0);
    const top5SharePct = Math.round((top5Sum / totalEvents) * 100);
    const oneTimePct = Math.round((oneTimeScenes / uniqueScenes) * 100);

    let persona = "Balanced";
    if (top5SharePct >= 50) {
      persona = "Creature of Habit";
    } else if (oneTimePct >= 75) {
      persona = "Explorer";
    }

    // Biggest comeback: largest gap between consecutive events on the same scene within the selected year
    const eventsByScene = new Map();
    [...oCountEvents, ...playEvents].forEach((e) => {
      const id = e.item.id;
      if (!eventsByScene.has(id)) {
        eventsByScene.set(id, { item: e.item, times: [] });
      }
      eventsByScene.get(id).times.push(new Date(e.event).getTime());
    });

    let biggestComeback = null;
    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    eventsByScene.forEach(({ item, times }) => {
      if (times.length < 2) return;
      times.sort((a, b) => a - b);
      for (let i = 1; i < times.length; i++) {
        const gapDays = Math.floor((times[i] - times[i - 1]) / MS_PER_DAY);
        if (
          gapDays >= 1 &&
          (!biggestComeback || gapDays > biggestComeback.gapDays)
        ) {
          biggestComeback = {
            id: item.id,
            title: item.title || `Scene #${item.id}`,
            gapDays,
            fromDate: times[i - 1],
            toDate: times[i],
            image_path: item.paths?.screenshot || null,
          };
        }
      }
    });

    stats.varietyStats = {
      metricLabel: useOCounts ? "O-Counts" : "Plays",
      totalEvents,
      uniqueScenes,
      oneTimeScenes,
      oneTimePct,
      top5SharePct,
      persona,
      biggestComeback,
    };
  }

  function calculateReleaseEra(stats, oCountEvents, playEvents) {
    const useOCounts = oCountEvents.length > 0;
    const events = useOCounts ? oCountEvents : playEvents;
    if (events.length === 0) {
      stats.releaseEra = null;
      return;
    }

    const countsByYear = new Map();
    const years = [];
    let missingCount = 0;

    events.forEach((e) => {
      const rawDate = e.item?.date;
      const match =
        typeof rawDate === "string" ? rawDate.match(/^\s*(\d{4})/) : null;
      if (!match) {
        missingCount++;
        return;
      }
      const releaseYear = Number.parseInt(match[1], 10);
      if (releaseYear < 1900 || releaseYear > 2200) {
        missingCount++;
        return;
      }
      countsByYear.set(releaseYear, (countsByYear.get(releaseYear) || 0) + 1);
      years.push(releaseYear);
    });

    if (years.length === 0) {
      stats.releaseEra = null;
      return;
    }

    const sortedYearsAsc = [...years].sort((a, b) => a - b);
    const mid = Math.floor(sortedYearsAsc.length / 2);
    const medianYear =
      sortedYearsAsc.length % 2 === 1
        ? sortedYearsAsc[mid]
        : Math.round((sortedYearsAsc[mid - 1] + sortedYearsAsc[mid]) / 2);

    const distinctYears = Array.from(countsByYear.keys()).sort((a, b) => a - b);
    let topYear = distinctYears[0];
    let topCount = countsByYear.get(topYear);
    distinctYears.forEach((y) => {
      const c = countsByYear.get(y);
      if (c > topCount || (c === topCount && y > topYear)) {
        topYear = y;
        topCount = c;
      }
    });

    let labels = [];
    let data = [];
    if (distinctYears.length > 12) {
      const recentYears = distinctYears.slice(-11);
      const cutoff = recentYears[0];
      let earlierSum = 0;
      distinctYears.forEach((y) => {
        if (y < cutoff) earlierSum += countsByYear.get(y);
      });
      if (earlierSum > 0) {
        labels.push(`≤${cutoff - 1}`);
        data.push(earlierSum);
      }
      recentYears.forEach((y) => {
        labels.push(String(y));
        data.push(countsByYear.get(y));
      });
    } else {
      labels = distinctYears.map(String);
      data = distinctYears.map((y) => countsByYear.get(y));
    }

    stats.releaseEra = {
      metricLabel: useOCounts ? "O-Counts" : "Plays",
      labels,
      data,
      topYear,
      topCount,
      topPct: Math.round((topCount / years.length) * 100),
      medianYear,
      earliestYear: sortedYearsAsc[0],
      latestYear: sortedYearsAsc[sortedYearsAsc.length - 1],
      missingCount,
    };
  }

  function calculateSceneLengths(stats, oCountEvents, playEvents) {
    const getSceneDuration = (scene) => {
      const raw = scene?.files?.[0]?.duration;
      return typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? raw
        : null;
    };

    const runtimeEvents = playEvents.length > 0 ? playEvents : oCountEvents;
    const runtimeLabel = playEvents.length > 0 ? "plays" : "O-counts";
    let totalRuntimeSeconds = 0;
    let runtimeEventCount = 0;
    runtimeEvents.forEach((e) => {
      const d = getSceneDuration(e.item);
      if (d !== null) {
        totalRuntimeSeconds += d;
        runtimeEventCount++;
      }
    });

    const lengthEvents = oCountEvents.length > 0 ? oCountEvents : playEvents;
    const lengthLabel = oCountEvents.length > 0 ? "O-Counts" : "Plays";
    const bucketCounts = [0, 0, 0, 0]; // <10m, 10-25m, 25-45m, 45m+
    const bucketLabels = ["< 10m", "10–25m", "25–45m", "45m+"];
    let lengthSum = 0;
    let lengthCount = 0;
    const uniqueScenes = new Map();

    lengthEvents.forEach((e) => {
      const d = getSceneDuration(e.item);
      if (d === null) return;
      lengthSum += d;
      lengthCount++;
      const mins = d / 60;
      if (mins < 10) bucketCounts[0]++;
      else if (mins < 25) bucketCounts[1]++;
      else if (mins < 45) bucketCounts[2]++;
      else bucketCounts[3]++;

      if (!uniqueScenes.has(e.item.id)) {
        uniqueScenes.set(e.item.id, {
          id: e.item.id,
          title: e.item.title || `Scene #${e.item.id}`,
          duration: d,
          image_path: e.item.paths?.screenshot || null,
        });
      }
    });

    if (runtimeEventCount === 0 && lengthCount === 0) {
      stats.sceneLengths = null;
      return;
    }

    const sortedUnique = Array.from(uniqueScenes.values()).sort(
      (a, b) => a.duration - b.duration,
    );

    stats.sceneLengths = {
      runtimeLabel,
      totalRuntimeSeconds,
      runtimeEventCount,
      lengthLabel,
      avgDurationSeconds: lengthCount > 0 ? lengthSum / lengthCount : 0,
      bucketLabels,
      bucketCounts,
      shortestScene: sortedUnique.length > 0 ? sortedUnique[0] : null,
      longestScene:
        sortedUnique.length > 1
          ? sortedUnique[sortedUnique.length - 1]
          : null,
    };
  }

  function calculateStreaks(stats, oCountEvents, year) {
    const oCountsByDay = oCountEvents.reduce((acc, curr) => {
      const day = toLocalDateKey(curr.event);
      acc[day] = (acc[day] || 0) + 1;
      return acc;
    }, {});

    const yearDays = new Set(Object.keys(oCountsByDay));
    stats.longestStreak = 0;
    stats.longestStreakStart = null;
    stats.longestStreakEnd = null;
    stats.longestDrySpell = 0;
    stats.longestDrySpellStart = null;
    stats.longestDrySpellEnd = null;

    let currentStreak = 0;
    let currentDrySpell = 0;

    const startDate = new Date(year, 0, 1);
    const endDate = new Date(year, 11, 31);

    for (
      let d = new Date(startDate);
      d <= endDate;
      d.setDate(d.getDate() + 1)
    ) {
      const dateString = toLocalDateKey(d);
      if (yearDays.has(dateString)) {
        currentStreak++;

        if (currentDrySpell > stats.longestDrySpell) {
          stats.longestDrySpell = currentDrySpell;
          const end = new Date(d);
          end.setDate(end.getDate() - 1);
          const start = new Date(end);
          start.setDate(start.getDate() - stats.longestDrySpell + 1);
          stats.longestDrySpellStart = toLocalDateKey(start);
          stats.longestDrySpellEnd = toLocalDateKey(end);
        }
        currentDrySpell = 0;
      } else {
        currentDrySpell++;

        if (currentStreak > stats.longestStreak) {
          stats.longestStreak = currentStreak;
          const end = new Date(d);
          end.setDate(end.getDate() - 1);
          const start = new Date(end);
          start.setDate(start.getDate() - stats.longestStreak + 1);
          stats.longestStreakStart = toLocalDateKey(start);
          stats.longestStreakEnd = toLocalDateKey(end);
        }
        currentStreak = 0;
      }
    }

    if (currentStreak > stats.longestStreak) {
      stats.longestStreak = currentStreak;
      stats.longestStreakEnd = toLocalDateKey(endDate);
      const start = new Date(endDate);
      start.setDate(start.getDate() - stats.longestStreak + 1);
      stats.longestStreakStart = toLocalDateKey(start);
    }
    if (currentDrySpell > stats.longestDrySpell) {
      stats.longestDrySpell = currentDrySpell;
      stats.longestDrySpellEnd = toLocalDateKey(endDate);
      const start = new Date(endDate);
      start.setDate(start.getDate() - stats.longestDrySpell + 1);
      stats.longestDrySpellStart = toLocalDateKey(start);
    }
  }

  function calculateSessionDurations(stats, allScenes, year) {
    stats.sessions = [];
    // Create a map of scene ID to screenshot path for quick lookup
    const sceneScreenshotMap = new Map();
    allScenes.forEach((s) => {
      sceneScreenshotMap.set(s.id, s.paths?.screenshot || null);
    });

    allScenes.forEach((scene) => {
      if (scene.play_history && scene.o_history) {
        const scenePlaysInYear = scene.play_history.filter(
          (p) => new Date(p).getFullYear() == year,
        );
        const sceneOsInYear = scene.o_history.filter(
          (o) => new Date(o).getFullYear() == year,
        );
        if (scenePlaysInYear.length > 0 && sceneOsInYear.length > 0) {
          scenePlaysInYear.forEach((play) => {
            const playTime = new Date(play);
            const oneHourAfterPlay = new Date(
              playTime.getTime() + 60 * 60 * 1000,
            );
            const potentialOs = sceneOsInYear.filter((o) => {
              const oTime = new Date(o);
              return oTime >= playTime && oTime <= oneHourAfterPlay;
            });
            if (potentialOs.length > 0) {
              const latestO = potentialOs.reduce((l, c) =>
                new Date(c) > new Date(l) ? c : l,
              );
              const duration = (new Date(latestO) - playTime) / 1000;
              if (duration > 0) {
                // Filter out sessions with 0 duration
                stats.sessions.push({
                  sceneId: scene.id, // Store scene ID
                  sceneTitle: scene.title,
                  duration,
                  image_path: sceneScreenshotMap.get(scene.id), // Add image path
                });
              }
            }
          });
        }
      }
    });
    stats.sessions.sort((a, b) => a.duration - b.duration);
    stats.shortestSessions = stats.sessions.slice(0, 5);
    stats.longestSessions = stats.sessions.slice(-5).reverse();
  }

  function calculateTagStats(stats, oCountEvents) {
    const tagCounts = oCountEvents.reduce((acc, curr) => {
      if (curr.item.tags) {
        curr.item.tags.forEach((t) => {
          if (!acc[t.name]) {
            acc[t.name] = { count: 0, byMonth: Array(12).fill(0) };
          }
          acc[t.name].count++;
          acc[t.name].byMonth[new Date(curr.event).getMonth()]++;
        });
      }
      return acc;
    }, {});
    stats.topTags = Object.entries(tagCounts)
      .sort((tagA, tagB) => {
        const countA = tagA[1].count;
        const countB = tagB[1].count;
        return countB - countA;
      })
      .slice(0, 8)
      .sort((tagA, tagB) => {
        // Sort by name afterwards to make the graph look more interesting
        const nameA = tagA[0];
        const nameB = tagB[0];
        return nameA.localeCompare(nameB);
      });
    stats.top3Tags = stats.topTags.slice(0, 3);
  }

  function calculatePlayCountStats(stats, playEvents) {
    const playCountsByTag = playEvents.reduce((acc, curr) => {
      if (curr.item.tags) {
        curr.item.tags.forEach((t) => {
          if (!acc[t.name])
            acc[t.name] = { count: 0, byMonth: Array(12).fill(0) };
          acc[t.name].count++;
          acc[t.name].byMonth[new Date(curr.event).getMonth()]++;
        });
      }
      return acc;
    }, {});

    stats.topPlayTags = Object.entries(playCountsByTag)
      .sort(([, a], [, b]) => b.count - a.count)
      .slice(0, 8);
  }

  function calculateTimelineData(stats, oCountEvents) {
    stats.timeline = Array(12)
      .fill(0)
      .map(() => []);
    oCountEvents.forEach((e) => {
      const month = new Date(e.event).getMonth();
      stats.timeline[month].push(e);
    });
  }

  // ============
  // UI Rendering
  // ============

  function formatDate(date) {
    return new Date(date).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  }

  function formatDuration(seconds) {
    if (seconds < 60) {
      return `${Math.round(seconds)}s`;
    }
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.round(seconds % 60);
    if (minutes < 60) {
      return `${minutes}m ${remainingSeconds}s`;
    }
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m ${remainingSeconds}s`;
  }

  const O_COUNT_PATH =
    "M22.855.758L7.875 7.024l12.537 9.733c2.633 2.224 6.377 2.937 9.77 1.518c4.826-2.018 7.096-7.576 5.072-12.413C33.232 1.024 27.68-1.261 22.855.758zm-9.962 17.924L2.05 10.284L.137 23.529a7.993 7.993 0 0 0 2.958 7.803a8.001 8.001 0 0 0 9.798-12.65zm15.339 7.015l-8.156-4.69l-.033 9.223c-.088 2 .904 3.98 2.75 5.041a5.462 5.462 0 0 0 7.479-2.051c1.499-2.644.589-6.013-2.04-7.523z";
  const O_COUNT_SYMBOL = `<svg viewBox="0 0 38 38" width="1.25em" height="1.25em" style="display:inline-block; vertical-align:middle;"><path d="${O_COUNT_PATH}" fill="#F5F8FA"></path></svg>`;

  const PLAY_ICON_PATH =
    "M288 32c-80.8 0-145.5 36.8-192.6 80.6C48.6 156 17.3 208 2.5 243.7c-3.3 7.9-3.3 16.7 0 24.6C17.3 304 48.6 356 95.4 399.4C142.5 443.2 207.2 480 288 480s145.5-36.8 192.6-80.6c46.8-43.5 78.1-95.4 93-131.1c3.3-7.9 3.3-16.7 0-24.6c-14.9-35.7-46.2-87.7-93-131.1C433.5 68.8 368.8 32 288 32zM144 256a144 144 0 1 1 288 0 144 144 0 1 1 -288 0zm144-64c0 35.3-28.7 64-64 64c-7.1 0-13.9-1.2-20.3-3.3c-5.5-1.8-11.9 1.6-11.7 7.4c.3 6.9 1.3 13.8 3.2 20.7c13.7 51.2 66.4 81.6 117.6 67.9s81.6-66.4 67.9-117.6c-11.1-41.5-47.8-69.4-88.6-71.1c-5.8-.2-9.2 6.1-7.4 11.7c2.1 6.4 3.3 13.2 3.3 20.3z";

  function renderGeneralStats({
    newScenes,
    newScenesImage,
    newImages,
    newImagesImage,
    totalOCounts,
    totalOCountsImage,
  }) {
    const SCENE_ICON = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm5.5 4.5v7l6-3.5-6-3.5z"/></svg>`;
    const IMAGE_ICON = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 14h16l-5.2-6.9-3.9 5.1-2.5-3.1L4 18zm4.5-8.5a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5z"/></svg>`;

    const renderStatBox = (
      title,
      boxSubtitle,
      value,
      imageUrl,
      defaultTitle,
      statType,
    ) => {
      const backgroundStyle = imageUrl
        ? `background-image: url('${imageUrl}');`
        : "";
      const noImageClass = imageUrl ? "" : "no-image";
      const boxTitle = value > 0 ? title : defaultTitle;

      let symbolHtml = "";
      let symbolColorClass = "";

      if (statType === "scenes") {
        symbolHtml = SCENE_ICON;
      } else if (statType === "images") {
        symbolHtml = IMAGE_ICON;
      } else if (statType === "ocounts") {
        symbolHtml = O_COUNT_SYMBOL;
      }

      return `
        <div class="stat-box ${noImageClass} unwind-box-shadow unwind-hover-lift" style="${backgroundStyle}">
          <div class="stat-box-overlay">
            <div class="stat-box-value-container">
            <div class="stat-box-symbol ${symbolColorClass} unwind-text-shadow">${symbolHtml}</div>
            <div class="stat-box-value unwind-text-shadow">${value}</div>
          </div>
          <div class="stat-box-title unwind-text-shadow">${boxTitle}</div>
          <div class="stat-box-subtitle unwind-text-shadow">${boxSubtitle}</div>
          </div>
        </div>
      `;
    };

    return `
      <div class="col-md-12">
        <h3 class="section-title">Here are a few of your highlights...</h3>
        <div class="stat-box-container">
          ${renderStatBox("Scenes", "Added", newScenes, newScenesImage, "No New Scenes", "scenes")}
          ${renderStatBox("Big Os", "Achieved", totalOCounts, totalOCountsImage, "No O-Counts", "ocounts")}
          ${renderStatBox("Images", "Added", newImages, newImagesImage, "No New Images", "images")}
        </div>
      </div>`;
  }

  const CROWN_PATH =
    "M 10.125 2.3906 c 0 0.3883 -0.3148 0.7031 -0.7031 0.7031 c -0.0044 0 -0.008 -0.0022 -0.0124 -0.0023 l -0.888 4.885 C 8.4727 8.2424 8.2406 8.4375 7.9682 8.4375 H 2.1568 c -0.2718 0 -0.5048 -0.1944 -0.5534 -0.4618 L 0.7156 3.092 C 0.7112 3.092 0.7075 3.0938 0.6873 3.0938 c -0.3883 0 -0.7031 -0.3148 -0.7031 -0.7031 S 0.3148 1.6875 0.6873 1.6875 s 0.7031 0.3148 0.7031 0.7031 c 0 0.1582 -0.0619 0.2969 -0.1501 0.4143 l 1.5755 1.2604 c 0.2797 0.2238 0.6943 0.1326 0.8545 -0.1877 l 1.0125 -2.025 C 4.4842 1.7286 4.3436 1.5177 4.3436 1.2656 C 4.3436 0.8773 4.674 0.5625 5.0625 0.5625 s 0.6873 0.3148 0.6873 0.7031 c 0 0.2521 -0.14 0.463 -0.3393 0.5871 l 1.0125 2.025 c 0.1602 0.3203 0.575 0.4113 0.8545 0.1877 l 1.5755 -1.2604 C 8.7803 2.6877 8.7188 2.533 8.7188 2.3906 C 8.7188 2.0021 9.0334 1.6875 9.4219 1.6875 S 10.125 2.0021 10.125 2.3906 Z";
  const VIEWBOX_SIZES = "0 0 10 12";
  function addCrown(rank) {
    const crownColors = ["#f5c451", "#cbd5e1", "#d08c57"];
    const crownSvg =
      rank < 3
        ? `<svg class="crown" xmlns="http://www.w3.org/2000/svg" viewBox="${VIEWBOX_SIZES}" aria-hidden="true"><path d="${CROWN_PATH}" fill="${crownColors[rank]}"/></svg>`
        : "";
    return `<span class="unwind-rank-badge">${crownSvg}#${rank + 1}</span>`;
  }

  function renderTopPerformers({ topPerformers }) {
    if (!topPerformers || topPerformers.length === 0) {
      return "";
    }

    return `
      <div class="col-md-12">
        <h3 class="section-title">Top Performers by O-Count</h3>
        <h4 class="section-subtitle">These talents elevated your experiences this year...</h4>
        <div class="performer-box-container">
          ${topPerformers
            .map((performer, index) => {
              const backgroundStyle = performer.image_path
                ? `background-image: url('${performer.image_path}');`
                : "";
              // Scale based on rank (index). Rank 0 is largest.
              const scaleFactor = 1 - index * 0.1; // Reduce size by 10% per rank
              const height = 250 * scaleFactor;
              const width = 250 * scaleFactor;

              return `
              <a href="/performers/${performer.id}" class="unwind-clickable">
                <div class="performer-box unwind-rank-${index + 1} unwind-box-shadow unwind-hover-lift" style="${backgroundStyle}; height: ${height}px; width: ${width}px;">
                  ${addCrown(index)}
                  <div class="performer-box-overlay">
                    <div class="performer-box-name unwind-text-shadow">${performer.name}</div>
                    <div class="performer-box-count-overlay">
                      <div class="performer-box-count-container">
                        <div class="performer-box-count unwind-text-shadow">${performer.count}</div>
                        ${O_COUNT_SYMBOL}
                      </div>
                    </div>
                  </div>
                </div>
              </a>`;
            })
            .join("")}
                  </div>
              </div>`;
  }

  function renderTopMedia({ topMedia }) {
    if (!topMedia || topMedia.length === 0) {
      return "";
    }
    const O_COUNT_SYMBOL = `<svg viewBox="0 0 38 38" width="1.25em" height="1.25em" style="display:inline-block; vertical-align:middle;"><path d="${O_COUNT_PATH}" fill="#F5F8FA"></path></svg>`;
    const PLAY_SYMBOL = `<svg viewBox="0 0 576 512" width="1.25em" height="1.25em" style="display:inline-block; vertical-align:middle;"><path d="${PLAY_ICON_PATH}" fill="#F5F8FA"></path></svg>`;

    return `
              <div class="col-md-12">
                <h3 class="section-title">Top Media by O-Count</h3>
                <h4 class="section-subtitle">These scenes delivered unforgettable thrills...</h4>
                <div class="performer-box-container">
                  ${topMedia
                    .map((media, index) => {
                      const backgroundStyle = media.image_path
                        ? `background-image: url('${media.image_path}');`
                        : "";
                      const scaleFactor = 1 - index * 0.1;
                      const height = 250 * scaleFactor;
                      const width = 250 * scaleFactor;
                      const itemUrl =
                        media.__typename === "Scene"
                          ? `/scenes/${media.id}`
                          : `/images/${media.id}`;

                      return `
                      <a href="${itemUrl}" class="unwind-clickable">
                        <div class="performer-box unwind-rank-${index + 1} unwind-box-shadow unwind-hover-lift" style="${backgroundStyle}; height: ${height}px; width: ${width}px;">
                          ${addCrown(index)}
                          <div class="performer-box-overlay">
                            <div class="performer-box-name unwind-text-shadow">${media.title}</div>
                            <div class="performer-box-count-overlay">
                              <div class="performer-box-count-container">
                                <div class="performer-box-count unwind-text-shadow">${media.o_count}</div>
                                ${O_COUNT_SYMBOL}
                              </div>
                              ${
                                media.play_count > 0
                                  ? `
                              <div class="performer-box-count-container">
                                <div class="performer-box-count unwind-text-shadow">${media.play_count}</div>
                                ${PLAY_SYMBOL}
                              </div>
                              `
                                  : ""
                              }
                            </div>
                          </div>
                        </div>
                      </a>`;
                    })
                    .join("")}
                </div>
              </div>`;
  }

  function renderEfficiencyStats({
    top3MostEfficientScenes,
    top3LeastEfficientScenes,
  }) {
    if (!top3MostEfficientScenes || top3MostEfficientScenes.length < 3) {
      return "";
    }

    const O_COUNT_SYMBOL = `<svg viewBox="0 0 38 38" width="1em" height="1em" style="display:inline-block; vertical-align:middle; margin-left: 4px;"><path d="${O_COUNT_PATH}" fill="#F5F8FA"></path></svg>`;
    const PLAY_SYMBOL = `<svg viewBox="0 0 576 512" width="1em" height="1em" style="display:inline-block; vertical-align:middle; margin-left: 4px;"><path d="${PLAY_ICON_PATH}" fill="#F5F8FA"></path></svg>`;

    const renderTrashPileSceneItem = (scene, index) => {
      const backgroundStyle = scene.image_path
        ? `background-image: url('${scene.image_path}');`
        : "";

      const rotations = [-10, 5, -15];
      const zIndexes = [3, 2, 1]; // Overlap order
      const xOffsets = [10, -5, -15];
      const yOffsets = [-25, 0, 20];

      let itemClass =
        "efficiency-item unwind-box-shadow unwind-hover-lift trash-pile-item";
      let itemStyle = `width: 200px; transform: rotate(${rotations[index]}deg) translate(${xOffsets[index]}px, ${yOffsets[index]}px); z-index: ${zIndexes[index]};`;

      return `
        <a href="/scenes/${scene.id}" class="unwind-clickable">
          <div class="${itemClass}" style="${backgroundStyle} ${itemStyle}">
            <div class="efficiency-item-overlay">
              <div class="efficiency-item-title unwind-text-shadow">${scene.title}</div>
              <div class="efficiency-details">
                <span class="efficiency-ratio unwind-text-shadow">${(scene.efficiency * 100).toFixed(0)}%</span>
                <div class="efficiency-counts">
                  <span class="unwind-text-shadow">${scene.o_count}${O_COUNT_SYMBOL}</span>
                  <span class="unwind-text-shadow">${scene.play_count}${PLAY_SYMBOL}</span>
                </div>
              </div>
            </div>
          </div>
        </a>
      `;
    };

    const renderMaxEfficiencySceneItem = (scene, index) => {
      const backgroundStyle = scene.image_path
        ? `background-image: url('${scene.image_path}');`
        : "";

      const aspectRatios = ["9 / 16", "1 / 1", "16 / 9"]; // Aspect ratios for rank 1, 2, 3

      let itemClass = "efficiency-item unwind-box-shadow unwind-hover-lift";
      let itemStyle = `width: 150px; aspect-ratio: ${aspectRatios[index] || "1 / 1"};`;

      return `
        <a href="/scenes/${scene.id}" class="unwind-clickable">
          <div class="${itemClass}" style="${backgroundStyle} ${itemStyle}">
            <div class="efficiency-item-overlay">
              <div class="efficiency-item-title unwind-text-shadow">${scene.title}</div>
              <div class="efficiency-details">
                <span class="efficiency-ratio unwind-text-shadow">${(scene.efficiency * 100).toFixed(0)}%</span>
                <div class="efficiency-counts">
                  <span class="unwind-text-shadow">${scene.o_count}${O_COUNT_SYMBOL}</span>
                  <span class="unwind-text-shadow">${scene.play_count}${PLAY_SYMBOL}</span>
                </div>
              </div>
            </div>
          </div>
        </a>
      `;
    };

    return `
      <div class="col-md-12">
        <h3 class="section-title">Bang For Your Buck</h3>
        <div class="row">
          <div class="col-md-6">
            <h4 class="section-subtitle">Maximum Joy with Minimal Playcount</h4>
            <div class="efficiency-list-container efficiency-max-container">
              ${top3MostEfficientScenes
                .map((scene, index) =>
                  renderMaxEfficiencySceneItem(scene, index),
                )
                .join("")}
            </div>
          </div>
          <div class="col-md-6">
            <h4 class="section-subtitle">Frequently Watched Without Impact</h4>
            <div class="efficiency-list-container trash-pile-container">
              ${top3LeastEfficientScenes
                .map((scene, index) => renderTrashPileSceneItem(scene, index))
                .join("")}
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderYearOverYear({ yearOverYear }) {
    if (!yearOverYear) {
      return "";
    }

    const formatDelta = (metric) => {
      const sign = metric.delta > 0 ? "+" : "";
      const cls =
        metric.delta > 0
          ? "unwind-delta-up"
          : metric.delta < 0
            ? "unwind-delta-down"
            : "unwind-delta-flat";
      const pctText = metric.pct !== null ? ` (${sign}${metric.pct}%)` : "";
      return `<span class="unwind-delta ${cls}">${sign}${metric.delta}${pctText}</span>`;
    };

    const renderDeltaTile = (label, metric) => `
      <div class="unwind-kpi-tile">
        <div class="unwind-kpi-label">${label}</div>
        <div class="unwind-kpi-value">${metric.current}</div>
        <div class="unwind-kpi-meta">${formatDelta(metric)} vs ${yearOverYear.previousYear}</div>
      </div>
    `;

    const renderRiserTile = (label, riser) => {
      if (!riser) return "";
      return `
        <div class="unwind-kpi-tile">
          <div class="unwind-kpi-label">${label}</div>
          <div class="unwind-kpi-value unwind-kpi-value-text">${escapeHtml(riser.name)}</div>
          <div class="unwind-kpi-meta"><span class="unwind-delta unwind-delta-up">+${riser.diff}</span> (${riser.previous} → ${riser.current})</div>
        </div>
      `;
    };

    return `
      <div class="col-md-12">
        <h3 class="section-title">Year over Year</h3>
        <h4 class="section-subtitle">Compared to ${yearOverYear.previousYear}</h4>
        <div class="unwind-kpi-grid">
          ${renderDeltaTile("O-Counts", yearOverYear.oCounts)}
          ${renderDeltaTile("Plays", yearOverYear.plays)}
          ${renderDeltaTile("Active Days", yearOverYear.activeDays)}
          ${renderRiserTile("Rising Performer", yearOverYear.risingPerformer)}
          ${renderRiserTile("Rising Tag", yearOverYear.risingTag)}
        </div>
      </div>`;
  }

  function renderMonthlyMomentum({ monthlyMomentum }) {
    if (
      !monthlyMomentum ||
      (monthlyMomentum.activeDays === 0 && monthlyMomentum.activeWeeks === 0)
    ) {
      return "";
    }

    const busiestText = monthlyMomentum.busiestMonth
      ? escapeHtml(monthlyMomentum.busiestMonth.name)
      : "N/A";
    const busiestMeta = monthlyMomentum.busiestMonth
      ? `${monthlyMomentum.busiestMonth.oCounts} O-counts · ${monthlyMomentum.busiestMonth.plays} plays`
      : "";

    return `
      <div class="col-md-12">
        <h3 class="section-title">Monthly Momentum</h3>
        <h4 class="section-subtitle">Plays and O-Counts across the year</h4>
        <div class="unwind-kpi-grid unwind-kpi-grid-compact">
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Busiest Month</div>
            <div class="unwind-kpi-value unwind-kpi-value-text">${busiestText}</div>
            <div class="unwind-kpi-meta">${busiestMeta}</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Active Days</div>
            <div class="unwind-kpi-value">${monthlyMomentum.activeDays}</div>
            <div class="unwind-kpi-meta">across ${monthlyMomentum.activeWeeks} active weeks</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Avg / Active Week</div>
            <div class="unwind-kpi-value">${monthlyMomentum.avgOsPerActiveWeek.toFixed(1)}</div>
            <div class="unwind-kpi-meta">O-counts · ${monthlyMomentum.avgPlaysPerActiveWeek.toFixed(1)} plays</div>
          </div>
        </div>
        <div class="unwind-chart-wrapper">
          <canvas id="monthly-momentum-chart"></canvas>
        </div>
      </div>`;
  }

  function renderLibraryAgeSplit({ libraryAgeSplit }) {
    if (!libraryAgeSplit) {
      return "";
    }

    const {
      metricLabel,
      newCount,
      backCount,
      newPct,
      backPct,
      oldestClassic,
    } = libraryAgeSplit;

    const classicHtml = oldestClassic
      ? `
        <a href="/scenes/${oldestClassic.id}" class="unwind-clickable unwind-spotlight-link">
          <div class="unwind-spotlight-card unwind-hover-lift">
            <div class="unwind-spotlight-image" style="${oldestClassic.image_path ? `background-image: url('${oldestClassic.image_path}');` : ""}"></div>
            <div class="unwind-spotlight-body">
              <div class="unwind-kpi-label">Oldest Classic Revisited</div>
              <div class="unwind-spotlight-title">${escapeHtml(oldestClassic.title)}</div>
              <div class="unwind-kpi-meta">Added ${formatDate(oldestClassic.createdAt)}, ${new Date(oldestClassic.createdAt).getFullYear()} · ${oldestClassic.count} ${metricLabel.toLowerCase()}</div>
            </div>
          </div>
        </a>
      `
      : "";

    return `
      <div class="col-md-12">
        <h3 class="section-title">Fresh Finds vs. Back Catalog</h3>
        <h4 class="section-subtitle">${metricLabel} split by when scenes were added to Stash</h4>
        <div class="unwind-split-wrapper">
          <div class="unwind-split-legend">
            <span><strong>${newPct}%</strong> New this year (${newCount})</span>
            <span><strong>${backPct}%</strong> Back catalog (${backCount})</span>
          </div>
          <div class="unwind-split-bar" role="img" aria-label="${newPct}% new this year, ${backPct}% back catalog">
            <div class="unwind-split-bar-new" style="width: ${newPct}%;"></div>
            <div class="unwind-split-bar-back" style="width: ${backPct}%;"></div>
          </div>
        </div>
        ${classicHtml}
      </div>`;
  }

  function renderVarietyStats({ varietyStats }) {
    if (!varietyStats) {
      return "";
    }

    const {
      metricLabel,
      totalEvents,
      uniqueScenes,
      oneTimeScenes,
      oneTimePct,
      top5SharePct,
      persona,
      biggestComeback,
    } = varietyStats;

    const comebackHtml = biggestComeback
      ? `
        <a href="/scenes/${biggestComeback.id}" class="unwind-clickable unwind-spotlight-link">
          <div class="unwind-spotlight-card unwind-hover-lift">
            <div class="unwind-spotlight-image" style="${biggestComeback.image_path ? `background-image: url('${biggestComeback.image_path}');` : ""}"></div>
            <div class="unwind-spotlight-body">
              <div class="unwind-kpi-label">Biggest Comeback</div>
              <div class="unwind-spotlight-title">${escapeHtml(biggestComeback.title)}</div>
              <div class="unwind-kpi-meta">${biggestComeback.gapDays} days apart · ${formatDate(biggestComeback.fromDate)} → ${formatDate(biggestComeback.toDate)}</div>
            </div>
          </div>
        </a>
      `
      : "";

    return `
      <div class="col-md-12">
        <h3 class="section-title">Variety vs. Loyalty</h3>
        <h4 class="section-subtitle"><span class="unwind-persona-pill">${persona}</span></h4>
        <div class="unwind-kpi-grid unwind-kpi-grid-compact">
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Unique Scenes</div>
            <div class="unwind-kpi-value">${uniqueScenes}</div>
            <div class="unwind-kpi-meta">across ${totalEvents} ${metricLabel.toLowerCase()}</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Top 5 Share</div>
            <div class="unwind-kpi-value">${top5SharePct}%</div>
            <div class="unwind-kpi-meta">of all ${metricLabel.toLowerCase()}</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">One-Time Favorites</div>
            <div class="unwind-kpi-value">${oneTimePct}%</div>
            <div class="unwind-kpi-meta">${oneTimeScenes} of ${uniqueScenes} scenes</div>
          </div>
        </div>
        ${comebackHtml}
      </div>`;
  }

  function renderReleaseEra({ releaseEra }) {
    if (!releaseEra) {
      return "";
    }

    const missingNote =
      releaseEra.missingCount > 0
        ? `<p class="unwind-footnote">Excludes ${releaseEra.missingCount} ${releaseEra.metricLabel.toLowerCase()} without a release date.</p>`
        : "";

    return `
      <div class="col-md-12">
        <h3 class="section-title">Release Era Breakdown</h3>
        <h4 class="section-subtitle">${releaseEra.metricLabel} grouped by scene release year</h4>
        <div class="unwind-kpi-grid unwind-kpi-grid-compact">
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Top Release Year</div>
            <div class="unwind-kpi-value">${releaseEra.topYear}</div>
            <div class="unwind-kpi-meta">${releaseEra.topPct}% of dated ${releaseEra.metricLabel.toLowerCase()} (${releaseEra.topCount})</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Median Year</div>
            <div class="unwind-kpi-value">${releaseEra.medianYear}</div>
            <div class="unwind-kpi-meta">typical release vintage</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Span</div>
            <div class="unwind-kpi-value unwind-kpi-value-text">${releaseEra.earliestYear} – ${releaseEra.latestYear}</div>
            <div class="unwind-kpi-meta">${releaseEra.latestYear - releaseEra.earliestYear + 1} year range</div>
          </div>
        </div>
        <div class="unwind-chart-wrapper">
          <canvas id="release-era-chart"></canvas>
        </div>
        ${missingNote}
      </div>`;
  }

  function renderSceneLengths({ sceneLengths }) {
    if (!sceneLengths) {
      return "";
    }

    const formatHoursMinutes = (seconds) => {
      const totalMins = Math.round(seconds / 60);
      if (totalMins < 60) return `${totalMins}m`;
      const hours = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      return `${hours}h ${String(mins).padStart(2, "0")}m`;
    };

    const renderSpotlight = (label, scene) => {
      if (!scene) return "";
      return `
        <a href="/scenes/${scene.id}" class="unwind-clickable">
          <div class="unwind-spotlight-card unwind-hover-lift">
            <div class="unwind-spotlight-image" style="${scene.image_path ? `background-image: url('${scene.image_path}');` : ""}"></div>
            <div class="unwind-spotlight-body">
              <div class="unwind-kpi-label">${label}</div>
              <div class="unwind-spotlight-title">${escapeHtml(scene.title)}</div>
              <div class="unwind-kpi-meta">${formatDuration(scene.duration)}</div>
            </div>
          </div>
        </a>
      `;
    };

    const spotlightsHtml =
      sceneLengths.longestScene || sceneLengths.shortestScene
        ? `
          <div class="unwind-spotlight-grid">
            ${renderSpotlight("Longest Scene", sceneLengths.longestScene)}
            ${renderSpotlight("Shortest Scene", sceneLengths.shortestScene)}
          </div>
        `
        : "";

    return `
      <div class="col-md-12">
        <h3 class="section-title">Watch Time &amp; Scene Lengths</h3>
        <h4 class="section-subtitle">Estimated from full video file durations</h4>
        <div class="unwind-kpi-grid unwind-kpi-grid-compact">
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Est. Total Runtime</div>
            <div class="unwind-kpi-value">${formatHoursMinutes(sceneLengths.totalRuntimeSeconds)}</div>
            <div class="unwind-kpi-meta">across ${sceneLengths.runtimeEventCount} ${sceneLengths.runtimeLabel}</div>
          </div>
          <div class="unwind-kpi-tile">
            <div class="unwind-kpi-label">Avg Scene Length</div>
            <div class="unwind-kpi-value">${formatDuration(sceneLengths.avgDurationSeconds)}</div>
            <div class="unwind-kpi-meta">by ${sceneLengths.lengthLabel.toLowerCase()}</div>
          </div>
        </div>
        <div class="unwind-chart-wrapper unwind-chart-wrapper-sm">
          <canvas id="scene-length-chart"></canvas>
        </div>
        ${spotlightsHtml}
      </div>`;
  }

  function renderStreaks(
    {
      longestStreak,
      longestStreakStart,
      longestStreakEnd,
      longestDrySpell,
      longestDrySpellStart,
      longestDrySpellEnd,
    },
    oCountEvents,
  ) {
    if (
      oCountEvents.length === 0 ||
      (longestStreak === 0 && longestDrySpell === 0)
    ) {
      return "";
    }

    const renderStreakTimeline = (
      duration,
      startDate,
      endDate,
      title,
      colorClass,
    ) => {
      if (duration === 0) {
        return "";
      }
      const numSegments = Math.min(duration, 50);
      let segmentsHtml = "";
      for (let i = 0; i < numSegments; i++) {
        segmentsHtml += `<div class="streak-timeline-segment ${colorClass}"></div>`;
      }

      return `
        <div class="streak-timeline-wrapper">
          <p class="streak-timeline-title">${title} (${duration} days)</p>
          <div class="streak-timeline-container">
            <span class="streak-timeline-date">${formatDate(startDate)}</span>
            ${segmentsHtml}
            <span class="streak-timeline-date">${formatDate(endDate)}</span>
          </div>
        </div>
      `;
    };

    return `
      <div class="col-md-12">
        <h3 class="section-title">Anticipation and Release</h3>
        ${renderStreakTimeline(longestStreak, longestStreakStart, longestStreakEnd, "This streak of o-counts ignited excitement day after day for you", "streak-green")}
        ${renderStreakTimeline(longestDrySpell, longestDrySpellStart, longestDrySpellEnd, "This dry spell offered you a moment of reflection", "streak-red")}
      </div>`;
  }

  function renderSessionDurations({
    sessions,
    longestSessions,
    shortestSessions,
  }) {
    if (!sessions || sessions.length < 5) {
      return "";
    }

    const maxDuration = Math.max(...sessions.map((s) => s.duration));
    const NINE_MINUTES_IN_SECONDS = 9 * 60; // 9 minutes to give some space to the 8 min marker, should the sessions all be short
    const timelineMaxDuration = Math.max(NINE_MINUTES_IN_SECONDS, maxDuration);

    const MAX_LINE_PERCENTAGE = 90;

    const renderSessionItem = (session) => {
      // Ensure timelineMaxDuration is not 0
      const normalizedDuration =
        timelineMaxDuration > 0 ? session.duration / timelineMaxDuration : 0;
      const lineWidth = normalizedDuration * MAX_LINE_PERCENTAGE; // Line width in percentage

      const fiveMinMarkerPosition =
        timelineMaxDuration > 0
          ? (300 / timelineMaxDuration) * MAX_LINE_PERCENTAGE
          : 0;
      const eightMinMarkerPosition =
        timelineMaxDuration > 0
          ? (480 / timelineMaxDuration) * MAX_LINE_PERCENTAGE
          : 0;

      const backgroundStyle = session.image_path
        ? `background-image: url('${session.image_path}');`
        : "";

      return `
        <a href="/scenes/${session.sceneId}" class="unwind-clickable">
          <div class="session-item unwind-hover-lift">
            <div class="session-image" style="${backgroundStyle}"></div>
            <div class="session-details">
              <div class="session-title">${session.sceneTitle}</div>
              <div class="session-timeline-wrapper">
                <div class="session-timeline-container">
                  <div class="session-duration-line" style="width: ${lineWidth}%;"></div>
                  ${fiveMinMarkerPosition > 0 && fiveMinMarkerPosition < MAX_LINE_PERCENTAGE ? `<div class="session-marker session-marker-5min" data-label="5m" style="left: ${fiveMinMarkerPosition}%;"></div>` : ""}
                  ${eightMinMarkerPosition > 0 && eightMinMarkerPosition < MAX_LINE_PERCENTAGE ? `<div class="session-marker session-marker-8min" data-label="8m" style="left: ${eightMinMarkerPosition}%;"></div>` : ""}
                </div>
                <span class="session-duration-text">${formatDuration(session.duration)}</span>
              </div>
            </div>
          </div>
        </a>
      `;
    };

    return `
      <div class="col-md-12">
        <h3 class="section-title">Longest Thrills and Shortest Highs</h3>
        <div class="session-lists-container">
            <div class="session-list-section">
                <p class="session-group-label">Longest Sessions</p>
                <div class="session-list">
                    ${longestSessions.map(renderSessionItem).join("")}
                </div>
            </div>
            <div class="session-ellipsis-separator-horizontal">
              <hr>
              <div>&#8943;</div>
              <hr>
            </div>
            <div class="session-list-section">
                <p class="session-group-label">Shortest Sessions</p>
                <div class="session-list">
                    ${shortestSessions.map(renderSessionItem).join("")}
                </div>
            </div>
        </div>
      </div>`;
  }

  function renderTagStats({ topTags, top3Tags }) {
    if (!topTags || topTags.length < 3) {
      return "";
    }
    return `
        <div class="col-md-12">
            <h3 class="section-title">Tag Trends</h3>
            <div class="row">
                <div class="col-md-6" style="text-align: center;">
                    <h4 class="section-subtitle">Eight Tags That Took Center Stage</h4>
                    <div style="position: relative; height:400px; max-width: 400px; margin: 0 auto;"><canvas id="tag-radar-chart"></canvas></div>
                </div>
                <div class="col-md-6" style="text-align: center;">
                    <h4 class="section-subtitle">A Closer Look At The Top 3 Tags</h4>
                    ${top3Tags.map((_, i) => `<div style="position: relative; height:130px; max-width: 300px; margin: 0 auto;"><canvas id="tag-breakdown-chart-${i}"></canvas></div>`).join("")}
                </div>
            </div>
        </div>
    `;
  }

  function renderPlayCountStats({ topPlayTags }) {
    if (!topPlayTags || topPlayTags.length < 1) {
      return "";
    }
    return `
        <div class="col-md-12" style="text-align: center;">
            <h3 class="section-title">The Tags That Captivated You This Year</h3>
            <div style="position: relative; height:400px; max-width: 600px; margin: 0 auto;"><canvas id="play-count-by-tag-chart"></canvas></div>
        </div>
    `;
  }

  function renderTimeline(stats) {
    if (stats.totalOCounts === 0) {
      return "";
    }

    const monthLabels = [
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

    const renderTimelineScreenshotGrid = (events) => {
      if (!events || events.length === 0) {
        return "";
      }
      const validEvents = events.filter(
        (e) => e.item.paths?.screenshot || e.item.paths?.thumbnail,
      );
      if (validEvents.length === 0) {
        return "";
      }

      // Sort events by date of O-count (ascending)
      validEvents.sort(
        (a, b) => new Date(a.event).getTime() - new Date(b.event).getTime(),
      );

      return `
        <div class="unwind-media-grid">
        ${validEvents
          .map((e) => {
            const item = e.item;
            const eventDate = new Date(e.event);
            const dateString = formatDate(eventDate);
            const itemUrl =
              item.__typename === "Scene"
                ? `/scenes/${item.id}`
                : `/images/${item.id}`;

            return `
                    <a href="${itemUrl}" class="unwind-clickable unwind-media-tile unwind-hover-lift">
                        <div class="timeline-screenshot-item" style="background-image: url('${
                          item.paths?.screenshot || item.paths?.thumbnail
                        }');">
                            <div class="timeline-item-overlay unwind-text-shadow">
                                <span class="timeline-item-date">${dateString}</span>
                            </div>
                        </div>
                    </a>
                `;
          })
          .join("")}
        </div>
    `;
    };

    let timelineHtml = `<div class="col-md-12">
      <h3 class="section-title">A Journey Through the Months</h3>
      <h4 class="section-subtitle">A Timeline of O-Count Events</h4>
      <ul class="timeline">`;

    stats.timeline.forEach((monthEvents, i) => {
      if (monthEvents.length > 0) {
        const liClass = i % 2 === 1 ? " timeline-left" : " timeline-right";
        timelineHtml +=
          `
                <li class="` +
          liClass +
          `">
                  <div class="timeline-badge">${monthEvents.length}</div>
                  <div class="timeline-panel">
                    <div class="timeline-heading">
                      <h4 class="timeline-title section-subtitle">${monthLabels[i]}</h4>
                    </div>
                    <div class="timeline-body">
                      ${renderTimelineScreenshotGrid(monthEvents)}
                    </div>
                  </div>
                </li>
            `;
      }
    });

    timelineHtml += "</ul></div>";
    return timelineHtml;
  }

  function drawMonthlyMomentumChart(monthlyMomentum) {
    if (!monthlyMomentum || typeof Chart === "undefined") {
      return;
    }
    const ctx = document.getElementById("monthly-momentum-chart");
    if (!ctx) return;
    if (ctx.chart) {
      ctx.chart.destroy();
    }
    const monthLabels = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    ctx.chart = new Chart(ctx, {
      type: "bar",
      data: {
        labels: monthLabels,
        datasets: [
          {
            label: "Plays",
            data: monthlyMomentum.monthlyPlays,
            backgroundColor: "rgba(72, 175, 240, 0.45)",
            borderColor: "rgba(72, 175, 240, 1)",
            borderWidth: 1,
            borderRadius: 3,
          },
          {
            label: "O-Counts",
            data: monthlyMomentum.monthlyOCounts,
            backgroundColor: "rgba(61, 204, 145, 0.5)",
            borderColor: "rgba(61, 204, 145, 1)",
            borderWidth: 1,
            borderRadius: 3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            ticks: { color: "#a7b6c2" },
            grid: { color: "rgba(255, 255, 255, 0.08)" },
          },
          y: {
            beginAtZero: true,
            ticks: { color: "#a7b6c2", precision: 0 },
            grid: { color: "rgba(255, 255, 255, 0.08)" },
          },
        },
        plugins: {
          legend: {
            position: "top",
            labels: { color: "#f5f8fa" },
          },
        },
      },
    });
  }

  function drawCharts(stats) {
    drawMonthlyMomentumChart(stats.monthlyMomentum);
    if (stats.releaseEra && window.stashGraphs?.drawBarChart) {
      window.stashGraphs.drawBarChart(
        "release-era-chart",
        stats.releaseEra.labels,
        stats.releaseEra.data,
        stats.releaseEra.metricLabel,
        `Release Year (${stats.releaseEra.metricLabel})`,
        "rgba(72, 175, 240, 0.45)",
        "rgba(72, 175, 240, 1)",
      );
    }
    if (stats.sceneLengths && window.stashGraphs?.drawBarChart) {
      window.stashGraphs.drawBarChart(
        "scene-length-chart",
        stats.sceneLengths.bucketLabels,
        stats.sceneLengths.bucketCounts,
        stats.sceneLengths.lengthLabel,
        `Scene Length Distribution (${stats.sceneLengths.lengthLabel})`,
        "rgba(61, 204, 145, 0.45)",
        "rgba(61, 204, 145, 1)",
      );
    }
    console.log(window.stashGraphs);
    if (stats.topTags?.length >= 3 && window.stashGraphs?.drawRadarChart) {
      console.log("Attempting to draw radar chart");
      const radarLabels = stats.topTags.map(([name, _]) => name);
      const radarData = {
        label: "O-Counts",
        data: stats.topTags.map(([_, data]) => data.count),
        fill: true,
        backgroundColor: "rgba(61, 204, 145, 0.2)",
        borderColor: "rgb(61, 204, 145)",
        pointBackgroundColor: "rgb(61, 204, 145)",
      };
      window.stashGraphs.drawRadarChart(
        "tag-radar-chart",
        radarLabels,
        [radarData],
        "Top 8 Tags",
      );
    } else {
      console.log("Skipping drawing radar chart");
    }
    if (stats.top3Tags?.length > 0 && window.stashGraphs?.drawBarChart) {
      const monthLabels = [
        "Jan",
        "Feb",
        "Mar",
        "Apr",
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct",
        "Nov",
        "Dec",
      ];
      stats.top3Tags.forEach(([name, tagData], i) => {
        window.stashGraphs.drawBarChart(
          `tag-breakdown-chart-${i}`,
          monthLabels,
          tagData.byMonth,
          "O-Counts",
          `${name} - Monthly O-Counts`,
          "rgba(245, 196, 81, 0.45)",
          "rgba(245, 196, 81, 1)",
        );
      });
    }
    if (stats.topPlayTags?.length >= 1 && window.stashGraphs?.drawBarChart) {
      const playCountLabels = stats.topPlayTags.map(([name, _]) => name);
      const playCountData = stats.topPlayTags.map(([_, data]) => data.count);
      window.stashGraphs.drawBarChart(
        "play-count-by-tag-chart",
        playCountLabels,
        playCountData,
        "Play Count",
        "Top Tags by Play Count",
        "rgba(72, 175, 240, 0.45)",
        "rgba(72, 175, 240, 1)",
        "y",
      );
    }
  }

  // ==============
  // Main Functions
  // ==============
  async function getAvailableYears() {
    const variables = {
      scene_filter: {
        OR: {
          o_counter: { value: 0, modifier: "GREATER_THAN" },
          play_count: { value: 0, modifier: "GREATER_THAN" },
        },
      },
    };
    const data = await csLib.callGQL({ query: HISTORY_QUERY, variables });
    console.log(data);
    const years = new Set();
    const currentYear = new Date().getFullYear();
    const scenes = data?.findScenes?.scenes || [];

    scenes.forEach((s) => {
      if (s.o_history) {
        s.o_history.forEach((o) => years.add(new Date(o).getFullYear()));
      }
      if (s.play_history) {
        s.play_history.forEach((p) => years.add(new Date(p).getFullYear()));
      }
    });

    return Array.from(years)
      .filter((year) => year <= currentYear)
      .sort((a, b) => b - a);
  }

  async function generateStatsForYear(year) {
    const contentDiv = document.getElementById("unwind-stats-content");
    const safeYear = Number.parseInt(year, 10);
    const loadingParagraph = document.createElement("p");
    loadingParagraph.textContent = `Loading statistics for ${Number.isNaN(safeYear) ? "" : safeYear}...`;
    contentDiv.replaceChildren(loadingParagraph);
    try {
      const yearStart = new Date(safeYear, 0, 1, 0, 0, 0, 0).toISOString();
      const yearEnd = new Date(safeYear, 11, 31, 23, 59, 59, 999).toISOString();
      const createdAtFilter = {
        created_at: {
          modifier: "BETWEEN",
          value: yearStart,
          value2: yearEnd,
        },
      };
      const variables = {
        scene_filter: {
          OR: {
            o_counter: { value: 0, modifier: "GREATER_THAN" },
            play_count: { value: 0, modifier: "GREATER_THAN" },
          },
        },
        new_scene_filter: createdAtFilter,
        new_image_filter: createdAtFilter,
      };
      const data = await csLib.callGQL({
        query: UNWIND_ITEMS_QUERY,
        variables,
      });
      const allScenes = data.findScenes.scenes || [];

      const oCountEvents = [];
      const playEvents = [];
      allScenes.forEach((s) => {
        if (s.o_history) {
          s.o_history.forEach((o) => {
            if (new Date(o).getFullYear() == year)
              oCountEvents.push({ item: s, event: o });
          });
        }
        if (s.play_history) {
          s.play_history.forEach((p) => {
            if (new Date(p).getFullYear() == year)
              playEvents.push({ item: s, event: p });
          });
        }
      });

      const stats = {};
      calculateGeneralStats(
        stats,
        oCountEvents,
        allScenes,
        data.newScenes,
        data.newImages,
        year,
      );
      calculateYearOverYear(stats, allScenes, oCountEvents, playEvents, year);
      calculateMonthlyMomentum(stats, oCountEvents, playEvents, year);
      calculateStreaks(stats, oCountEvents, year);
      calculateLibraryAgeSplit(stats, oCountEvents, playEvents, year);
      calculateReleaseEra(stats, oCountEvents, playEvents);
      calculateVarietyStats(stats, oCountEvents, playEvents);
      calculateSceneLengths(stats, oCountEvents, playEvents);
      calculateTagStats(stats, oCountEvents);
      calculatePlayCountStats(stats, playEvents);
      await calculateTopPerformers(stats, oCountEvents);
      await calculateTopMedia(stats, oCountEvents, playEvents);
      await calculateEfficiencyStats(stats, oCountEvents, playEvents);
      calculateSessionDurations(stats, allScenes, year);
      calculateTimelineData(stats, oCountEvents);

      const sections = [
        renderGeneralStats(stats),
        renderYearOverYear(stats),
        renderMonthlyMomentum(stats),
        renderStreaks(stats, oCountEvents),
        renderLibraryAgeSplit(stats),
        renderReleaseEra(stats),
        renderVarietyStats(stats),
        renderSceneLengths(stats),
        renderTagStats(stats),
        renderPlayCountStats(stats),
        renderTopPerformers(stats),
        renderTopMedia(stats),
        renderEfficiencyStats(stats),
        renderSessionDurations(stats),
        renderTimeline(stats),
      ]
        .map((s) => (s ? `<div class="row unwind-section-card">${s}</div>` : null))
        .filter((s) => s)
        .join("");

      contentDiv.innerHTML = sections;

      drawCharts(stats);
    } catch (e) {
      console.error(e);
      contentDiv.innerHTML = `<p style="color: red;">Error generating statistics: ${e.message}</p>`;
    }
  }

  async function renderUnwindStatsSection(targetElement) {
    let statsContainer = targetElement.querySelector("#unwind-stats-section");
    if (statsContainer) {
      return;
    }

    statsContainer = document.createElement("div");
    statsContainer.id = "unwind-stats-section";
    statsContainer.className = "unwind-plugin-container";
    statsContainer.innerHTML = `
        <div class="unwind-header">
        <h2>Unwind:</h2>
        <div class="year-selector-container">
            <select id="unwind-year-selector" class="form-control unwind-year-selector-style"></select>
        </div>
        <h2>in Review</h2>
        </div>
        <div id="unwind-stats-content"><p>Loading available years...</p></div>
    `;
    targetElement.appendChild(statsContainer);

    const yearSelector = document.getElementById("unwind-year-selector");
    const contentDiv = document.getElementById("unwind-stats-content");

    try {
      const availableYears = await getAvailableYears();
      if (availableYears.length > 0) {
        yearSelector.innerHTML = "";
        availableYears.forEach((year) => {
          const option = document.createElement("option");
          option.value = year;
          option.textContent = year;
          yearSelector.appendChild(option);
        });
        yearSelector.addEventListener("change", (e) =>
          generateStatsForYear(Number.parseInt(e.target.value, 10)),
        );
        generateStatsForYear(availableYears[0]);
      } else {
        contentDiv.innerHTML =
          "<p>No completed years with data available to generate statistics.</p>";
        yearSelector.style.display = "none";
      }
    } catch (e) {
      console.error(e);
      contentDiv.innerHTML = `<p style="color: red;">Error loading data: ${e.message}</p>`;
    }
  }

  if (typeof csLib !== "undefined" && csLib.PathElementListener) {
    csLib.PathElementListener(
      "/stats",
      "div.container-fluid div.mt-5",
      renderUnwindStatsSection,
    );
  } else {
    console.error(
      "CommunityScriptsUILibrary (csLib) not found or PathElementListener is missing.",
    );
  }

  console.log("Unwind Plugin fully initialized");
})();
