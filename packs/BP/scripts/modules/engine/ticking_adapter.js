/**
 * @module engine/ticking_adapter
 * Exclusive /tickingarea command executor, drift reconciler, and Pub/Sub
 * orchestrator for Minecraft: Bedrock Edition 26.70.
 * Executes exclusively synchronous Dimension.runCommand("tickingarea ...") with
 * zero leading slashes, zero entities, and zero transient ticking managers.
 */

import { CMD_NAME_REGEX, VALID_DIMENSIONS, BEDROCK_HARD_CAPS } from "./quota_guard.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";

/**
 * Normalize -0 to 0.
 * @param {number} n
 * @returns {number}
 */
function normalizeZero(n) {
  return n === 0 ? 0 : n;
}

/**
 * Check whether a value is a finite integer within Bedrock +/-30,000,000 bounds.
 * @param {unknown} v
 * @returns {boolean}
 */
function isValidBlockInt(v) {
  return (
    typeof v === "number" &&
    Number.isInteger(v) &&
    Math.abs(v) <= BEDROCK_HARD_CAPS.MAX_ABS_COORD
  );
}

/**
 * Ensure a topic is registered on a Pub/Sub bus without overwriting existing configs.
 * @param {object} pubsub
 * @param {string} topic
 */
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

/**
 * Safely extract player.id if player is a valid object.
 * @param {unknown} player
 * @returns {string | null}
 */
function safePlayerId(player) {
  if (!player || typeof player !== "object") return null;
  try {
    return typeof player.id === "string" && player.id.length > 0 ? player.id : null;
  } catch {
    return null;
  }
}

/**
 * Safely extract player.name if player is a valid object.
 * @param {unknown} player
 * @returns {string}
 */
function safePlayerName(player) {
  if (!player || typeof player !== "object") return "";
  try {
    return typeof player.name === "string" ? player.name : "";
  } catch {
    return "";
  }
}

/**
 * Create the exclusive /tickingarea adapter and reconciler.
 * @param {{
 *   world: { getDimension: (dimensionId: string) => { runCommand: (cmd: string) => { successCount: number } } },
 *   stateStore: {
 *     getArea: (id: string) => Record<string, unknown> | undefined,
 *     getAreaByCmdName: (cmdName: string) => Record<string, unknown> | undefined,
 *     listAreas: (filter?: object) => ReadonlyArray<Record<string, unknown>>,
 *     upsertArea: (record: object) => Readonly<object>,
 *     deleteArea: (id: string) => boolean,
 *     clearAllAreas: () => number
 *   },
 *   quotaGuard?: {
 *     validateCreateRequest: (player: unknown, draft: unknown) => object,
 *     validateRemoveRequest: (player: unknown, areaId: string) => object,
 *     validateAdminAction: (player: unknown, action: string) => object,
 *     generateCmdName: (areaId: string) => string,
 *     sanitizeDisplayName: (raw: unknown) => string
 *   },
 *   pubsub?: {
 *     hasTopic?: (topic: string) => boolean,
 *     registerTopic: (topic: string, opts?: object) => void,
 *     subscribe: (topic: string, handler: Function, opts?: object) => Function,
 *     publish: (topic: string, payload: object, meta?: object) => object
 *   },
 *   logger?: { debug?: Function, info?: Function, warn?: Function, error?: Function }
 * }} deps
 */
export function createTickingAdapter(deps = {}) {
  const world = deps.world;
  const stateStore = deps.stateStore;
  const quotaGuard = deps.quotaGuard ?? null;
  const pubsub = deps.pubsub ?? null;
  const logger = deps.logger ?? null;

  let areaIdSeq = 0;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  /**
   * Execute a single synchronous tickingarea command with defense-in-depth guards.
   * @param {string} dimensionId
   * @param {string} command
   * @returns {{ ok: boolean, command: string, successCount?: number, error?: string }}
   */
  function execCommand(dimensionId, command) {
    if (typeof dimensionId !== "string" || !VALID_DIMENSIONS.includes(dimensionId)) {
      return { ok: false, command: String(command ?? ""), error: "INVALID_DIMENSION" };
    }
    if (
      typeof command !== "string" ||
      command.length === 0 ||
      command.trimStart().startsWith("/") ||
      /[\x00-\x1f\x7f]/.test(command) ||
      !command.startsWith("tickingarea ")
    ) {
      return { ok: false, command: String(command ?? ""), error: "UNSAFE_COMMAND" };
    }

    try {
      const dim = world?.getDimension?.(dimensionId);
      if (!dim || typeof dim.runCommand !== "function") {
        return { ok: false, command, error: "DIMENSION_UNAVAILABLE" };
      }
      const res = dim.runCommand(command);
      const successCount = typeof res?.successCount === "number" ? res.successCount : 0;
      if (successCount > 0) {
        return { ok: true, command, successCount };
      }
      return { ok: false, command, successCount, error: "COMMAND_ZERO_SUCCESS" };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger?.error?.("engine/ticking_adapter", "Command execution failed", {
        dimensionId,
        command,
        error: message,
      });
      return { ok: false, command, error: message };
    }
  }

  /**
   * Add a persistent rectangular or circular ticking area via synchronous /tickingarea.
   * @param {Record<string, unknown>} record
   * @returns {{ ok: boolean, command: string, successCount?: number, error?: string }}
   */
  function addTickingArea(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return { ok: false, command: "", error: "INVALID_RECORD" };
    }
    if (typeof record.dimensionId !== "string" || !VALID_DIMENSIONS.includes(record.dimensionId)) {
      return { ok: false, command: "", error: "INVALID_DIMENSION" };
    }
    if (typeof record.cmdName !== "string" || !CMD_NAME_REGEX.test(record.cmdName)) {
      return { ok: false, command: "", error: "INVALID_CMD_NAME" };
    }

    const preloadSuffix = record.preload === true ? " true" : "";

    if (record.shape === "rect") {
      const b = record.bounds;
      if (!b || typeof b !== "object") {
        return { ok: false, command: "", error: "INVALID_BOUNDS" };
      }
      if (
        !isValidBlockInt(b.minBlockX) ||
        !isValidBlockInt(b.minBlockZ) ||
        !isValidBlockInt(b.maxBlockX) ||
        !isValidBlockInt(b.maxBlockZ)
      ) {
        return { ok: false, command: "", error: "INVALID_COORDINATES" };
      }
      const minX = normalizeZero(b.minBlockX);
      const minZ = normalizeZero(b.minBlockZ);
      const maxX = normalizeZero(b.maxBlockX);
      const maxZ = normalizeZero(b.maxBlockZ);
      const command = `tickingarea add ${minX} 0 ${minZ} ${maxX} 0 ${maxZ} ${record.cmdName}${preloadSuffix}`;
      return execCommand(record.dimensionId, command);
    }

    if (record.shape === "circle") {
      let cx;
      let cz;
      if (record.center !== undefined) {
        if (
          !record.center ||
          typeof record.center !== "object" ||
          typeof record.center.x !== "number" ||
          !Number.isFinite(record.center.x) ||
          typeof record.center.z !== "number" ||
          !Number.isFinite(record.center.z)
        ) {
          return { ok: false, command: "", error: "INVALID_COORDINATES" };
        }
        cx = Math.floor(record.center.x);
        cz = Math.floor(record.center.z);
      } else if (record.centerBlockX !== undefined || record.centerBlockZ !== undefined) {
        if (
          typeof record.centerBlockX !== "number" ||
          !Number.isFinite(record.centerBlockX) ||
          typeof record.centerBlockZ !== "number" ||
          !Number.isFinite(record.centerBlockZ)
        ) {
          return { ok: false, command: "", error: "INVALID_COORDINATES" };
        }
        cx = Math.floor(record.centerBlockX);
        cz = Math.floor(record.centerBlockZ);
      } else if (
        record.bounds &&
        typeof record.bounds === "object" &&
        typeof record.bounds.minCx === "number" &&
        Number.isInteger(record.bounds.minCx) &&
        typeof record.bounds.maxCx === "number" &&
        Number.isInteger(record.bounds.maxCx) &&
        typeof record.bounds.minCz === "number" &&
        Number.isInteger(record.bounds.minCz) &&
        typeof record.bounds.maxCz === "number" &&
        Number.isInteger(record.bounds.maxCz)
      ) {
        cx = Math.floor((record.bounds.minCx + record.bounds.maxCx) / 2) * 16 + 8;
        cz = Math.floor((record.bounds.minCz + record.bounds.maxCz) / 2) * 16 + 8;
      } else {
        return { ok: false, command: "", error: "INVALID_COORDINATES" };
      }

      if (!isValidBlockInt(cx) || !isValidBlockInt(cz)) {
        return { ok: false, command: "", error: "INVALID_COORDINATES" };
      }

      const radius = record.radius;
      if (
        typeof radius !== "number" ||
        !Number.isInteger(radius) ||
        radius < BEDROCK_HARD_CAPS.MIN_CIRCLE_RADIUS ||
        radius > BEDROCK_HARD_CAPS.MAX_CIRCLE_RADIUS
      ) {
        return { ok: false, command: "", error: "INVALID_CIRCLE_RADIUS" };
      }

      const ncx = normalizeZero(cx);
      const ncz = normalizeZero(cz);
      const nradius = normalizeZero(radius);
      const command = `tickingarea add circle ${ncx} 0 ${ncz} ${nradius} ${record.cmdName}${preloadSuffix}`;
      return execCommand(record.dimensionId, command);
    }

    return { ok: false, command: "", error: "INVALID_SHAPE" };
  }

  /**
   * Remove a single ticking area by validated command name in a specific dimension.
   * @param {string} dimensionId
   * @param {string} cmdName
   * @returns {{ ok: boolean, command: string, successCount?: number, error?: string }}
   */
  function removeTickingArea(dimensionId, cmdName) {
    if (typeof dimensionId !== "string" || !VALID_DIMENSIONS.includes(dimensionId)) {
      return { ok: false, command: "", error: "INVALID_DIMENSION" };
    }
    if (typeof cmdName !== "string" || !CMD_NAME_REGEX.test(cmdName)) {
      return { ok: false, command: "", error: "INVALID_CMD_NAME" };
    }
    const command = `tickingarea remove ${cmdName}`;
    return execCommand(dimensionId, command);
  }

  /**
   * Remove all ticking areas in a single dimension via tickingarea remove_all.
   * @param {string} dimensionId
   * @returns {{ ok: boolean, command: string, successCount?: number, error?: string }}
   */
  function removeAllInDimension(dimensionId) {
    if (typeof dimensionId !== "string" || !VALID_DIMENSIONS.includes(dimensionId)) {
      return { ok: false, command: "", error: "INVALID_DIMENSION" };
    }
    return execCommand(dimensionId, "tickingarea remove_all");
  }

  /**
   * Non-mutating existence probe using "tickingarea preload <cmdName>" (strictly no boolean arg).
   * Returns true if the area exists in the target dimension, false otherwise.
   * @param {string} dimensionId
   * @param {string} cmdName
   * @returns {boolean}
   */
  function probeAreaExists(dimensionId, cmdName) {
    if (typeof dimensionId !== "string" || !VALID_DIMENSIONS.includes(dimensionId)) {
      return false;
    }
    if (typeof cmdName !== "string" || !CMD_NAME_REGEX.test(cmdName)) {
      return false;
    }
    try {
      const dim = world?.getDimension?.(dimensionId);
      if (!dim || typeof dim.runCommand !== "function") return false;
      const res = dim.runCommand(`tickingarea preload ${cmdName}`);
      return typeof res?.successCount === "number" && res.successCount > 0;
    } catch {
      return false;
    }
  }

  /**
   * Query total active ticking areas across all dimensions using "tickingarea list all-dimensions".
   * Returns 0 cleanly when no ticking areas exist or BDS throws on an empty list.
   * @returns {number}
   */
  function queryGlobalEngineCount() {
    for (let i = 0; i < VALID_DIMENSIONS.length; i++) {
      let dim = null;
      try {
        dim = world?.getDimension?.(VALID_DIMENSIONS[i]);
      } catch {
        dim = null;
      }
      if (!dim || typeof dim.runCommand !== "function") continue;

      try {
        const res = dim.runCommand("tickingarea list all-dimensions");
        if (typeof res?.successCount === "number" && Number.isFinite(res.successCount)) {
          return Math.max(0, Math.trunc(res.successCount));
        }
        return 0;
      } catch {
        return 0;
      }
    }
    return 0;
  }

  /**
   * Reconcile persisted stateStore records against the live BDS tickingarea engine.
   * Prunes orphaned records missing from the engine and reports unmanaged external areas.
   * @returns {{ verified: number, prunedOrphans: string[], unmanagedEngineAreas: number, engineTotalCount: number }}
   */
  function reconcile(opts = {}) {
    const storedAreas = stateStore.listAreas();
    let verified = 0;
    const prunedOrphans = [];

    for (let i = 0; i < storedAreas.length; i++) {
      const area = storedAreas[i];
      if (probeAreaExists(area.dimensionId, area.cmdName)) {
        verified++;
      } else {
        stateStore.deleteArea(area.id);
        prunedOrphans.push(area.id);
        logger?.warn?.("engine/ticking_adapter", "Pruned orphan ticking area record", {
          id: area.id,
          cmdName: area.cmdName,
          dimensionId: area.dimensionId,
        });
      }
    }

    const engineTotalCount =
      opts.skipEngineListWhenEmpty && storedAreas.length === 0 ? 0 : queryGlobalEngineCount();
    const unmanagedEngineAreas = Math.max(0, engineTotalCount - verified);

    return {
      verified,
      prunedOrphans,
      unmanagedEngineAreas,
      engineTotalCount,
    };
  }

  /**
   * Generate a unique area ID that does not collide with existing stateStore records.
   * @param {unknown} requestedId
   * @returns {string}
   */
  function allocateAreaId(requestedId) {
    if (
      typeof requestedId === "string" &&
      requestedId.trim().length > 0 &&
      !stateStore.getArea(requestedId.trim())
    ) {
      return requestedId.trim();
    }
    let candidate;
    do {
      areaIdSeq++;
      const tsPart = (Date.now() & 0xffff).toString(16).padStart(4, "0");
      candidate = `a${tsPart}_${areaIdSeq.toString(36)}`;
    } while (stateStore.getArea(candidate));
    return candidate;
  }

  /**
   * Allocate a collision-safe cmdName strictly matching CMD_NAME_REGEX.
   * @param {string} areaId
   * @param {unknown} explicitCmdName
   * @returns {string}
   */
  function allocateCmdName(areaId, explicitCmdName) {
    if (typeof explicitCmdName === "string" && CMD_NAME_REGEX.test(explicitCmdName)) {
      return explicitCmdName;
    }
    const base = quotaGuard?.generateCmdName
      ? quotaGuard.generateCmdName(areaId)
      : `ta_${String(areaId).toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 21) || "00000000"}`;

    if (!stateStore.getAreaByCmdName(base)) {
      return base;
    }
    for (let suffix = 2; suffix <= 99; suffix++) {
      const tag = `_${suffix}`;
      const maxBaseLen = BEDROCK_HARD_CAPS.CMD_NAME_MAX_LENGTH - tag.length;
      const candidate = base.slice(0, maxBaseLen) + tag;
      if (!stateStore.getAreaByCmdName(candidate)) {
        return candidate;
      }
    }
    return base;
  }

  // Wire Pub/Sub orchestrators when pubsub is provided
  if (pubsub && typeof pubsub.subscribe === "function") {
    const adapterTopics = [
      TOPICS.AREA_CREATE_REQUESTED,
      TOPICS.AREA_CREATED,
      TOPICS.AREA_CREATE_REJECTED,
      TOPICS.AREA_REMOVE_REQUESTED,
      TOPICS.AREA_REMOVED,
      TOPICS.AREA_REMOVE_REJECTED,
      TOPICS.ADMIN_PURGE_ALL_REQUESTED,
      TOPICS.ADMIN_PURGE_ALL_COMPLETED,
      TOPICS.ADMIN_RECONCILE_REQUESTED,
      TOPICS.ADMIN_RECONCILE_COMPLETED,
    ];
    for (let i = 0; i < adapterTopics.length; i++) {
      ensureTopic(pubsub, adapterTopics[i]);
    }

    // 1. area.create.requested
    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.AREA_CREATE_REQUESTED,
        (envelope) => {
          const payload = envelope?.payload ?? {};
          const correlationId = envelope?.meta?.correlationId ?? "";
          const requestId = correlationId || null;
          const player = payload.player;
          const draft = payload.draft;
          const playerId = safePlayerId(player);

          if (!quotaGuard || typeof quotaGuard.validateCreateRequest !== "function") {
            pubsub.publish(
              TOPICS.AREA_CREATE_REJECTED,
              { playerId, code: "QUOTA_GUARD_UNAVAILABLE", details: null, requestId },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          const validation = quotaGuard.validateCreateRequest(player, draft);
          if (!validation.ok) {
            logger?.info?.("engine/ticking_adapter", "Area create request rejected by quota guard", {
              playerId,
              code: validation.code,
            });
            pubsub.publish(
              TOPICS.AREA_CREATE_REJECTED,
              {
                playerId,
                code: validation.code,
                details: validation.details ?? null,
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          const id = allocateAreaId(draft.id);
          const cmdName = allocateCmdName(id, draft.cmdName);
          const sanitizedDisplay =
            validation.details?.sanitizedDisplayName ||
            quotaGuard.sanitizeDisplayName(draft.displayName ?? "") ||
            cmdName;
          const sanitizedOwnerName =
            quotaGuard.sanitizeDisplayName(safePlayerName(player)) || playerId;

          const record = {
            id,
            cmdName,
            displayName: sanitizedDisplay,
            ownerId: playerId,
            ownerName: sanitizedOwnerName,
            dimensionId: draft.dimensionId,
            shape: draft.shape,
            bounds: validation.computedBounds,
            preset: typeof draft.preset === "string" ? draft.preset : "custom",
            preload: draft.preload === true,
            createdAt: Date.now(),
          };
          if (draft.shape === "circle") {
            record.center = {
              x: normalizeZero(Math.floor(draft.center.x)),
              z: normalizeZero(Math.floor(draft.center.z)),
            };
            record.radius = normalizeZero(draft.radius);
          }

          const cmdRes = addTickingArea(record);
          if (!cmdRes.ok) {
            pubsub.publish(
              TOPICS.AREA_CREATE_REJECTED,
              {
                playerId,
                code: "ENGINE_COMMAND_FAILED",
                details: { error: cmdRes.error ?? "Command failed", command: cmdRes.command },
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          let saved;
          try {
            saved = stateStore.upsertArea(record);
          } catch (persistErr) {
            // Rollback engine ticking area immediately to prevent orphan RAM leaks
            removeTickingArea(record.dimensionId, record.cmdName);
            const message = persistErr instanceof Error ? persistErr.message : String(persistErr);
            logger?.error?.(
              "engine/ticking_adapter",
              "State persistence failed after tickingarea add; rolled back engine area",
              { id, cmdName, dimensionId: record.dimensionId, error: message }
            );
            pubsub.publish(
              TOPICS.AREA_CREATE_REJECTED,
              {
                playerId,
                code: "STATE_PERSISTENCE_FAILED",
                details: { error: message },
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          logger?.info?.("engine/ticking_adapter", "Ticking area created", {
            id: saved.id,
            cmdName: saved.cmdName,
            dimensionId: saved.dimensionId,
            chunks: saved.bounds.chunkCount,
            ownerId: saved.ownerId,
          });
          pubsub.publish(
            TOPICS.AREA_CREATED,
            {
              area: saved,
              playerId,
              command: cmdRes.command,
              requestId,
            },
            { source: "engine/ticking_adapter", correlationId }
          );
        },
        { ownerModule: "engine/ticking_adapter" }
      )
    );

    // 2. area.remove.requested
    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.AREA_REMOVE_REQUESTED,
        (envelope) => {
          const payload = envelope?.payload ?? {};
          const correlationId = envelope?.meta?.correlationId ?? "";
          const requestId = correlationId || null;
          const player = payload.player;
          const areaId = payload.areaId;
          const playerId = safePlayerId(player);

          if (!quotaGuard || typeof quotaGuard.validateRemoveRequest !== "function") {
            pubsub.publish(
              TOPICS.AREA_REMOVE_REJECTED,
              { playerId, areaId: areaId ?? null, code: "QUOTA_GUARD_UNAVAILABLE", details: null, requestId },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          const validation = quotaGuard.validateRemoveRequest(player, areaId);
          if (!validation.ok) {
            logger?.info?.("engine/ticking_adapter", "Area remove request rejected", {
              playerId,
              areaId,
              code: validation.code,
            });
            pubsub.publish(
              TOPICS.AREA_REMOVE_REJECTED,
              {
                playerId,
                areaId: typeof areaId === "string" ? areaId : null,
                code: validation.code,
                details: null,
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          const area = stateStore.getArea(areaId);
          if (!area) {
            pubsub.publish(
              TOPICS.AREA_REMOVE_REJECTED,
              { playerId, areaId, code: "AREA_NOT_FOUND", details: null, requestId },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          const cmdRes = removeTickingArea(area.dimensionId, area.cmdName);
          if (!cmdRes.ok) {
            const stillExists = probeAreaExists(area.dimensionId, area.cmdName);
            if (!stillExists) {
              // Area was already deleted externally via BDS console; prune orphan cleanly
              stateStore.deleteArea(area.id);
              logger?.warn?.(
                "engine/ticking_adapter",
                "Removed orphan area already absent from BDS engine",
                { id: area.id, cmdName: area.cmdName, dimensionId: area.dimensionId }
              );
              pubsub.publish(
                TOPICS.AREA_REMOVED,
                {
                  area,
                  areaId: area.id,
                  removedBy: playerId,
                  isAdminOverride: Boolean(validation.isAdminOverride),
                  command: cmdRes.command,
                  wasAlreadyMissingInEngine: true,
                  requestId,
                },
                { source: "engine/ticking_adapter", correlationId }
              );
              return;
            }

            pubsub.publish(
              TOPICS.AREA_REMOVE_REJECTED,
              {
                playerId,
                areaId: area.id,
                code: "ENGINE_COMMAND_FAILED",
                details: { error: cmdRes.error ?? "Command failed", command: cmdRes.command },
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          stateStore.deleteArea(area.id);
          logger?.info?.("engine/ticking_adapter", "Ticking area removed", {
            id: area.id,
            cmdName: area.cmdName,
            dimensionId: area.dimensionId,
            removedBy: playerId,
            isAdminOverride: Boolean(validation.isAdminOverride),
          });
          pubsub.publish(
            TOPICS.AREA_REMOVED,
            {
              area,
              areaId: area.id,
              removedBy: playerId,
              isAdminOverride: Boolean(validation.isAdminOverride),
              command: cmdRes.command,
              wasAlreadyMissingInEngine: false,
              requestId,
            },
            { source: "engine/ticking_adapter", correlationId }
          );
        },
        { ownerModule: "engine/ticking_adapter" }
      )
    );

    // 3. admin.purge_all.requested
    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.ADMIN_PURGE_ALL_REQUESTED,
        (envelope) => {
          const payload = envelope?.payload ?? {};
          const correlationId = envelope?.meta?.correlationId ?? "";
          const requestId = correlationId || null;
          const player = payload.player;
          const playerId = safePlayerId(player);

          const validation = quotaGuard?.validateAdminAction
            ? quotaGuard.validateAdminAction(player, "purge_all")
            : { ok: false, code: "QUOTA_GUARD_UNAVAILABLE" };

          if (!validation.ok) {
            logger?.warn?.("engine/ticking_adapter", "Unauthorized purge_all attempt blocked", {
              playerId,
              code: validation.code,
            });
            pubsub.publish(
              TOPICS.ADMIN_PURGE_ALL_COMPLETED,
              {
                ok: false,
                code: validation.code,
                playerId,
                removedStoreCount: 0,
                removedEngineCount: 0,
                byDimension: {},
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          if (payload.confirmed === false) {
            logger?.warn?.("engine/ticking_adapter", "Unconfirmed purge_all request rejected", {
              playerId,
            });
            pubsub.publish(
              TOPICS.ADMIN_PURGE_ALL_COMPLETED,
              {
                ok: false,
                code: "PURGE_NOT_CONFIRMED",
                playerId,
                removedStoreCount: 0,
                removedEngineCount: 0,
                byDimension: {},
                requestId,
              },
              { source: "engine/ticking_adapter", correlationId }
            );
            return;
          }

          let removedEngineCount = 0;
          const byDimension = {};
          for (let i = 0; i < VALID_DIMENSIONS.length; i++) {
            const dimId = VALID_DIMENSIONS[i];
            const res = removeAllInDimension(dimId);
            const count = res.ok && typeof res.successCount === "number" ? res.successCount : 0;
            removedEngineCount += count;
            byDimension[dimId] = {
              ok: res.ok,
              removed: count,
              error: res.ok ? null : (res.error ?? null),
            };
          }

          const removedStoreCount = stateStore.clearAllAreas();
          logger?.warn?.("engine/ticking_adapter", "Emergency purge_all executed", {
            playerId,
            removedStoreCount,
            removedEngineCount,
          });
          pubsub.publish(
            TOPICS.ADMIN_PURGE_ALL_COMPLETED,
            {
              ok: true,
              playerId,
              removedStoreCount,
              removedEngineCount,
              byDimension,
              requestId,
            },
            { source: "engine/ticking_adapter", correlationId }
          );
        },
        { ownerModule: "engine/ticking_adapter" }
      )
    );

    // 4. admin.reconcile.requested
    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.ADMIN_RECONCILE_REQUESTED,
        (envelope) => {
          const payload = envelope?.payload ?? {};
          const correlationId = envelope?.meta?.correlationId ?? "";
          const requestId = correlationId || null;
          const player = payload.player;
          const playerId = safePlayerId(player);

          const isTrustedSystem =
            payload.systemInternal === true && envelope?.meta?.source === "system";

          if (!isTrustedSystem) {
            const validation = quotaGuard?.validateAdminAction
              ? quotaGuard.validateAdminAction(player, "reconcile")
              : { ok: false, code: "QUOTA_GUARD_UNAVAILABLE" };

            if (!validation.ok) {
              logger?.warn?.("engine/ticking_adapter", "Unauthorized reconcile attempt blocked", {
                playerId,
                code: validation.code,
              });
              pubsub.publish(
                TOPICS.ADMIN_RECONCILE_COMPLETED,
                {
                  ok: false,
                  code: validation.code,
                  playerId,
                  requestId,
                },
                { source: "engine/ticking_adapter", correlationId }
              );
              return;
            }
          }

          const report = reconcile({ skipEngineListWhenEmpty: isTrustedSystem });
          logger?.info?.("engine/ticking_adapter", "Ticking area reconciliation completed", {
            playerId,
            systemInternal: isTrustedSystem,
            verified: report.verified,
            prunedOrphansCount: report.prunedOrphans.length,
            unmanagedEngineAreas: report.unmanagedEngineAreas,
            engineTotalCount: report.engineTotalCount,
          });
          pubsub.publish(
            TOPICS.ADMIN_RECONCILE_COMPLETED,
            {
              ok: true,
              playerId,
              verified: report.verified,
              prunedOrphans: report.prunedOrphans,
              unmanagedEngineAreas: report.unmanagedEngineAreas,
              engineTotalCount: report.engineTotalCount,
              requestId,
            },
            { source: "engine/ticking_adapter", correlationId }
          );
        },
        { ownerModule: "engine/ticking_adapter" }
      )
    );
  }

  /**
   * Unsubscribe all Pub/Sub handlers owned by this adapter.
   */
  function dispose() {
    while (unsubscribers.length > 0) {
      const fn = unsubscribers.pop();
      if (typeof fn === "function") fn();
    }
  }

  return Object.freeze({
    addTickingArea,
    removeTickingArea,
    removeAllInDimension,
    probeAreaExists,
    queryGlobalEngineCount,
    reconcile,
    dispose,
  });
}
