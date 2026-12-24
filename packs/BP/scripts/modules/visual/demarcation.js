/**
 * @module visual/demarcation
 * Lightweight zero-entity pre-confirmation world demarcation & active-area highlighting.
 * Uses per-player `ta:border_marker` particles (vanilla `textures/particle/particles`,
 * Molang RGB + lifetime) with `minecraft:colored_flame_particle` fallback, strictly
 * capped at `<= policy.maxParticlesPerRefresh` (default 48) every `particleIntervalTicks`
 * (default 10) and **zero idle intervals** when no sessions are active.
 */

import { generatePerimeterPoints } from "../core/geometry.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";

export const PRIMARY_PARTICLE_ID = "ta:border_marker";
export const FALLBACK_PARTICLE_ID = "minecraft:colored_flame_particle";
export const DEFAULT_HIGHLIGHT_TICKS = 200;

const COLOR_PREVIEW = Object.freeze({ red: 0.15, green: 0.9, blue: 1.0 });
const COLOR_PREVIEW_CORNER = Object.freeze({ red: 1.0, green: 0.85, blue: 0.2 });
const COLOR_HIGHLIGHT = Object.freeze({ red: 0.2, green: 0.95, blue: 0.45 });
const COLOR_HIGHLIGHT_CORNER = Object.freeze({ red: 1.0, green: 0.95, blue: 0.35 });
const COLOR_OVERLAP = Object.freeze({ red: 1.0, green: 0.28, blue: 0.28 });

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

function isPlayerValid(player) {
  if (!player || typeof player !== "object") return false;
  try {
    if (typeof player.isValid === "boolean" && !player.isValid) return false;
    if (typeof player.isValid === "function" && !player.isValid()) return false;
    return typeof player.id === "string" && player.id.length > 0;
  } catch {
    return false;
  }
}

function clampY(dimension, dimensionId, rawY) {
  let minY = -64;
  let maxY = 319;
  if (dimensionId === "minecraft:nether") {
    minY = 0;
    maxY = 126;
  } else if (dimensionId === "minecraft:the_end") {
    minY = 0;
    maxY = 255;
  }
  const hr = dimension?.heightRange;
  if (hr && typeof hr.min === "number" && Number.isFinite(hr.min)) {
    minY = hr.min;
  }
  if (hr && typeof hr.max === "number" && Number.isFinite(hr.max)) {
    maxY = hr.max - 1;
  }
  const base = typeof rawY === "number" && Number.isFinite(rawY) ? rawY : 64;
  return Math.max(minY, Math.min(maxY, base));
}

function resolveCurrentTick(system, fallbackTick) {
  if (system && typeof system.currentTick === "number" && Number.isFinite(system.currentTick)) {
    return system.currentTick;
  }
  return fallbackTick;
}

/**
 * Create the lightweight demarcation controller.
 * @param {{
 *   world: any,
 *   system: any,
 *   stateStore: any,
 *   pubsub?: any,
 *   logger?: any,
 *   MolangVariableMap?: new () => any,
 * }} deps
 */
export function createDemarcation(deps = {}) {
  const world = deps.world;
  const system = deps.system;
  const stateStore = deps.stateStore;
  const pubsub = deps.pubsub ?? null;
  const logger = deps.logger ?? null;
  const MolangCtor = deps.MolangVariableMap ?? null;

  /** @type {Map<string, any>} Live player refs keyed by playerId (purged on stop/leave) */
  const playerRefs = new Map();
  /** @type {Map<string, { kind: "preview"|"highlight", session: any, expiresAtTick: number, points: Array<any>, hasOverlap: boolean }>} */
  const sessions = new Map();

  let intervalHandle = null;
  let intervalPeriod = 0;
  let localTickFallback = 0;
  let lastRefreshTick = -9999;
  let primaryParticleBroken = false;
  let totalParticlesSpawned = 0;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  function getPolicy() {
    const p = stateStore?.getPolicy?.() ?? {};
    return {
      previewTtlTicks: typeof p.previewTtlTicks === "number" ? Math.max(20, p.previewTtlTicks) : 600,
      particleIntervalTicks: typeof p.particleIntervalTicks === "number" ? Math.max(4, p.particleIntervalTicks) : 10,
      maxParticlesPerRefresh: typeof p.maxParticlesPerRefresh === "number" ? Math.max(1, Math.min(64, p.maxParticlesPerRefresh)) : 48,
      defaultLanguage: p.defaultLanguage === "en_US" ? "en_US" : "pt_BR",
    };
  }

  function resolvePlayer(playerId) {
    const cached = playerRefs.get(playerId);
    if (isPlayerValid(cached)) return cached;
    if (world && typeof world.getAllPlayers === "function") {
      try {
        for (const p of world.getAllPlayers()) {
          if (isPlayerValid(p) && p.id === playerId) {
            playerRefs.set(playerId, p);
            return p;
          }
        }
      } catch {
        // ignore lookup failure
      }
    }
    return null;
  }

  function getDimension(dimensionId) {
    if (!world || typeof world.getDimension !== "function") return null;
    try {
      return world.getDimension(dimensionId) ?? null;
    } catch {
      return null;
    }
  }

  function buildMolang(rgb, isCorner, lifetimeSec) {
    if (!MolangCtor) return undefined;
    try {
      const m = new MolangCtor();
      if (typeof m.setFloat === "function") {
        m.setFloat("variable.color.r", rgb.red);
        m.setFloat("variable.color.g", rgb.green);
        m.setFloat("variable.color.b", rgb.blue);
        m.setFloat("variable.size", isCorner ? 0.34 : 0.22);
        m.setFloat("variable.lifetime", lifetimeSec);
      }
      return m;
    } catch {
      return undefined;
    }
  }

  function stopIntervalIfIdle() {
    if (sessions.size > 0) return;
    if (intervalHandle !== null && system && typeof system.clearRun === "function") {
      try {
        system.clearRun(intervalHandle);
      } catch {
        // ignore
      }
    }
    intervalHandle = null;
    intervalPeriod = 0;
  }

  function ensureInterval() {
    if (sessions.size === 0 || !system || typeof system.runInterval !== "function") return;
    const { particleIntervalTicks } = getPolicy();
    if (intervalHandle !== null && intervalPeriod === particleIntervalTicks) return;
    if (intervalHandle !== null && typeof system.clearRun === "function") {
      try {
        system.clearRun(intervalHandle);
      } catch {
        // ignore
      }
    }
    intervalPeriod = particleIntervalTicks;
    intervalHandle = system.runInterval(() => {
      tick();
    }, particleIntervalTicks);
  }

  function spawnMarker(player, dimension, dimensionId, pt, rgb, lifetimeSec) {
    if (!dimension) return false;
    const loc = { x: pt.x, y: pt.y, z: pt.z };

    // Explicit unloaded-chunk guard before spawning
    if (typeof dimension.isChunkLoaded === "function") {
      try {
        if (!dimension.isChunkLoaded(loc)) return false;
      } catch {
        return false;
      }
    }

    const molang = buildMolang(rgb, pt.isCorner, lifetimeSec);
    const usePrimary = !primaryParticleBroken;
    const particleId = usePrimary ? PRIMARY_PARTICLE_ID : FALLBACK_PARTICLE_ID;

    // Prefer per-player spawnParticle so previews remain private and lightweight
    if (typeof player.spawnParticle === "function") {
      try {
        if (molang !== undefined && usePrimary) {
          player.spawnParticle(particleId, loc, molang);
        } else {
          player.spawnParticle(particleId, loc);
        }
        return true;
      } catch (err) {
        if (usePrimary) {
          primaryParticleBroken = true;
          logger?.warn?.("visual/demarcation", "Primary particle failed; switching to fallback", {
            error: String(err?.message ?? err),
          });
          try {
            player.spawnParticle(FALLBACK_PARTICLE_ID, loc);
            return true;
          } catch {
            return false;
          }
        }
        // Fallback to dimension.spawnParticle only if player.spawnParticle threw unexpectedly
      }
    }

    if (typeof dimension.spawnParticle === "function") {
      const useDimPrimary = molang !== undefined && !primaryParticleBroken;
      try {
        if (useDimPrimary) {
          dimension.spawnParticle(PRIMARY_PARTICLE_ID, loc, molang);
        } else {
          dimension.spawnParticle(FALLBACK_PARTICLE_ID, loc);
        }
        return true;
      } catch (err) {
        if (useDimPrimary) {
          primaryParticleBroken = true;
          logger?.warn?.("visual/demarcation", "Primary dimension particle failed; switching to fallback", {
            error: String(err?.message ?? err),
          });
          try {
            dimension.spawnParticle(FALLBACK_PARTICLE_ID, loc);
            return true;
          } catch {
            return false;
          }
        }
        return false;
      }
    }

    return false;
  }

  function renderSession(playerId, entry, nowTick, policy) {
    const player = resolvePlayer(playerId);
    if (!player) {
      cleanupSession(playerId, entry.kind, "player_left");
      return 0;
    }

    const playerDimId = player.dimension?.id ?? entry.session.dimensionId;
    if (playerDimId !== entry.session.dimensionId) {
      // Do not spawn cross-dimension particles; keep session alive until TTL
      return 0;
    }

    const dim = getDimension(entry.session.dimensionId);
    if (!dim) return 0;

    const lifetimeSec = Math.max(0.5, (policy.particleIntervalTicks / 20) * 1.4);
    const maxPts = Math.min(entry.points.length, policy.maxParticlesPerRefresh);
    let spawned = 0;

    for (let i = 0; i < maxPts; i++) {
      const pt = entry.points[i];
      const clampedY = clampY(dim, entry.session.dimensionId, pt.y);
      const safePt = clampedY === pt.y ? pt : { ...pt, y: clampedY };
      let rgb;
      if (entry.kind === "preview") {
        if (entry.hasOverlap) {
          rgb = pt.isCorner ? COLOR_PREVIEW_CORNER : COLOR_OVERLAP;
        } else {
          rgb = pt.isCorner ? COLOR_PREVIEW_CORNER : COLOR_PREVIEW;
        }
      } else {
        rgb = pt.isCorner ? COLOR_HIGHLIGHT_CORNER : COLOR_HIGHLIGHT;
      }
      if (spawnMarker(player, dim, entry.session.dimensionId, safePt, rgb, lifetimeSec)) {
        spawned++;
      }
    }

    // Optional lightweight ActionBar preview status (never touches setTitle!)
    if (entry.kind === "preview" && player.onScreenDisplay?.setActionBar) {
      try {
        const remSec = Math.max(0, Math.ceil((entry.expiresAtTick - nowTick) / 20));
        const chunks = entry.session.bounds?.chunkCount ?? 0;
        const msg =
          policy.defaultLanguage === "en_US"
            ? `§b[Atlas Preview] §f${chunks} chunks §8| §e${remSec}s`
            : `§b[Prévia Atlas] §f${chunks} chunks §8| §e${remSec}s`;
        player.onScreenDisplay.setActionBar(msg);
      } catch {
        // Ignore HUD errors
      }
    }

    return spawned;
  }

  function cleanupSession(playerId, kind, reason) {
    const existing = sessions.get(playerId);
    if (!existing) return false;
    sessions.delete(playerId);
    playerRefs.delete(playerId);

    if (kind === "preview" || existing.kind === "preview") {
      stateStore?.clearPreview?.(playerId);
      if (pubsub) {
        try {
          pubsub.publish(
            TOPICS.PREVIEW_CANCELLED,
            { playerId, reason: reason ?? "user_cancelled" },
            { source: "visual/demarcation" }
          );
        } catch {
          // ignore
        }
      }
    }
    if (kind === "highlight" || existing.kind === "highlight") {
      stateStore?.clearHighlight?.(playerId);
    }

    stopIntervalIfIdle();
    return true;
  }

  /**
   * Start or replace a per-player pre-confirmation preview demarcation.
   * @param {any} player
   * @param {object} draft
   */
  function startPreview(player, draft) {
    if (!isPlayerValid(player) || !draft || !draft.bounds) return;
    const playerId = player.id;
    const policy = getPolicy();
    const nowTick = resolveCurrentTick(system, localTickFallback);
    const dimensionId = draft.dimensionId ?? player.dimension?.id ?? "minecraft:overworld";
    const ttl =
      typeof draft.ttlTicks === "number" && Number.isFinite(draft.ttlTicks) && draft.ttlTicks > 0
        ? Math.min(2400, Math.floor(draft.ttlTicks))
        : policy.previewTtlTicks;
    const dim = getDimension(dimensionId);
    const baseY =
      typeof draft.y === "number" && Number.isFinite(draft.y)
        ? draft.y
        : typeof player.location?.y === "number"
          ? Math.floor(player.location.y) + 1
          : 65;
    const y = clampY(dim, dimensionId, baseY);
    const maxPts = policy.maxParticlesPerRefresh;
    const points = generatePerimeterPoints(draft.bounds, y, maxPts);
    const expiresAtTick = nowTick + ttl;

    const session = {
      playerId,
      dimensionId,
      shape: draft.shape ?? "rect",
      bounds: draft.bounds,
      y,
      ttlTicks: ttl,
      startedAtTick: nowTick,
      expiresAtTick,
      hasOverlap: Boolean(draft.hasOverlap),
    };

    playerRefs.set(playerId, player);
    sessions.set(playerId, {
      kind: "preview",
      session,
      expiresAtTick,
      points,
      hasOverlap: Boolean(draft.hasOverlap),
    });
    stateStore?.setPreview?.(playerId, session);
    stateStore?.clearHighlight?.(playerId);

    // Emit immediate first frame so player sees bounds right away
    const spawned = renderSession(playerId, sessions.get(playerId), nowTick, policy);
    totalParticlesSpawned += spawned;
    lastRefreshTick = nowTick;

    ensureInterval();

    if (pubsub) {
      try {
        pubsub.publish(
          TOPICS.PREVIEW_UPDATED,
          {
            playerId,
            dimensionId,
            bounds: draft.bounds,
            expiresAtTick,
            remainingTicks: ttl,
          },
          { source: "visual/demarcation" }
        );
      } catch {
        // ignore
      }
    }
  }

  /**
   * Stop an active preview for a player.
   * @param {string} playerId
   * @param {string} [reason="user_cancelled"]
   */
  function stopPreview(playerId, reason = "user_cancelled") {
    const entry = sessions.get(playerId);
    if (!entry) {
      stateStore?.clearPreview?.(playerId);
      return;
    }
    if (entry.kind !== "preview") return;
    cleanupSession(playerId, "preview", reason);
  }

  /**
   * Temporarily highlight an existing active area's perimeter for a player.
   * @param {any} player
   * @param {object} area
   * @param {number} [durationTicks=200]
   */
  function startHighlight(player, area, durationTicks = DEFAULT_HIGHLIGHT_TICKS) {
    if (!isPlayerValid(player) || !area || !area.bounds) return;
    const playerId = player.id;
    const policy = getPolicy();
    const nowTick = resolveCurrentTick(system, localTickFallback);
    const dimensionId = area.dimensionId ?? player.dimension?.id ?? "minecraft:overworld";
    const dim = getDimension(dimensionId);
    const rawY = typeof player.location?.y === "number" ? Math.floor(player.location.y) + 1 : 65;
    const y = clampY(dim, dimensionId, rawY);
    const ttl =
      typeof durationTicks === "number" && Number.isFinite(durationTicks) && durationTicks > 0
        ? Math.min(1200, Math.floor(durationTicks))
        : DEFAULT_HIGHLIGHT_TICKS;
    const points = generatePerimeterPoints(area.bounds, y, policy.maxParticlesPerRefresh);
    const expiresAtTick = nowTick + ttl;

    const session = {
      playerId,
      areaId: area.id,
      dimensionId,
      bounds: area.bounds,
      y,
      startedAtTick: nowTick,
      expiresAtTick,
    };

    // If replacing a preview, clear preview state cleanly
    const prev = sessions.get(playerId);
    if (prev && prev.kind === "preview") {
      stateStore?.clearPreview?.(playerId);
    }

    playerRefs.set(playerId, player);
    sessions.set(playerId, {
      kind: "highlight",
      session,
      expiresAtTick,
      points,
      hasOverlap: false,
    });
    stateStore?.setHighlight?.(playerId, session);

    const spawned = renderSession(playerId, sessions.get(playerId), nowTick, policy);
    totalParticlesSpawned += spawned;
    lastRefreshTick = nowTick;

    ensureInterval();
  }

  /**
   * Stop an active highlight for a player.
   * @param {string} playerId
   */
  function stopHighlight(playerId) {
    const entry = sessions.get(playerId);
    if (!entry) {
      stateStore?.clearHighlight?.(playerId);
      return;
    }
    if (entry.kind !== "highlight") return;
    cleanupSession(playerId, "highlight", "user_cancelled");
  }

  /**
   * Refresh active demarcation sessions and expire stale ones.
   * Zero work performed when `sessions.size === 0`.
   */
  function tick() {
    if (sessions.size === 0) {
      stopIntervalIfIdle();
      return { refreshed: 0, expired: 0, particlesSpawned: 0 };
    }
    localTickFallback += Math.max(1, intervalPeriod || 10);
    const nowTick = resolveCurrentTick(system, localTickFallback);
    const policy = getPolicy();

    let refreshed = 0;
    let expired = 0;
    let particlesSpawned = 0;

    for (const [playerId, entry] of [...sessions.entries()]) {
      if (nowTick >= entry.expiresAtTick) {
        cleanupSession(playerId, entry.kind, "expired");
        expired++;
        continue;
      }
      const spawned = renderSession(playerId, entry, nowTick, policy);
      particlesSpawned += spawned;
      refreshed++;
    }

    totalParticlesSpawned += particlesSpawned;
    lastRefreshTick = nowTick;
    stopIntervalIfIdle();
    return { refreshed, expired, particlesSpawned };
  }

  function getActiveSessionCount() {
    return sessions.size;
  }

  function getMetrics() {
    return Object.freeze({
      activeSessions: sessions.size,
      intervalActive: intervalHandle !== null,
      primaryParticleBroken,
      totalParticlesSpawned,
      lastRefreshTick,
    });
  }

  function dispose() {
    for (const [playerId, entry] of [...sessions.entries()]) {
      sessions.delete(playerId);
      playerRefs.delete(playerId);
      if (entry.kind === "preview") stateStore?.clearPreview?.(playerId);
      if (entry.kind === "highlight") stateStore?.clearHighlight?.(playerId);
    }
    stopIntervalIfIdle();
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    unsubscribers.length = 0;
  }

  // Wire Pub/Sub subscriptions if bus provided
  if (pubsub) {
    ensureTopic(pubsub, TOPICS.PREVIEW_START_REQUESTED);
    ensureTopic(pubsub, TOPICS.PREVIEW_UPDATED);
    ensureTopic(pubsub, TOPICS.PREVIEW_CANCELLED);
    ensureTopic(pubsub, TOPICS.AREA_HIGHLIGHT_REQUESTED);
    ensureTopic(pubsub, TOPICS.AREA_CREATED);
    ensureTopic(pubsub, TOPICS.AREA_REMOVED);
    ensureTopic(pubsub, TOPICS.ADMIN_PURGE_ALL_COMPLETED);
    ensureTopic(pubsub, TOPICS.SYSTEM_PLAYER_LEFT);
    ensureTopic(pubsub, TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN);

    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.PREVIEW_START_REQUESTED,
        (env) => {
          const p = env.payload ?? {};
          const player = p.player ?? resolvePlayer(p.playerId);
          if (player) startPreview(player, p);
        },
        { ownerModule: "visual/demarcation" }
      ),
      pubsub.subscribe(
        TOPICS.PREVIEW_CANCELLED,
        (env) => {
          const p = env.payload ?? {};
          // Avoid re-publishing loop when already emitted by cleanupSession
          const entry = sessions.get(p.playerId);
          if (entry && entry.kind === "preview") {
            sessions.delete(p.playerId);
            playerRefs.delete(p.playerId);
            stateStore?.clearPreview?.(p.playerId);
            stopIntervalIfIdle();
          } else {
            stateStore?.clearPreview?.(p.playerId);
          }
        },
        { ownerModule: "visual/demarcation" }
      ),
      pubsub.subscribe(
        TOPICS.AREA_HIGHLIGHT_REQUESTED,
        (env) => {
          const p = env.payload ?? {};
          const player = p.player ?? resolvePlayer(p.playerId);
          const area = p.area ?? stateStore?.getArea?.(p.areaId);
          if (player && area) {
            startHighlight(player, area, p.durationTicks);
          }
        },
        { ownerModule: "visual/demarcation" }
      ),
      pubsub.subscribe(
        TOPICS.AREA_CREATED,
        (env) => {
          const p = env.payload ?? {};
          if (p.playerId) stopPreview(p.playerId, "confirmed");
        },
        { ownerModule: "visual/demarcation" }
      ),
      pubsub.subscribe(
        TOPICS.AREA_REMOVED,
        (env) => {
          const p = env.payload ?? {};
          for (const [pid, entry] of [...sessions.entries()]) {
            if (entry.kind === "highlight" && entry.session.areaId === p.areaId) {
              cleanupSession(pid, "highlight", "area_removed");
            }
          }
        },
        { ownerModule: "visual/demarcation" }
      ),
      pubsub.subscribe(
        TOPICS.ADMIN_PURGE_ALL_COMPLETED,
        (env) => {
          if (env?.payload?.ok !== true) return;
          for (const [pid, entry] of [...sessions.entries()]) {
            if (entry.kind === "highlight") {
              cleanupSession(pid, "highlight", "purge_all");
            }
          }
        },
        { ownerModule: "visual/demarcation" }
      ),
      pubsub.subscribe(
        TOPICS.SYSTEM_PLAYER_LEFT,
        (env) => {
          const pid = env.payload?.playerId;
          if (pid) {
            sessions.delete(pid);
            playerRefs.delete(pid);
            stopIntervalIfIdle();
          }
        },
        { ownerModule: "visual/demarcation", priority: 50 }
      ),
      pubsub.subscribe(
        TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN,
        () => {
          dispose();
        },
        { ownerModule: "visual/demarcation" }
      )
    );
  }

  return Object.freeze({
    startPreview,
    stopPreview,
    startHighlight,
    stopHighlight,
    tick,
    getActiveSessionCount,
    getMetrics,
    dispose,
  });
}
