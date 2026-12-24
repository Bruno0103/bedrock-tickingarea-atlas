/**
 * @module visual/map_renderer
 * On-demand cooperative 13×13 chunk top-down map renderer using uniform-width
 * Unicode Block Elements (`█`/`▓`/`▒`/`░`) and Bedrock `§` formatting codes.
 * Uses `system.runJob` time-sliced scanning (16–32 cols/tick) and a bounded
 * 256-entry LRU+TTL RAM cache (zero World Dynamic Property terrain persistence).
 */

import { blockToChunk, containsChunk, boundsOverlap } from "../core/geometry.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";
import {
  GLYPH_SOLID,
  GLYPH_DARK,
  GLYPH_MEDIUM,
  GLYPH_LIGHT,
  createBlockPalette,
} from "./block_palette.js";

export const DEFAULT_GRID_SIZE = 13;
export const DEFAULT_CACHE_MAX_ENTRIES = 256;
export const DEFAULT_CACHE_TTL_TICKS = 6000; // 5 minutes at 20 TPS

function ensureTopic(pubsub, topic) {
  if (!pubsub) return;
  if (typeof pubsub.hasTopic === "function") {
    if (!pubsub.hasTopic(topic) && typeof pubsub.registerTopic === "function") {
      pubsub.registerTopic(topic, DEFAULT_TOPIC_CONFIGS[topic]);
    }
  } else if (typeof pubsub.registerTopic === "function") {
    pubsub.registerTopic(topic, DEFAULT_TOPIC_CONFIGS[topic]);
  }
}

function makeTileKey(dimensionId, cx, cz) {
  return `${dimensionId}|${cx}|${cz}`;
}

function normalizeGridSize(raw) {
  const n = typeof raw === "number" && Number.isInteger(raw) ? raw : DEFAULT_GRID_SIZE;
  const clamped = Math.max(5, Math.min(21, n));
  return clamped % 2 === 0 ? clamped + 1 : clamped;
}

function resolveTick(system, fallback) {
  if (system && typeof system.currentTick === "number" && Number.isFinite(system.currentTick)) {
    return system.currentTick;
  }
  return fallback;
}

function formatDimensionShort(dimensionId, lang) {
  if (dimensionId === "minecraft:nether") return "Nether";
  if (dimensionId === "minecraft:the_end") return lang === "en_US" ? "The End" : "The End";
  return lang === "en_US" ? "Overworld" : "Overworld";
}

/**
 * Create the cooperative on-demand map renderer.
 * @param {{
 *   world: any,
 *   system: any,
 *   stateStore: any,
 *   blockPalette?: ReturnType<typeof createBlockPalette>,
 *   pubsub?: any,
 *   logger?: any,
 * }} deps
 */
export function createMapRenderer(deps = {}) {
  const world = deps.world;
  const system = deps.system;
  const stateStore = deps.stateStore;
  const blockPalette = deps.blockPalette ?? createBlockPalette();
  const pubsub = deps.pubsub ?? null;
  const logger = deps.logger ?? null;

  /**
   * Insertion-ordered Map serving as bounded LRU cache.
   * @type {Map<string, { dimensionId: string, cell: Readonly<{ color: string, glyph: string, kind: string }>, unloaded: boolean, cachedAtTick: number }>}
   */
  const tileCache = new Map();
  let cacheHits = 0;
  let cacheMisses = 0;
  let localTick = 0;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  function getPolicy() {
    const p = stateStore?.getPolicy?.() ?? {};
    return {
      scanColsPerTick:
        typeof p.mapScanColsPerTick === "number"
          ? Math.max(8, Math.min(64, Math.floor(p.mapScanColsPerTick)))
          : 24,
      maxCacheEntries:
        typeof p.mapTileCacheMaxEntries === "number"
          ? Math.max(16, Math.min(512, Math.floor(p.mapTileCacheMaxEntries)))
          : DEFAULT_CACHE_MAX_ENTRIES,
      defaultLanguage: p.defaultLanguage === "en_US" ? "en_US" : "pt_BR",
    };
  }

  function trimCache(maxEntries) {
    while (tileCache.size > maxEntries) {
      const oldestKey = tileCache.keys().next().value;
      if (oldestKey === undefined) break;
      tileCache.delete(oldestKey);
    }
  }

  function getCachedTile(key, nowTick) {
    const entry = tileCache.get(key);
    if (!entry) return null;
    if (nowTick - entry.cachedAtTick > DEFAULT_CACHE_TTL_TICKS) {
      tileCache.delete(key);
      return null;
    }
    // Touch for LRU recency
    tileCache.delete(key);
    tileCache.set(key, entry);
    return entry;
  }

  function putCachedTile(key, dimensionId, cell, unloaded, nowTick, maxEntries) {
    // Do not poison cache with unloaded placeholders so they re-scan once loaded
    if (unloaded) return;
    tileCache.delete(key);
    tileCache.set(key, { dimensionId, cell, unloaded, cachedAtTick: nowTick });
    trimCache(maxEntries);
  }

  /**
   * Invalidate cached terrain tiles for a single dimension or globally.
   * @param {string} [dimensionId]
   * @returns {number} Number of evicted entries
   */
  function invalidateCache(dimensionId) {
    if (!dimensionId) {
      const n = tileCache.size;
      tileCache.clear();
      return n;
    }
    let removed = 0;
    for (const [k, v] of tileCache.entries()) {
      if (v.dimensionId === dimensionId) {
        tileCache.delete(k);
        removed++;
      }
    }
    return removed;
  }

  function getCacheStats() {
    const { maxCacheEntries } = getPolicy();
    return Object.freeze({
      entries: tileCache.size,
      maxEntries: maxCacheEntries,
      hits: cacheHits,
      misses: cacheMisses,
    });
  }

  /**
   * Build the Unicode grid text + metadata synchronously from scanned cells.
   */
  function assembleRenderedMap(params) {
    const {
      gridSize,
      centerCx,
      centerCz,
      dimensionId,
      playerCx,
      playerCz,
      playerSameDim,
      previewBounds,
      ownAreas,
      otherAreas,
      terrainCells,
      scannedChunks,
      cachedChunks,
      unloadedChunks,
      lang,
    } = params;

    const half = Math.floor(gridSize / 2);
    const gridLines = [];

    for (let row = 0; row < gridSize; row++) {
      const cz = centerCz - half + row;
      let line = "";
      for (let col = 0; col < gridSize; col++) {
        const cx = centerCx - half + col;
        const idx = row * gridSize + col;
        const terrain = terrainCells[idx];

        const isPlayer = playerSameDim && cx === playerCx && cz === playerCz;
        const inPreview = previewBounds ? containsChunk(previewBounds, cx, cz) : false;
        const inOwn = ownAreas.some((a) => containsChunk(a.bounds, cx, cz));
        const inOther = otherAreas.some((a) => containsChunk(a.bounds, cx, cz));

        if (isPlayer) {
          line += `§f${GLYPH_SOLID}`;
        } else if (inPreview) {
          // Highlight overlap with existing area distinctly
          line += inOwn || inOther ? `§e${GLYPH_MEDIUM}` : `§b${GLYPH_DARK}`;
        } else if (inOwn) {
          line += `§a${GLYPH_DARK}`;
        } else if (inOther) {
          line += `§c${GLYPH_MEDIUM}`;
        } else if (terrain.unloaded) {
          line += `§8${GLYPH_LIGHT}`;
        } else {
          line += `${terrain.cell.color}${terrain.cell.glyph}`;
        }
      }
      gridLines.push(line);
    }

    const dimLabel = formatDimensionShort(dimensionId, lang);
    const hasOverlap =
      previewBounds &&
      (ownAreas.some((a) => boundsOverlap(previewBounds, a.bounds)) ||
        otherAreas.some((a) => boundsOverlap(previewBounds, a.bounds)));

    const legendText =
      lang === "en_US"
        ? `§f${GLYPH_SOLID} §7You §a${GLYPH_DARK} §7Own §c${GLYPH_MEDIUM} §7Other §b${GLYPH_DARK} §7Preview §8${GLYPH_LIGHT} §7Unloaded`
        : `§f${GLYPH_SOLID} §7Você §a${GLYPH_DARK} §7Sua §c${GLYPH_MEDIUM} §7Outro §b${GLYPH_DARK} §7Prévia §8${GLYPH_LIGHT} §7N/C`;

    const headerText =
      lang === "en_US"
        ? `§l§b${dimLabel}§r §7| Chunk (${centerCx}, ${centerCz})`
        : `§l§b${dimLabel}§r §7| Chunk (${centerCx}, ${centerCz})`;

    const statsLine =
      lang === "en_US"
        ? `§7Active: §a${ownAreas.length} own §7/ §c${otherAreas.length} other${hasOverlap ? " §e(Overlap)" : ""}`
        : `§7Ativas: §a${ownAreas.length} sua(s) §7/ §c${otherAreas.length} outro(s)${hasOverlap ? " §e(Sobrep.)" : ""}`;

    const bodyText = [headerText, ...gridLines, legendText, statsLine].join("\n");

    return Object.freeze({
      gridLines: Object.freeze(gridLines),
      bodyText,
      legendText,
      centerCx,
      centerCz,
      dimensionId,
      gridSize,
      scannedChunks,
      cachedChunks,
      unloadedChunks,
    });
  }

  /**
   * Request an on-demand cooperative map render for a player.
   * Uses `system.runJob` when available so scanning yields across ticks and
   * never triggers the Bedrock Watchdog on low-RAM hosts like Galaxy A03s.
   * @param {any} player
   * @param {{
   *   centerCx: number,
   *   centerCz: number,
   *   dimensionId?: string,
   *   gridSize?: number,
   *   previewBounds?: any,
   *   filterOwnerId?: string | null,
   *   language?: string,
   * }} options
   * @returns {Promise<Readonly<object>>}
   */
  async function requestMapRender(player, options = {}) {
    const policy = getPolicy();
    const lang =
      options.language === "en_US" || options.language === "pt_BR"
        ? options.language
        : policy.defaultLanguage;

    const dimensionId = options.dimensionId ?? player?.dimension?.id ?? "minecraft:overworld";
    const gridSize = normalizeGridSize(options.gridSize);
    const half = Math.floor(gridSize / 2);

    const playerLoc = player?.location ?? { x: 0, z: 0 };
    const playerCx = blockToChunk(typeof playerLoc.x === "number" && Number.isFinite(playerLoc.x) ? playerLoc.x : 0);
    const playerCz = blockToChunk(typeof playerLoc.z === "number" && Number.isFinite(playerLoc.z) ? playerLoc.z : 0);
    const playerSameDim = (player?.dimension?.id ?? dimensionId) === dimensionId;

    const centerCx =
      typeof options.centerCx === "number" && Number.isInteger(options.centerCx)
        ? options.centerCx
        : playerCx;
    const centerCz =
      typeof options.centerCz === "number" && Number.isInteger(options.centerCz)
        ? options.centerCz
        : playerCz;

    const nowTick = resolveTick(system, ++localTick);

    let dim = null;
    if (world && typeof world.getDimension === "function") {
      try {
        dim = world.getDimension(dimensionId) ?? null;
      } catch {
        dim = null;
      }
    }

    const totalCells = gridSize * gridSize;
    const terrainCells = new Array(totalCells);
    let scannedChunks = 0;
    let cachedChunks = 0;
    let unloadedChunks = 0;

    const scanCell = (idx) => {
      const row = Math.floor(idx / gridSize);
      const col = idx % gridSize;
      const cx = centerCx - half + col;
      const cz = centerCz - half + row;
      const key = makeTileKey(dimensionId, cx, cz);

      const cached = getCachedTile(key, nowTick);
      if (cached) {
        cacheHits++;
        cachedChunks++;
        terrainCells[idx] = { cell: cached.cell, unloaded: false };
        return;
      }

      cacheMisses++;
      const blockX = cx * 16 + 8;
      const blockZ = cz * 16 + 8;
      const sample = blockPalette.sampleColumnBlock(dim, dimensionId, blockX, blockZ);
      const cell = blockPalette.getBlockCell(sample.typeId, {
        dimensionId,
        y: sample.y,
        unloaded: sample.unloaded,
      });

      if (sample.unloaded) {
        unloadedChunks++;
        terrainCells[idx] = { cell, unloaded: true };
      } else {
        scannedChunks++;
        terrainCells[idx] = { cell, unloaded: false };
        putCachedTile(key, dimensionId, cell, false, nowTick, policy.maxCacheEntries);
      }
    };

    const budget = policy.scanColsPerTick;
    if (system && typeof system.runJob === "function") {
      await new Promise((resolve) => {
        function* scanGenerator() {
          let processedInSlice = 0;
          for (let i = 0; i < totalCells; i++) {
            scanCell(i);
            processedInSlice++;
            if (processedInSlice >= budget && i < totalCells - 1) {
              processedInSlice = 0;
              yield;
            }
          }
          resolve();
        }
        try {
          system.runJob(scanGenerator());
        } catch (err) {
          logger?.warn?.("visual/map_renderer", "system.runJob failed; falling back to inline scan", {
            error: String(err?.message ?? err),
          });
          for (let i = 0; i < totalCells; i++) {
            scanCell(i);
          }
          resolve();
        }
      });
    } else {
      for (let i = 0; i < totalCells; i++) {
        scanCell(i);
      }
    }

    const viewerId = player?.id ?? "";
    const allDimAreas = stateStore?.listAreas?.({ dimensionId }) ?? [];
    const filteredAreas = options.filterOwnerId
      ? allDimAreas.filter((a) => a.ownerId === options.filterOwnerId)
      : allDimAreas;

    const ownAreas = filteredAreas.filter((a) => a.ownerId === viewerId);
    const otherAreas = filteredAreas.filter((a) => a.ownerId !== viewerId);

    return assembleRenderedMap({
      gridSize,
      centerCx,
      centerCz,
      dimensionId,
      playerCx,
      playerCz,
      playerSameDim,
      previewBounds: options.previewBounds ?? null,
      ownAreas,
      otherAreas,
      terrainCells,
      scannedChunks,
      cachedChunks,
      unloadedChunks,
      lang,
    });
  }

  function dispose() {
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    unsubscribers.length = 0;
  }

  if (pubsub) {
    ensureTopic(pubsub, TOPICS.MAP_RENDER_REQUESTED);
    ensureTopic(pubsub, TOPICS.MAP_RENDER_COMPLETED);
    ensureTopic(pubsub, TOPICS.AREA_CREATED);
    ensureTopic(pubsub, TOPICS.AREA_REMOVED);
    ensureTopic(pubsub, TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN);

    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.MAP_RENDER_REQUESTED,
        async (env) => {
          const p = env.payload ?? {};
          const renderedMap = await requestMapRender(p.player, {
            centerCx: p.centerCx,
            centerCz: p.centerCz,
            dimensionId: p.dimensionId,
            gridSize: p.gridSize,
            previewBounds: p.previewBounds ?? null,
            filterOwnerId: p.filterOwnerId ?? null,
            language: p.language,
          });
          pubsub.publish(
            TOPICS.MAP_RENDER_COMPLETED,
            {
              playerId: p.playerId ?? p.player?.id ?? "",
              renderedMap,
              requestId: env.meta?.correlationId ?? "",
            },
            { source: "visual/map_renderer", correlationId: env.meta?.correlationId ?? "" }
          );
        },
        { ownerModule: "visual/map_renderer" }
      ),
      pubsub.subscribe(
        TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN,
        () => {
          tileCache.clear();
          dispose();
        },
        { ownerModule: "visual/map_renderer" }
      )
    );
  }

  return Object.freeze({
    requestMapRender,
    invalidateCache,
    getCacheStats,
    dispose,
  });
}
