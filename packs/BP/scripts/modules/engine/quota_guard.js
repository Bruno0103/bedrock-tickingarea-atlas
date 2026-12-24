/**
 * @module engine/quota_guard
 * Server-side Admin RBAC, input sanitization, Bedrock hard-cap enforcement,
 * and Galaxy A03s low-RAM quota validation.
 * Pure ESM with zero Bedrock runtime imports; safe in QuickJS and Node.js.
 */

import { normalizeRectBounds, circleToChunkBounds, boundsOverlap } from "../core/geometry.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";

/**
 * Bedrock 26.70 engine hard limits that cannot be exceeded even by Admins.
 */
export const BEDROCK_HARD_CAPS = Object.freeze({
  MAX_GLOBAL_AREAS: 10,
  MAX_RECT_CHUNKS: 100,
  MIN_CIRCLE_RADIUS: 0,
  MAX_CIRCLE_RADIUS: 4,
  MAX_ABS_COORD: 30000000,
  MAX_GLOBAL_CHUNKS: 1000,
  MAX_DISPLAY_NAME_LENGTH: 32,
  CMD_NAME_MAX_LENGTH: 24,
});

/**
 * Bedrock 26.70 PlayerPermissionLevel numeric values.
 * Note: Custom (3) is NOT Operator; Operator MUST be checked with strict equality (=== 2).
 */
export const PLAYER_PERMISSION_LEVEL = Object.freeze({
  Visitor: 0,
  Member: 1,
  Operator: 2,
  Custom: 3,
});

/**
 * Bedrock 26.70 CommandPermissionLevel numeric values.
 */
export const COMMAND_PERMISSION_LEVEL = Object.freeze({
  Any: 0,
  GameDirectors: 1,
  Admin: 2,
  Host: 3,
  Owner: 4,
});

const ADMIN_COMMAND_LEVEL_NAMES = Object.freeze(new Set(["GameDirectors", "Admin", "Host", "Owner"]));

export const VALID_DIMENSIONS = Object.freeze([
  "minecraft:overworld",
  "minecraft:nether",
  "minecraft:the_end",
]);

export const VALID_SHAPES = Object.freeze(["rect", "circle"]);

export const VALID_PRESETS = Object.freeze(["afk_farm", "redstone", "work", "reset", "custom"]);

export const VALID_ADMIN_ACTIONS = Object.freeze([
  "view_panel",
  "list_all_areas",
  "inspect_area",
  "highlight_area",
  "remove_any_area",
  "revoke_player_areas",
  "update_policy",
  "reconcile",
  "purge_all",
  "view_diagnostics",
]);

export const CMD_NAME_REGEX = /^[a-z0-9_]{1,24}$/;

export const DEFAULT_ADMIN_TAGS = Object.freeze(["ta_admin"]);

/**
 * Strict validation schema synchronized 100% with the canonical 18-key DEFAULT_POLICY.
 */
export const POLICY_SCHEMA = Object.freeze({
  maxGlobalAreas: Object.freeze({ type: "int", min: 1, max: 10 }),
  maxGlobalChunks: Object.freeze({ type: "int", min: 1, max: 1000 }),
  maxAreasPerPlayer: Object.freeze({ type: "int", min: 1, max: 10 }),
  maxChunksPerPlayer: Object.freeze({ type: "int", min: 1, max: 100 }),
  maxCircleRadius: Object.freeze({ type: "int", min: 0, max: 4 }),
  maxRectChunks: Object.freeze({ type: "int", min: 1, max: 100 }),
  allowPlayerCreation: Object.freeze({ type: "boolean" }),
  allowPlayerPreload: Object.freeze({ type: "boolean" }),
  previewTtlTicks: Object.freeze({ type: "int", min: 100, max: 2400 }),
  particleIntervalTicks: Object.freeze({ type: "int", min: 4, max: 40 }),
  maxParticlesPerRefresh: Object.freeze({ type: "int", min: 8, max: 64 }),
  mapScanColsPerTick: Object.freeze({ type: "int", min: 8, max: 64 }),
  mapTileCacheMaxEntries: Object.freeze({ type: "int", min: 32, max: 512 }),
  pubsubMaxEventsPerTick: Object.freeze({ type: "int", min: 4, max: 256 }),
  pubsubMaxQueueSize: Object.freeze({ type: "int", min: 32, max: 1024 }),
  mbPerChunk: Object.freeze({ type: "float", min: 1.0, max: 32.0 }),
  grantStarterItem: Object.freeze({ type: "boolean" }),
  defaultLanguage: Object.freeze({ type: "enum", values: Object.freeze(["pt_BR", "en_US"]) }),
});

/**
 * Guard against null, primitives, disconnected entities, or throwing property getters.
 * Supports both boolean Entity.isValid (2.3.0) and callable isValid() mocks.
 * @param {unknown} player
 * @returns {boolean}
 */
function isValidPlayer(player) {
  if (!player || typeof player !== "object") return false;
  try {
    if (typeof player.isValid === "boolean" && player.isValid === false) {
      return false;
    }
    if (typeof player.isValid === "function" && !player.isValid()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely read player.id, returning null if missing or throwing.
 * @param {unknown} player
 * @returns {string | null}
 */
function safePlayerId(player) {
  if (!isValidPlayer(player)) return null;
  try {
    return typeof player.id === "string" && player.id.length > 0 ? player.id : null;
  } catch {
    return null;
  }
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
 * Create the Quota Guard, Input Sanitizer & Admin RBAC service.
 * @param {{
 *   stateStore: {
 *     getPolicy: () => Record<string, unknown>,
 *     updatePolicy: (patch: Record<string, unknown>) => Record<string, unknown>,
 *     getArea: (id: string) => Record<string, unknown> | undefined,
 *     getAreaByCmdName: (cmdName: string) => Record<string, unknown> | undefined,
 *     listAreas: (filter?: { ownerId?: string, dimensionId?: string, preset?: string }) => ReadonlyArray<Record<string, unknown>>
 *   },
 *   pubsub?: {
 *     hasTopic?: (topic: string) => boolean,
 *     registerTopic: (topic: string, opts?: object) => void,
 *     subscribe: (topic: string, handler: Function, opts?: object) => Function,
 *     publish: (topic: string, payload: object, meta?: object) => object
 *   },
 *   logger?: { debug?: Function, info?: Function, warn?: Function, error?: Function },
 *   adminTags?: string[]
 * }} deps
 */
export function createQuotaGuard(deps = {}) {
  const stateStore = deps.stateStore;
  const pubsub = deps.pubsub ?? null;
  const logger = deps.logger ?? null;

  const allowedTags =
    deps.adminTags === undefined
      ? [...DEFAULT_ADMIN_TAGS]
      : Array.isArray(deps.adminTags)
        ? deps.adminTags.filter((t) => typeof t === "string" && t.length > 0)
        : [];

  let unsubPolicyUpdate = null;

  /**
   * Authoritative server-side Admin RBAC check.
   * Never trusts client-supplied flags, display names, or spoofed properties.
   * Strictly treats PlayerPermissionLevel.Custom (3) as NON-admin.
   * @param {unknown} player
   * @returns {boolean}
   */
  function isAdmin(player) {
    if (!isValidPlayer(player)) return false;

    try {
      const ppl = player.playerPermissionLevel;
      if (ppl === PLAYER_PERMISSION_LEVEL.Operator || ppl === "Operator") {
        return true;
      }

      const cpl = player.commandPermissionLevel;
      if (
        typeof cpl === "number" &&
        Number.isInteger(cpl) &&
        cpl >= COMMAND_PERMISSION_LEVEL.GameDirectors
      ) {
        return true;
      }
      if (typeof cpl === "string" && ADMIN_COMMAND_LEVEL_NAMES.has(cpl)) {
        return true;
      }

      if (allowedTags.length > 0 && typeof player.hasTag === "function") {
        for (let i = 0; i < allowedTags.length; i++) {
          if (player.hasTag(allowedTags[i]) === true) {
            return true;
          }
        }
      }
    } catch {
      return false;
    }

    return false;
  }

  /**
   * Sanitize user-entered display names by stripping Bedrock formatting codes,
   * C0/C1 control characters, zero-width/BiDi overrides, collapsing whitespace,
   * and clamping to 32 characters.
   * @param {unknown} raw
   * @returns {string}
   */
  function sanitizeDisplayName(raw) {
    if (typeof raw !== "string") return "";
    const cleaned = raw
      .replace(/\u00a7./gu, "")
      .replace(/\u00a7/g, "")
      .replace(/[\t\r\n]+/g, " ")
      .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
      .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();

    let out = cleaned.slice(0, BEDROCK_HARD_CAPS.MAX_DISPLAY_NAME_LENGTH);
    if (out.length > 0) {
      const last = out.charCodeAt(out.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        out = out.slice(0, -1);
      }
    }

    // Strip any unpaired UTF-16 surrogates so output is always well-formed
    let wellFormed = "";
    for (let i = 0; i < out.length; i++) {
      const code = out.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        if (i + 1 < out.length) {
          const next = out.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            wellFormed += out[i] + out[i + 1];
            i++;
          }
        }
      } else if (code < 0xdc00 || code > 0xdfff) {
        wellFormed += out[i];
      }
    }
    return wellFormed.trim();
  }

  /**
   * Generate a deterministic, command-injection-safe /tickingarea identifier
   * strictly matching /^[a-z0-9_]{1,24}$/.
   * @param {unknown} areaId
   * @returns {string}
   */
  function generateCmdName(areaId) {
    const raw = typeof areaId === "string" ? areaId : "";
    let body = raw.toLowerCase();
    if (body.startsWith("ta_")) {
      body = body.slice(3);
    }
    body = body
      .replace(/[^a-z0-9_]/g, "")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "");

    if (body.length === 0) {
      if (raw.length === 0) {
        body = "00000000";
      } else {
        let hash = 0x811c9dc5;
        for (let i = 0; i < raw.length; i++) {
          hash ^= raw.charCodeAt(i);
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        body = hash.toString(16).padStart(8, "0");
      }
    }

    return ("ta_" + body).slice(0, BEDROCK_HARD_CAPS.CMD_NAME_MAX_LENGTH);
  }

  /**
   * Validate block X/Z coordinates against finite numbers and Bedrock world limits (+/-30,000,000).
   * @param {unknown} x
   * @param {unknown} z
   * @returns {{ ok: boolean, code?: string }}
   */
  function validateCoordinates(x, z) {
    if (typeof x !== "number" || typeof z !== "number") {
      return { ok: false, code: "INVALID_COORDINATES" };
    }
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      return { ok: false, code: "INVALID_COORDINATES" };
    }
    if (
      Math.abs(x) > BEDROCK_HARD_CAPS.MAX_ABS_COORD ||
      Math.abs(z) > BEDROCK_HARD_CAPS.MAX_ABS_COORD
    ) {
      return { ok: false, code: "COORDINATES_OUT_OF_BOUNDS" };
    }
    return { ok: true };
  }

  /**
   * Validate an area creation request against RBAC, geometry, Bedrock hard caps,
   * Galaxy A03s quotas, cmdName uniqueness, and exact-overlap checks.
   * @param {unknown} player
   * @param {Record<string, unknown>} draft
   * @returns {{ ok: boolean, code?: string, details?: object, computedBounds?: Readonly<object> }}
   */
  function validateCreateRequest(player, draft) {
    const playerId = safePlayerId(player);
    if (!playerId) {
      return { ok: false, code: "INVALID_PLAYER" };
    }

    if (!draft || typeof draft !== "object" || Array.isArray(draft)) {
      return { ok: false, code: "INVALID_DRAFT" };
    }

    const policy = stateStore.getPolicy();
    const admin = isAdmin(player);

    if (!policy.allowPlayerCreation && !admin) {
      return { ok: false, code: "CREATION_DISABLED" };
    }

    if (typeof draft.dimensionId !== "string" || !VALID_DIMENSIONS.includes(draft.dimensionId)) {
      return {
        ok: false,
        code: "INVALID_DIMENSION",
        details: { dimensionId: draft.dimensionId },
      };
    }

    if (draft.shape !== "rect" && draft.shape !== "circle") {
      return {
        ok: false,
        code: "INVALID_SHAPE",
        details: { shape: draft.shape },
      };
    }

    if (draft.preload !== undefined && typeof draft.preload !== "boolean") {
      return { ok: false, code: "INVALID_PRELOAD" };
    }

    if (draft.preload === true && !policy.allowPlayerPreload && !admin) {
      return { ok: false, code: "PRELOAD_FORBIDDEN" };
    }

    if (
      draft.preset !== undefined &&
      (typeof draft.preset !== "string" || !VALID_PRESETS.includes(draft.preset))
    ) {
      return {
        ok: false,
        code: "INVALID_PRESET",
        details: { preset: draft.preset },
      };
    }

    let computedBounds;
    if (draft.shape === "rect") {
      if (
        !draft.from ||
        typeof draft.from !== "object" ||
        !draft.to ||
        typeof draft.to !== "object"
      ) {
        return { ok: false, code: "INVALID_COORDINATES" };
      }
      const fromCheck = validateCoordinates(draft.from.x, draft.from.z);
      if (!fromCheck.ok) return fromCheck;
      const toCheck = validateCoordinates(draft.to.x, draft.to.z);
      if (!toCheck.ok) return toCheck;

      computedBounds = normalizeRectBounds(draft.from, draft.to);

      const minEdgeCheck = validateCoordinates(computedBounds.minBlockX, computedBounds.minBlockZ);
      if (!minEdgeCheck.ok) {
        return { ...minEdgeCheck, computedBounds };
      }
      const maxEdgeCheck = validateCoordinates(computedBounds.maxBlockX, computedBounds.maxBlockZ);
      if (!maxEdgeCheck.ok) {
        return { ...maxEdgeCheck, computedBounds };
      }

      if (computedBounds.chunkCount > BEDROCK_HARD_CAPS.MAX_RECT_CHUNKS) {
        return {
          ok: false,
          code: "BEDROCK_RECT_CHUNK_LIMIT",
          details: {
            chunkCount: computedBounds.chunkCount,
            limit: BEDROCK_HARD_CAPS.MAX_RECT_CHUNKS,
          },
          computedBounds,
        };
      }
      if (computedBounds.chunkCount > policy.maxRectChunks) {
        return {
          ok: false,
          code: "RECT_CHUNKS_EXCEEDED",
          details: {
            chunkCount: computedBounds.chunkCount,
            limit: policy.maxRectChunks,
          },
          computedBounds,
        };
      }
    } else {
      if (!draft.center || typeof draft.center !== "object") {
        return { ok: false, code: "INVALID_COORDINATES" };
      }
      const centerCheck = validateCoordinates(draft.center.x, draft.center.z);
      if (!centerCheck.ok) return centerCheck;

      if (typeof draft.radius !== "number" || !Number.isInteger(draft.radius)) {
        return {
          ok: false,
          code: "INVALID_CIRCLE_RADIUS",
          details: {
            radius: draft.radius,
            min: BEDROCK_HARD_CAPS.MIN_CIRCLE_RADIUS,
            max: BEDROCK_HARD_CAPS.MAX_CIRCLE_RADIUS,
          },
        };
      }
      if (
        draft.radius < BEDROCK_HARD_CAPS.MIN_CIRCLE_RADIUS ||
        draft.radius > BEDROCK_HARD_CAPS.MAX_CIRCLE_RADIUS
      ) {
        return {
          ok: false,
          code: "INVALID_CIRCLE_RADIUS",
          details: {
            radius: draft.radius,
            min: BEDROCK_HARD_CAPS.MIN_CIRCLE_RADIUS,
            max: BEDROCK_HARD_CAPS.MAX_CIRCLE_RADIUS,
          },
        };
      }
      if (draft.radius > policy.maxCircleRadius) {
        return {
          ok: false,
          code: "CIRCLE_RADIUS_EXCEEDED",
          details: {
            radius: draft.radius,
            limit: policy.maxCircleRadius,
          },
        };
      }

      computedBounds = circleToChunkBounds(draft.center, draft.radius);

      const minEdgeCheck = validateCoordinates(computedBounds.minBlockX, computedBounds.minBlockZ);
      if (!minEdgeCheck.ok) return minEdgeCheck;
      const maxEdgeCheck = validateCoordinates(computedBounds.maxBlockX, computedBounds.maxBlockZ);
      if (!maxEdgeCheck.ok) return maxEdgeCheck;
    }

    const allAreas = stateStore.listAreas();
    if (allAreas.length >= BEDROCK_HARD_CAPS.MAX_GLOBAL_AREAS) {
      return {
        ok: false,
        code: "BEDROCK_GLOBAL_AREA_LIMIT",
        details: {
          current: allAreas.length,
          limit: BEDROCK_HARD_CAPS.MAX_GLOBAL_AREAS,
        },
        computedBounds,
      };
    }
    if (allAreas.length >= policy.maxGlobalAreas) {
      return {
        ok: false,
        code: "GLOBAL_AREA_LIMIT_EXCEEDED",
        details: {
          current: allAreas.length,
          limit: policy.maxGlobalAreas,
        },
        computedBounds,
      };
    }

    let globalChunks = 0;
    for (let i = 0; i < allAreas.length; i++) {
      globalChunks += allAreas[i].bounds?.chunkCount ?? 0;
    }
    if (globalChunks + computedBounds.chunkCount > policy.maxGlobalChunks) {
      return {
        ok: false,
        code: "GLOBAL_CHUNK_LIMIT_EXCEEDED",
        details: {
          current: globalChunks,
          requested: computedBounds.chunkCount,
          limit: policy.maxGlobalChunks,
        },
        computedBounds,
      };
    }

    const playerAreas = stateStore.listAreas({ ownerId: playerId });
    if (playerAreas.length >= policy.maxAreasPerPlayer) {
      return {
        ok: false,
        code: "PLAYER_AREA_LIMIT_EXCEEDED",
        details: {
          current: playerAreas.length,
          limit: policy.maxAreasPerPlayer,
        },
        computedBounds,
      };
    }

    let playerChunks = 0;
    for (let i = 0; i < playerAreas.length; i++) {
      playerChunks += playerAreas[i].bounds?.chunkCount ?? 0;
    }
    if (playerChunks + computedBounds.chunkCount > policy.maxChunksPerPlayer) {
      return {
        ok: false,
        code: "PLAYER_CHUNK_LIMIT_EXCEEDED",
        details: {
          current: playerChunks,
          requested: computedBounds.chunkCount,
          limit: policy.maxChunksPerPlayer,
        },
        computedBounds,
      };
    }

    if (draft.cmdName !== undefined) {
      if (typeof draft.cmdName !== "string" || !CMD_NAME_REGEX.test(draft.cmdName)) {
        return {
          ok: false,
          code: "INVALID_CMD_NAME",
          details: { cmdName: draft.cmdName },
          computedBounds,
        };
      }
      if (stateStore.getAreaByCmdName(draft.cmdName)) {
        return {
          ok: false,
          code: "DUPLICATE_CMD_NAME",
          details: { cmdName: draft.cmdName },
          computedBounds,
        };
      }
    }

    const dimAreas = stateStore.listAreas({ dimensionId: draft.dimensionId });
    const overlappingAreaIds = [];
    for (let i = 0; i < dimAreas.length; i++) {
      const existing = dimAreas[i];
      const eb = existing.bounds;
      if (!eb) continue;
      if (
        eb.minCx === computedBounds.minCx &&
        eb.maxCx === computedBounds.maxCx &&
        eb.minCz === computedBounds.minCz &&
        eb.maxCz === computedBounds.maxCz
      ) {
        return {
          ok: false,
          code: "DUPLICATE_AREA_BOUNDS",
          details: {
            existingAreaId: existing.id,
            existingCmdName: existing.cmdName,
          },
          computedBounds,
        };
      }
      if (boundsOverlap(eb, computedBounds)) {
        overlappingAreaIds.push(existing.id);
      }
    }

    return {
      ok: true,
      computedBounds,
      details: {
        sanitizedDisplayName: sanitizeDisplayName(draft.displayName ?? ""),
        overlappingAreaIds,
      },
    };
  }

  /**
   * Validate an area removal request (owner or Admin override).
   * @param {unknown} player
   * @param {string} areaId
   * @returns {{ ok: boolean, code?: string, isAdminOverride?: boolean }}
   */
  function validateRemoveRequest(player, areaId) {
    const playerId = safePlayerId(player);
    if (!playerId) {
      return { ok: false, code: "INVALID_PLAYER" };
    }
    if (typeof areaId !== "string" || areaId.length === 0) {
      return { ok: false, code: "AREA_NOT_FOUND" };
    }
    const area = stateStore.getArea(areaId);
    if (!area) {
      return { ok: false, code: "AREA_NOT_FOUND" };
    }
    if (area.ownerId === playerId) {
      return { ok: true, isAdminOverride: false };
    }
    if (isAdmin(player)) {
      return { ok: true, isAdminOverride: true };
    }
    return { ok: false, code: "FORBIDDEN_NOT_OWNER" };
  }

  /**
   * Validate an administrative action against VALID_ADMIN_ACTIONS and server-side RBAC.
   * @param {unknown} player
   * @param {string} action
   * @returns {{ ok: boolean, code?: string }}
   */
  function validateAdminAction(player, action) {
    const playerId = safePlayerId(player);
    if (!playerId) {
      return { ok: false, code: "INVALID_PLAYER" };
    }
    if (typeof action !== "string" || !VALID_ADMIN_ACTIONS.includes(action)) {
      return { ok: false, code: "INVALID_ADMIN_ACTION" };
    }
    if (!isAdmin(player)) {
      return { ok: false, code: "FORBIDDEN_ADMIN_ONLY" };
    }
    return { ok: true };
  }

  /**
   * Validate and sanitize an admin policy patch against the canonical 18-key POLICY_SCHEMA.
   * Clamps valid numeric values safely within Bedrock & low-RAM bounds.
   * @param {unknown} player
   * @param {Record<string, unknown>} patch
   * @returns {{ ok: boolean, code?: string, sanitized?: Record<string, unknown>, details?: object }}
   */
  function validatePolicyPatch(player, patch) {
    const playerId = safePlayerId(player);
    if (!playerId) {
      return { ok: false, code: "INVALID_PLAYER" };
    }
    if (!isAdmin(player)) {
      return { ok: false, code: "FORBIDDEN_ADMIN_ONLY" };
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return { ok: false, code: "INVALID_POLICY_PATCH" };
    }

    const keys = Object.keys(patch);
    if (keys.length === 0) {
      return { ok: false, code: "INVALID_POLICY_PATCH" };
    }

    const sanitized = {};
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!Object.prototype.hasOwnProperty.call(POLICY_SCHEMA, key)) {
        return {
          ok: false,
          code: "UNKNOWN_POLICY_KEY",
          details: { key },
        };
      }

      const spec = POLICY_SCHEMA[key];
      const val = patch[key];

      if (spec.type === "int") {
        if (
          typeof val !== "number" ||
          !Number.isFinite(val) ||
          !Number.isInteger(val) ||
          val < 0
        ) {
          return {
            ok: false,
            code: "INVALID_POLICY_VALUE",
            details: { key, value: val },
          };
        }
        sanitized[key] = Math.min(spec.max, Math.max(spec.min, val));
      } else if (spec.type === "float") {
        if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
          return {
            ok: false,
            code: "INVALID_POLICY_VALUE",
            details: { key, value: val },
          };
        }
        sanitized[key] = Math.min(spec.max, Math.max(spec.min, val));
      } else if (spec.type === "boolean") {
        if (typeof val !== "boolean") {
          return {
            ok: false,
            code: "INVALID_POLICY_VALUE",
            details: { key, value: val },
          };
        }
        sanitized[key] = val;
      } else if (spec.type === "enum") {
        if (typeof val !== "string" || !spec.values.includes(val)) {
          return {
            ok: false,
            code: "INVALID_POLICY_VALUE",
            details: { key, value: val },
          };
        }
        sanitized[key] = val;
      }
    }

    return { ok: true, sanitized };
  }

  // Wire Pub/Sub admin policy update handler when pubsub is supplied
  if (pubsub && typeof pubsub.subscribe === "function") {
    ensureTopic(pubsub, TOPICS.ADMIN_POLICY_UPDATE_REQUESTED);
    ensureTopic(pubsub, TOPICS.ADMIN_POLICY_UPDATED);
    ensureTopic(pubsub, TOPICS.ADMIN_POLICY_REJECTED);

    unsubPolicyUpdate = pubsub.subscribe(
      TOPICS.ADMIN_POLICY_UPDATE_REQUESTED,
      (envelope) => {
        const payload = envelope?.payload ?? {};
        const correlationId = envelope?.meta?.correlationId ?? "";
        const requestId = correlationId || null;
        const player = payload.player;
        const playerId = safePlayerId(player);

        const res = validatePolicyPatch(player, payload.patch);
        if (!res.ok) {
          logger?.warn?.("engine/quota_guard", "Policy update rejected", {
            code: res.code,
            playerId,
            details: res.details,
          });
          pubsub.publish(
            TOPICS.ADMIN_POLICY_REJECTED,
            {
              playerId,
              code: res.code,
              details: res.details ?? null,
              requestId,
            },
            { source: "engine/quota_guard", correlationId }
          );
          return;
        }

        const updatedPolicy = stateStore.updatePolicy(res.sanitized);
        logger?.info?.("engine/quota_guard", "Policy updated", {
          playerId,
          patch: res.sanitized,
        });
        pubsub.publish(
          TOPICS.ADMIN_POLICY_UPDATED,
          {
            playerId,
            patch: res.sanitized,
            policy: updatedPolicy,
            requestId,
          },
          { source: "engine/quota_guard", correlationId }
        );
      },
      { ownerModule: "engine/quota_guard" }
    );
  }

  /**
   * Unsubscribe Pub/Sub listeners registered by this quota guard instance.
   */
  function dispose() {
    if (typeof unsubPolicyUpdate === "function") {
      unsubPolicyUpdate();
      unsubPolicyUpdate = null;
    }
  }

  return Object.freeze({
    isAdmin,
    sanitizeDisplayName,
    generateCmdName,
    validateCoordinates,
    validateCreateRequest,
    validateRemoveRequest,
    validateAdminAction,
    validatePolicyPatch,
    dispose,
  });
}
