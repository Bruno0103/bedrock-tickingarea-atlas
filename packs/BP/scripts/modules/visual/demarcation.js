/**
 * @module visual/demarcation
 * Renderização de linhas wireframe brancas sobrepostas (zero entidades) para prévias
 * antes da confirmação e áreas ativas alternáveis, visíveis a **todos os jogadores**
 * na dimensão.
 *
 * Usa o material customizado `ta_border_line_overlay` no RP (`DisableDepthTest`,
 * `DisableDepthWrite`, `DisableCulling`, `Blending`, `depthFunc: "Always"`) com a
 * textura branca sólida 4x4 (`textures/particle/ta_line_white`) através das partículas
 * `ta:border_line`, `ta:border_line_flat` e `ta:border_line_vertical` emitidas via
 * `dimension.spawnParticle(...)`.
 *
 * Correções e otimizações da v1.1.1:
 * - Cor branca definida via `MolangVariableMap.setColorRGB("variable.color", ...)`,
 *   criando corretamente a struct `.r/.g/.b` exigida pelo Molang do Bedrock.
 * - Fallback `minecraft:colored_flame_particle` sempre recebe um `MolangVariableMap`
 *   branco cacheado, evitando chamas escuras/pretas (cor zero).
 * - Erros transitórios de chunk não carregado ou limites do mundo apenas pulam a
 *   partícula, sem ativar fallback nem desativar permanentemente as linhas.
 * - Outros erros só desativam as partículas primárias após 3 falhas consecutivas.
 * - Cache de `MolangVariableMap` por segmento/entrada para evitar alocações repetidas.
 * - Intervalo mínimo de refresh de 20 ticks, orçamento global de 96 partículas por
 *   refresh com rotação round-robin entre áreas visíveis e culling horizontal de
 *   160 blocos para reduzir carga no Watchdog.
 * - Mantém **zero intervalos ativos** quando não há prévias, destaques ou áreas visíveis.
 */

import { generateWireframeSegments } from "../core/geometry.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";

export const LINE_PARTICLE_ID = "ta:border_line";
export const LINE_FLAT_PARTICLE_ID = "ta:border_line_flat";
export const LINE_VERTICAL_PARTICLE_ID = "ta:border_line_vertical";
export const PRIMARY_PARTICLE_ID = LINE_PARTICLE_ID;
export const FALLBACK_PARTICLE_ID = "minecraft:colored_flame_particle";
export const DEFAULT_HIGHLIGHT_TICKS = 200;
export const DEFAULT_WIREFRAME_HEIGHT = 16;
export const LINE_HALF_THICKNESS = 0.045;
export const VERTICAL_HALF_THICKNESS = 0.055;

/** Intervalo mínimo (em ticks) entre refreshes de partículas para evitar lentidão no Watchdog. */
export const MIN_REFRESH_TICKS = 20;
/** Limite global máximo de partículas emitidas por ciclo de `tick()` somando sessões e áreas. */
export const GLOBAL_PARTICLE_BUDGET = 96;
/** Distância horizontal máxima (em blocos) entre algum jogador e a área para renderizá-la. */
export const AREA_CULL_DISTANCE = 160;
/** Número de falhas consecutivas não-espaciais antes de desativar permanentemente o primário. */
const MAX_CONSECUTIVE_PRIMARY_FAILURES = 3;

const COLOR_WHITE = Object.freeze({ red: 1.0, green: 1.0, blue: 1.0 });

/**
 * Identifica erros espaciais transitórios (chunk descarregado ou fora dos limites do mundo).
 * Esses erros nunca devem ativar fallback nem marcar as partículas primárias como quebradas,
 * pois o ponto médio do segmento pode cair em um chunk vizinho ainda não carregado.
 * @param {unknown} err
 * @returns {boolean}
 */
function isTransientLocationError(err) {
  const name = typeof err?.name === "string" ? err.name : "";
  const message = typeof err?.message === "string" ? err.message : String(err ?? "");
  const text = `${name} ${message}`.toLowerCase();
  return (
    text.includes("locationinunloadedchunk") ||
    text.includes("locationoutofworldboundaries") ||
    text.includes("unloaded") ||
    text.includes("boundar") ||
    text.includes("out of")
  );
}

/**
 * Calcula a distância horizontal mínima (em blocos, métrica Euclidiana no plano XZ)
 * entre um ponto `(x, z)` e o retângulo alinhado aos eixos definido por `bounds` (em chunks).
 * Retorna 0 caso o ponto esteja dentro do retângulo da área.
 * @param {number} px
 * @param {number} pz
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} bounds
 * @returns {number}
 */
function horizontalDistanceToBounds(px, pz, bounds) {
  const minX = bounds.minCx * 16;
  const maxX = (bounds.maxCx + 1) * 16;
  const minZ = bounds.minCz * 16;
  const maxZ = (bounds.maxCz + 1) * 16;

  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dz = pz < minZ ? minZ - pz : pz > maxZ ? pz - maxZ : 0;
  return Math.hypot(dx, dz);
}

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
 * Create the lightweight white-overlay-line demarcation controller.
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
  /** @type {Map<string, { kind: "preview"|"highlight", session: any, expiresAtTick: number, segments: Array<any>, hasOverlap: boolean, molangCache: Map<number, { line?: any, flat?: any, vertical?: any }>, molangLifetime: number }>} */
  const sessions = new Map();
  /** @type {Map<string, { areaId: string, dimensionId: string, bounds: any, yBase: number, yTop: number, segments: Array<any>, molangCache: Map<number, { line?: any, flat?: any, vertical?: any }>, molangLifetime: number }>} Persistent toggleable white lines visible to all players */
  const visibleAreas = new Map();

  let intervalHandle = null;
  let intervalPeriod = 0;
  let localTickFallback = 0;
  let lastRefreshTick = -9999;
  let primaryParticleBroken = false;
  /** Contador de falhas consecutivas não-espaciais do efeito primário. */
  let consecutivePrimaryFailures = 0;
  /** Índice rotativo para distribuir o orçamento global de forma justa entre `visibleAreas`. */
  let areaRotationOffset = 0;
  /** `MolangVariableMap` único reutilizado para o fallback colorido (`colored_flame_particle`). */
  let cachedFallbackMolang = null;
  let fallbackMolangInitialized = false;
  let totalParticlesSpawned = 0;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  function getPolicy() {
    const p = stateStore?.getPolicy?.() ?? {};
    const rawInterval = typeof p.particleIntervalTicks === "number" ? p.particleIntervalTicks : MIN_REFRESH_TICKS;
    return {
      previewTtlTicks: typeof p.previewTtlTicks === "number" ? Math.max(20, p.previewTtlTicks) : 600,
      // Impõe piso mínimo de 20 ticks para evitar sobrecarga contínua no Watchdog.
      particleIntervalTicks: Math.max(MIN_REFRESH_TICKS, rawInterval),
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

  /**
   * Define a cor branca como struct RGB Molang (`variable.color` com `.r/.g/.b`).
   * No Bedrock, usar `setFloat("variable.color.r", ...)` gera erro de membro inexistente;
   * apenas `setColorRGB("variable.color", { red, green, blue })` cria o tipo esperado.
   */
  function setWhiteColor(m) {
    if (!m || typeof m.setColorRGB !== "function") return;
    try {
      m.setColorRGB("variable.color", COLOR_WHITE);
    } catch {
      // Se o runtime rejeitar setColorRGB, ignora sem abortar a criação das demais variáveis.
    }
  }

  /**
   * Retorna (criando uma única vez) o `MolangVariableMap` branco usado no fallback
   * `minecraft:colored_flame_particle`, garantindo que a chama não fique preta/escura.
   */
  function buildFallbackMolang() {
    if (fallbackMolangInitialized) return cachedFallbackMolang;
    fallbackMolangInitialized = true;
    if (!MolangCtor) {
      cachedFallbackMolang = undefined;
      return cachedFallbackMolang;
    }
    try {
      const m = new MolangCtor();
      setWhiteColor(m);
      cachedFallbackMolang = m;
    } catch {
      cachedFallbackMolang = undefined;
    }
    return cachedFallbackMolang;
  }

  function buildLineMolang(seg, lifetimeSec) {
    if (!MolangCtor) return undefined;
    try {
      const m = new MolangCtor();
      if (typeof m.setFloat === "function") {
        setWhiteColor(m);
        m.setFloat("variable.dx", seg.dx);
        m.setFloat("variable.dy", seg.dy);
        m.setFloat("variable.dz", seg.dz);
        m.setFloat("variable.half_len", Math.max(0.25, seg.length / 2));
        m.setFloat("variable.half_thick", LINE_HALF_THICKNESS);
        m.setFloat("variable.lifetime", lifetimeSec);
      }
      return m;
    } catch {
      return undefined;
    }
  }

  function buildFlatMolang(seg, lifetimeSec) {
    if (!MolangCtor) return undefined;
    try {
      const m = new MolangCtor();
      if (typeof m.setFloat === "function") {
        setWhiteColor(m);
        const halfLen = Math.max(0.25, seg.length / 2);
        if (seg.axis === "x") {
          m.setFloat("variable.half_x", halfLen);
          m.setFloat("variable.half_z", LINE_HALF_THICKNESS);
        } else {
          m.setFloat("variable.half_x", LINE_HALF_THICKNESS);
          m.setFloat("variable.half_z", halfLen);
        }
        m.setFloat("variable.lifetime", lifetimeSec);
      }
      return m;
    } catch {
      return undefined;
    }
  }

  function buildVerticalMolang(seg, lifetimeSec) {
    if (!MolangCtor) return undefined;
    try {
      const m = new MolangCtor();
      if (typeof m.setFloat === "function") {
        setWhiteColor(m);
        m.setFloat("variable.half_len", Math.max(0.25, seg.length / 2));
        m.setFloat("variable.half_thick", VERTICAL_HALF_THICKNESS);
        m.setFloat("variable.lifetime", lifetimeSec);
      }
      return m;
    } catch {
      return undefined;
    }
  }

  /**
   * Obtém (ou constrói e armazena em cache) o `MolangVariableMap` de um segmento.
   * Como geometria e cor são constantes por entrada, reutilizamos o mesmo mapa entre
   * ciclos de `tick()` e só reconstruímos se `lifetimeSec` mudar.
   * @param {{ molangCache: Map<number, { line?: any, flat?: any, vertical?: any }>, molangLifetime: number }} entry
   * @param {number} segIndex
   * @param {any} seg
   * @param {"line"|"flat"|"vertical"} variant
   * @param {number} lifetimeSec
   */
  function getCachedSegmentMolang(entry, segIndex, seg, variant, lifetimeSec) {
    if (!MolangCtor) return undefined;
    if (entry.molangLifetime !== lifetimeSec) {
      entry.molangCache.clear();
      entry.molangLifetime = lifetimeSec;
    }
    let slot = entry.molangCache.get(segIndex);
    if (!slot) {
      slot = {};
      entry.molangCache.set(segIndex, slot);
    }
    if (variant in slot) return slot[variant];

    const built =
      variant === "vertical"
        ? buildVerticalMolang(seg, lifetimeSec)
        : variant === "flat"
          ? buildFlatMolang(seg, lifetimeSec)
          : buildLineMolang(seg, lifetimeSec);
    slot[variant] = built;
    return built;
  }

  function stopIntervalIfIdle() {
    if (sessions.size > 0 || visibleAreas.size > 0) return;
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
    if ((sessions.size === 0 && visibleAreas.size === 0) || !system || typeof system.runInterval !== "function") {
      return;
    }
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

  function isChunkLoadedSafe(dimension, checkLoc) {
    if (typeof dimension.isChunkLoaded !== "function") return true;
    try {
      return Boolean(dimension.isChunkLoaded(checkLoc));
    } catch {
      return false;
    }
  }

  /**
   * Emite uma partícula na dimensão (visível a todos os jogadores) com fallback seguro.
   * - Erros espaciais transitórios (chunk não carregado / fora do mundo) apenas ignoram
   *   esta emissão sem acionar fallback nem marcar as linhas como quebradas.
   * - Outros erros disparam fallback colorido (branco) para esta partícula e só marcam
   *   `primaryParticleBroken = true` após `MAX_CONSECUTIVE_PRIMARY_FAILURES` falhas seguidas.
   */
  function emitOneParticle(dimension, fallbackPlayer, particleId, loc, molang) {
    const usePrimary = !primaryParticleBroken;
    const effectiveId = usePrimary ? particleId : FALLBACK_PARTICLE_ID;
    const fallbackMolang = buildFallbackMolang();
    const effectiveMolang = usePrimary ? molang : fallbackMolang;

    const recordPrimaryFailure = (context, err) => {
      consecutivePrimaryFailures++;
      if (consecutivePrimaryFailures >= MAX_CONSECUTIVE_PRIMARY_FAILURES && !primaryParticleBroken) {
        primaryParticleBroken = true;
        logger?.warn?.("visual/demarcation", context, {
          particleId,
          consecutiveFailures: consecutivePrimaryFailures,
          error: String(err?.message ?? err),
        });
      }
    };

    // Emite na dimensão primeiro para que as linhas brancas sejam visíveis a TODOS os jogadores!
    if (typeof dimension.spawnParticle === "function") {
      try {
        if (effectiveMolang !== undefined) {
          dimension.spawnParticle(effectiveId, loc, effectiveMolang);
        } else {
          dimension.spawnParticle(effectiveId, loc);
        }
        if (usePrimary) consecutivePrimaryFailures = 0;
        return true;
      } catch (err) {
        // Chunk não carregado ou fora dos limites: apenas pula, sem degradar para fallback.
        if (isTransientLocationError(err)) {
          return false;
        }
        if (usePrimary) {
          recordPrimaryFailure(
            "Primary line particle failed repeatedly; switching to fallback",
            err
          );
          try {
            if (fallbackMolang !== undefined) {
              dimension.spawnParticle(FALLBACK_PARTICLE_ID, loc, fallbackMolang);
            } else {
              dimension.spawnParticle(FALLBACK_PARTICLE_ID, loc);
            }
            return true;
          } catch {
            // Tenta caminho alternativo via player abaixo.
          }
        }
      }
    }

    if (fallbackPlayer && typeof fallbackPlayer.spawnParticle === "function") {
      try {
        if (usePrimary && molang !== undefined) {
          fallbackPlayer.spawnParticle(particleId, loc, molang);
          consecutivePrimaryFailures = 0;
        } else if (fallbackMolang !== undefined) {
          fallbackPlayer.spawnParticle(FALLBACK_PARTICLE_ID, loc, fallbackMolang);
        } else {
          fallbackPlayer.spawnParticle(FALLBACK_PARTICLE_ID, loc);
        }
        return true;
      } catch (err) {
        if (isTransientLocationError(err)) {
          return false;
        }
        if (usePrimary) {
          recordPrimaryFailure(
            "Player fallback line particle failed repeatedly; switching to fallback",
            err
          );
          try {
            if (fallbackMolang !== undefined) {
              fallbackPlayer.spawnParticle(FALLBACK_PARTICLE_ID, loc, fallbackMolang);
            } else {
              fallbackPlayer.spawnParticle(FALLBACK_PARTICLE_ID, loc);
            }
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

  function renderWireframe(entry, dimension, dimensionId, lifetimeSec, maxParticles, fallbackPlayer = null) {
    const segments = entry?.segments;
    if (!dimension || !Array.isArray(segments) || segments.length === 0 || maxParticles <= 0) return 0;
    let spawned = 0;

    for (let i = 0; i < segments.length && spawned < maxParticles; i++) {
      const seg = segments[i];
      const clampedY = clampY(dimension, dimensionId, seg.y);
      const loc = { x: seg.x, y: clampedY, z: seg.z };
      const checkLoc = { x: seg.checkX, y: clampedY, z: seg.checkZ };

      if (!isChunkLoadedSafe(dimension, checkLoc)) continue;

      if (seg.kind === "pillar") {
        const molang = getCachedSegmentMolang(entry, i, seg, "vertical", lifetimeSec);
        if (emitOneParticle(dimension, fallbackPlayer, LINE_VERTICAL_PARTICLE_ID, loc, molang)) {
          spawned++;
        }
        continue;
      }

      // Borda horizontal: fita vertical (visão lateral) + fita plana XZ (visão superior/inferior)
      const lineMolang = getCachedSegmentMolang(entry, i, seg, "line", lifetimeSec);
      if (emitOneParticle(dimension, fallbackPlayer, LINE_PARTICLE_ID, loc, lineMolang)) {
        spawned++;
      }

      if (spawned < maxParticles && !primaryParticleBroken) {
        const flatMolang = getCachedSegmentMolang(entry, i, seg, "flat", lifetimeSec);
        if (emitOneParticle(dimension, fallbackPlayer, LINE_FLAT_PARTICLE_ID, loc, flatMolang)) {
          spawned++;
        }
      }
    }

    return spawned;
  }

  /**
   * Agrupa posições dos jogadores online por dimensão uma única vez por ciclo de `tick()`.
   * Retorna `null` se `world.getAllPlayers` não existir ou não houver jogadores online
   * (nesse caso o culling por distância não é aplicado, preservando compatibilidade em testes).
   * @returns {Map<string, Array<{ x: number, z: number }>> | null}
   */
  function collectPlayerPositionsByDimension() {
    if (!world || typeof world.getAllPlayers !== "function") return null;
    try {
      const players = world.getAllPlayers();
      if (!Array.isArray(players) || players.length === 0) return null;
      const byDim = new Map();
      for (const p of players) {
        if (!isPlayerValid(p)) continue;
        const dimId = p.dimension?.id ?? "minecraft:overworld";
        const loc = p.location;
        if (!loc || typeof loc.x !== "number" || typeof loc.z !== "number") continue;
        let list = byDim.get(dimId);
        if (!list) {
          list = [];
          byDim.set(dimId, list);
        }
        list.push({ x: loc.x, z: loc.z });
      }
      return byDim.size > 0 ? byDim : null;
    } catch {
      return null;
    }
  }

  /**
   * Verifica se há algum jogador na mesma dimensão a até `AREA_CULL_DISTANCE` blocos da área.
   */
  function isAreaNearAnyPlayer(entry, playersByDim) {
    if (!playersByDim) return true;
    const positions = playersByDim.get(entry.dimensionId);
    if (!positions || positions.length === 0) return false;
    for (let i = 0; i < positions.length; i++) {
      const pos = positions[i];
      if (horizontalDistanceToBounds(pos.x, pos.z, entry.bounds) <= AREA_CULL_DISTANCE) {
        return true;
      }
    }
    return false;
  }

  function computeYWindow(dim, dimensionId, rawY) {
    const yBase = clampY(dim, dimensionId, rawY);
    const yTop = clampY(dim, dimensionId, yBase + DEFAULT_WIREFRAME_HEIGHT);
    const safeTop = yTop > yBase + 0.5 ? yTop : clampY(dim, dimensionId, yBase - DEFAULT_WIREFRAME_HEIGHT);
    return {
      yBase: Math.min(yBase, safeTop),
      yTop: Math.max(yBase, safeTop),
    };
  }

  function renderSession(playerId, entry, nowTick, policy, budget = policy.maxParticlesPerRefresh) {
    const player = resolvePlayer(playerId);
    if (!player) {
      cleanupSession(playerId, entry.kind, "player_left");
      return 0;
    }

    const dim = getDimension(entry.session.dimensionId);
    if (!dim) return 0;

    const lifetimeSec = Math.max(0.55, (policy.particleIntervalTicks / 20) * 1.45);
    const effectiveMax = Math.min(policy.maxParticlesPerRefresh, budget);
    const spawned = renderWireframe(
      entry,
      dim,
      entry.session.dimensionId,
      lifetimeSec,
      effectiveMax,
      player
    );

    // Non-conflicting ActionBar preview status (never touches setTitle!)
    if (entry.kind === "preview" && player.onScreenDisplay?.setActionBar) {
      try {
        const remSec = Math.max(0, Math.ceil((entry.expiresAtTick - nowTick) / 20));
        const chunks = entry.session.bounds?.chunkCount ?? 0;
        const msg =
          policy.defaultLanguage === "en_US"
            ? `§f[Atlas Preview] §b${chunks} ch §8| §e${remSec}s §8| §7Use Atlas to adjust/confirm`
            : `§f[Prévia Atlas] §b${chunks} ch §8| §e${remSec}s §8| §7Use o Atlas p/ ajustar/confirmar`;
        player.onScreenDisplay.setActionBar(msg);
      } catch {
        // Ignore HUD errors
      }
    }

    return spawned;
  }

  function renderVisibleArea(entry, policy, budget = policy.maxParticlesPerRefresh) {
    const dim = getDimension(entry.dimensionId);
    if (!dim) return 0;
    const lifetimeSec = Math.max(0.55, (policy.particleIntervalTicks / 20) * 1.45);
    const effectiveMax = Math.min(policy.maxParticlesPerRefresh, budget);
    return renderWireframe(
      entry,
      dim,
      entry.dimensionId,
      lifetimeSec,
      effectiveMax,
      null
    );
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
   * Start or replace a pre-confirmation white overlay wireframe preview (visible to all players).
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
    const rawY =
      typeof draft.y === "number" && Number.isFinite(draft.y)
        ? draft.y
        : typeof player.location?.y === "number"
          ? Math.floor(player.location.y)
          : 64;
    const { yBase, yTop } = computeYWindow(dim, dimensionId, rawY);
    const segments = generateWireframeSegments(draft.bounds, yBase, yTop, {
      maxSegmentLength: 64,
      maxSegments: Math.max(12, Math.floor(policy.maxParticlesPerRefresh / 2)),
    });
    const expiresAtTick = nowTick + ttl;

    const session = {
      playerId,
      dimensionId,
      shape: draft.shape ?? "rect",
      bounds: draft.bounds,
      y: yBase,
      yTop,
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
      segments,
      hasOverlap: Boolean(draft.hasOverlap),
      molangCache: new Map(),
      molangLifetime: 0,
    });
    stateStore?.setPreview?.(playerId, session);
    stateStore?.clearHighlight?.(playerId);

    // Emit immediate first frame so everyone sees the white lines right away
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
   * Temporarily highlight an existing active area's white overlay wireframe (visible to all players).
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
    const rawY = typeof player.location?.y === "number" ? Math.floor(player.location.y) : 64;
    const { yBase, yTop } = computeYWindow(dim, dimensionId, rawY);
    const ttl =
      typeof durationTicks === "number" && Number.isFinite(durationTicks) && durationTicks > 0
        ? Math.min(1200, Math.floor(durationTicks))
        : DEFAULT_HIGHLIGHT_TICKS;
    const segments = generateWireframeSegments(area.bounds, yBase, yTop, {
      maxSegmentLength: 64,
      maxSegments: Math.max(12, Math.floor(policy.maxParticlesPerRefresh / 2)),
    });
    const expiresAtTick = nowTick + ttl;

    const session = {
      playerId,
      areaId: area.id,
      dimensionId,
      bounds: area.bounds,
      y: yBase,
      yTop,
      startedAtTick: nowTick,
      expiresAtTick,
    };

    const prev = sessions.get(playerId);
    if (prev && prev.kind === "preview") {
      stateStore?.clearPreview?.(playerId);
    }

    playerRefs.set(playerId, player);
    sessions.set(playerId, {
      kind: "highlight",
      session,
      expiresAtTick,
      segments,
      hasOverlap: false,
      molangCache: new Map(),
      molangLifetime: 0,
    });
    stateStore?.setHighlight?.(playerId, session);

    const spawned = renderSession(playerId, sessions.get(playerId), nowTick, policy);
    totalParticlesSpawned += spawned;
    lastRefreshTick = nowTick;

    ensureInterval();
  }

  /**
   * Stop an active temporary highlight for a player.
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
   * Persistently enable or disable white overlay wireframe lines for a specific area (all players).
   * @param {object} area
   * @param {boolean} visible
   * @param {{ y?: number }} [options]
   * @returns {boolean} True if area lines are now enabled.
   */
  function setAreaVisible(area, visible, options = {}) {
    if (!area || typeof area.id !== "string" || !area.bounds) return false;
    if (!visible) {
      visibleAreas.delete(area.id);
      stopIntervalIfIdle();
      return false;
    }

    const policy = getPolicy();
    const dimensionId = area.dimensionId ?? "minecraft:overworld";
    const dim = getDimension(dimensionId);
    const rawY =
      typeof options.y === "number" && Number.isFinite(options.y)
        ? Math.floor(options.y)
        : 64;
    const { yBase, yTop } = computeYWindow(dim, dimensionId, rawY);
    const segments = generateWireframeSegments(area.bounds, yBase, yTop, {
      maxSegmentLength: 64,
      maxSegments: Math.max(12, Math.floor(policy.maxParticlesPerRefresh / 2)),
    });

    const entry = {
      areaId: area.id,
      dimensionId,
      bounds: area.bounds,
      yBase,
      yTop,
      segments,
      molangCache: new Map(),
      molangLifetime: 0,
    };
    visibleAreas.set(area.id, entry);

    const spawned = renderVisibleArea(entry, policy);
    totalParticlesSpawned += spawned;
    lastRefreshTick = resolveCurrentTick(system, localTickFallback);
    ensureInterval();
    return true;
  }

  /**
   * Toggle white overlay wireframe lines for a specific area (all players).
   * @param {object} area
   * @param {{ y?: number }} [options]
   * @returns {boolean} New visibility state.
   */
  function toggleAreaVisible(area, options = {}) {
    if (!area || typeof area.id !== "string") return false;
    return setAreaVisible(area, !visibleAreas.has(area.id), options);
  }

  /**
   * Enable or disable white overlay lines across all provided areas at once.
   * @param {boolean} visible
   * @param {ReadonlyArray<object>} [areas]
   * @param {{ y?: number }} [options]
   * @returns {number} Resulting count of visible areas.
   */
  function setAllAreasVisible(visible, areas = [], options = {}) {
    if (!visible) {
      visibleAreas.clear();
      stopIntervalIfIdle();
      return 0;
    }
    const list = Array.isArray(areas) ? areas : [];
    for (const area of list) {
      setAreaVisible(area, true, options);
    }
    return visibleAreas.size;
  }

  function isAreaVisible(areaId) {
    return typeof areaId === "string" && visibleAreas.has(areaId);
  }

  function getVisibleAreaCount() {
    return visibleAreas.size;
  }

  function getVisibleAreaIds() {
    return [...visibleAreas.keys()];
  }

  /**
   * Atualiza sessões ativas de demarcação e áreas visíveis, expirando prévias vencidas.
   * Aplica orçamento global (`GLOBAL_PARTICLE_BUDGET`), rotação round-robin entre áreas
   * visíveis e culling horizontal por distância (`AREA_CULL_DISTANCE`).
   * Zero trabalho executado quando `sessions` e `visibleAreas` estão vazios.
   */
  function tick() {
    if (sessions.size === 0 && visibleAreas.size === 0) {
      stopIntervalIfIdle();
      return { refreshed: 0, expired: 0, particlesSpawned: 0 };
    }
    localTickFallback += Math.max(1, intervalPeriod || MIN_REFRESH_TICKS);
    const nowTick = resolveCurrentTick(system, localTickFallback);
    const policy = getPolicy();

    let refreshed = 0;
    let expired = 0;
    let particlesSpawned = 0;
    let remainingBudget = GLOBAL_PARTICLE_BUDGET;

    for (const [playerId, entry] of [...sessions.entries()]) {
      if (nowTick >= entry.expiresAtTick) {
        cleanupSession(playerId, entry.kind, "expired");
        expired++;
        continue;
      }
      if (remainingBudget <= 0) break;
      const spawned = renderSession(playerId, entry, nowTick, policy, remainingBudget);
      particlesSpawned += spawned;
      remainingBudget -= spawned;
      refreshed++;
    }

    if (visibleAreas.size > 0 && remainingBudget > 0) {
      const playersByDim = collectPlayerPositionsByDimension();
      const entries = [...visibleAreas.entries()];
      const count = entries.length;
      const startIdx = count > 0 ? areaRotationOffset % count : 0;

      // Rotaciona o ponto inicial a cada refresh para não favorecer sempre a primeira área.
      for (let step = 0; step < count && remainingBudget > 0; step++) {
        const [areaId, entry] = entries[(startIdx + step) % count];
        if (stateStore?.getArea && !stateStore.getArea(areaId)) {
          visibleAreas.delete(areaId);
          continue;
        }
        if (!isAreaNearAnyPlayer(entry, playersByDim)) {
          continue;
        }
        const spawned = renderVisibleArea(entry, policy, remainingBudget);
        particlesSpawned += spawned;
        remainingBudget -= spawned;
        refreshed++;
      }

      if (count > 0) {
        areaRotationOffset = (startIdx + 1) % count;
      }
    }

    totalParticlesSpawned += particlesSpawned;
    lastRefreshTick = nowTick;
    stopIntervalIfIdle();
    return { refreshed, expired, particlesSpawned };
  }

  function getActiveSessionCount() {
    return sessions.size + visibleAreas.size;
  }

  function getMetrics() {
    return Object.freeze({
      activeSessions: sessions.size + visibleAreas.size,
      previewSessions: sessions.size,
      visibleAreas: visibleAreas.size,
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
    visibleAreas.clear();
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
          if (p.areaId && visibleAreas.has(p.areaId)) {
            visibleAreas.delete(p.areaId);
            stopIntervalIfIdle();
          }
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
          visibleAreas.clear();
          for (const [pid, entry] of [...sessions.entries()]) {
            if (entry.kind === "highlight") {
              cleanupSession(pid, "highlight", "purge_all");
            }
          }
          stopIntervalIfIdle();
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
    setAreaVisible,
    toggleAreaVisible,
    setAllAreasVisible,
    isAreaVisible,
    getVisibleAreaCount,
    getVisibleAreaIds,
    tick,
    getActiveSessionCount,
    getMetrics,
    dispose,
  });
}
