/**
 * @module core/state_store
 * Single-writer global state store with versioned, sharded World Dynamic Property
 * persistence (< 16 KB per key) and RAM-only ephemeral player sessions.
 */

import { estimateRamMb } from "./geometry.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "./pubsub.js";

export const SCHEMA_VERSION = 1;
export const MAX_DYNAMIC_PROPERTY_BYTES = 16384;
export const MAX_SHARD_BYTES = MAX_DYNAMIC_PROPERTY_BYTES;

export const DP_KEYS = Object.freeze({
  META: "ta:v1:meta",
  POLICY: "ta:v1:policy",
  AREA_PREFIX: "ta:v1:area:",
});

const LEGACY_KEYS = Object.freeze(["ta:v0:state", "ta:state", "ta:v0:meta"]);
const VALID_LANGUAGES = Object.freeze(["pt_BR", "en_US"]);

/**
 * Unified canonical Galaxy A03s (< 2 GB free RAM) default safety policy (18 keys).
 */
export const DEFAULT_POLICY = Object.freeze({
  maxGlobalAreas: 6,
  maxGlobalChunks: 32,
  maxAreasPerPlayer: 2,
  maxChunksPerPlayer: 12,
  maxCircleRadius: 1,
  maxRectChunks: 9,
  allowPlayerCreation: true,
  allowPlayerPreload: false,
  previewTtlTicks: 600,
  particleIntervalTicks: 10,
  maxParticlesPerRefresh: 48,
  mapScanColsPerTick: 24,
  mapTileCacheMaxEntries: 256,
  pubsubMaxEventsPerTick: 32,
  pubsubMaxQueueSize: 256,
  mbPerChunk: 5.0,
  grantStarterItem: true,
  defaultLanguage: "pt_BR",
});

/**
 * Pure-JS UTF-8 byte counter with full surrogate-pair support.
 * Exact RFC 3629 UTF-8 byte length calculation without Node/Web globals.
 * @param {string} str
 * @returns {number}
 */
export function utf8ByteLength(str) {
  if (typeof str !== "string") {
    throw new TypeError("utf8ByteLength expects a string");
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i++;
          continue;
        }
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Recursively clone and freeze plain objects/arrays for strict immutability.
 * @param {unknown} value
 * @param {WeakMap<object, object>} [seen]
 * @returns {unknown}
 */
function deepFreezeClone(value, seen = new WeakMap()) {
  if (value === null || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    if (seen.has(value)) return seen.get(value);
    const out = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out.push(deepFreezeClone(value[i], seen));
    }
    return Object.freeze(out);
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }

  if (seen.has(value)) return seen.get(value);
  const out = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) {
    Object.defineProperty(out, key, {
      value: deepFreezeClone(value[key], seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return Object.freeze(out);
}

const POLICY_BOUNDS = Object.freeze({
  maxGlobalAreas: Object.freeze({ type: "int", min: 1, max: 10 }),
  maxGlobalChunks: Object.freeze({ type: "int", min: 1, max: 1000 }),
  maxAreasPerPlayer: Object.freeze({ type: "int", min: 1, max: 10 }),
  maxChunksPerPlayer: Object.freeze({ type: "int", min: 1, max: 100 }),
  maxCircleRadius: Object.freeze({ type: "int", min: 0, max: 4 }),
  maxRectChunks: Object.freeze({ type: "int", min: 1, max: 100 }),
  previewTtlTicks: Object.freeze({ type: "int", min: 100, max: 2400 }),
  particleIntervalTicks: Object.freeze({ type: "int", min: 4, max: 40 }),
  maxParticlesPerRefresh: Object.freeze({ type: "int", min: 8, max: 64 }),
  mapScanColsPerTick: Object.freeze({ type: "int", min: 8, max: 64 }),
  mapTileCacheMaxEntries: Object.freeze({ type: "int", min: 32, max: 512 }),
  pubsubMaxEventsPerTick: Object.freeze({ type: "int", min: 4, max: 256 }),
  pubsubMaxQueueSize: Object.freeze({ type: "int", min: 32, max: 1024 }),
  mbPerChunk: Object.freeze({ type: "float", min: 1.0, max: 32.0 }),
});

/**
 * Sanitize a raw policy object against DEFAULT_POLICY types and canonical numeric ranges.
 * @param {Record<string, unknown>} raw
 * @param {Record<string, unknown>} base
 * @returns {{ policy: Record<string, unknown>, hadInvalidField: boolean }}
 */
function mergePolicySafe(raw, base) {
  const next = { ...base };
  let hadInvalidField = false;

  for (const key of Object.keys(DEFAULT_POLICY)) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const val = raw[key];
    const def = DEFAULT_POLICY[key];
    if (typeof def === "boolean") {
      if (typeof val === "boolean") {
        next[key] = val;
      } else {
        hadInvalidField = true;
      }
    } else if (typeof def === "number") {
      const rule = POLICY_BOUNDS[key];
      const isValidNum =
        typeof val === "number" &&
        Number.isFinite(val) &&
        (!rule ||
          ((rule.type !== "int" || Number.isInteger(val)) &&
            val >= rule.min &&
            val <= rule.max));
      if (isValidNum) {
        next[key] = val === 0 ? 0 : val;
      } else {
        hadInvalidField = true;
      }
    } else if (key === "defaultLanguage") {
      if (typeof val === "string" && VALID_LANGUAGES.includes(val)) {
        next[key] = val;
      } else {
        hadInvalidField = true;
      }
    }
  }

  return { policy: next, hadInvalidField };
}

/**
 * Validate and normalize an AreaRecord structure.
 * @param {unknown} raw
 * @param {boolean} [fillDefaults=false]
 * @returns {{ valid: boolean, record?: object, migratedFields: boolean }}
 */
function validateAreaRecord(raw, fillDefaults = false) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, migratedFields: false };
  }
  if (
    typeof raw.id !== "string" ||
    raw.id.length === 0 ||
    typeof raw.cmdName !== "string" ||
    raw.cmdName.length === 0 ||
    typeof raw.ownerId !== "string" ||
    raw.ownerId.length === 0 ||
    typeof raw.dimensionId !== "string" ||
    raw.dimensionId.length === 0 ||
    (raw.shape !== "rect" && raw.shape !== "circle")
  ) {
    return { valid: false, migratedFields: false };
  }

  const b = raw.bounds;
  if (
    !b ||
    typeof b !== "object" ||
    typeof b.minCx !== "number" ||
    !Number.isInteger(b.minCx) ||
    typeof b.maxCx !== "number" ||
    !Number.isInteger(b.maxCx) ||
    typeof b.minCz !== "number" ||
    !Number.isInteger(b.minCz) ||
    typeof b.maxCz !== "number" ||
    !Number.isInteger(b.maxCz) ||
    b.minCx > b.maxCx ||
    b.minCz > b.maxCz ||
    typeof b.chunkCount !== "number" ||
    !Number.isInteger(b.chunkCount) ||
    b.chunkCount < 1 ||
    b.chunkCount !== (b.maxCx - b.minCx + 1) * (b.maxCz - b.minCz + 1)
  ) {
    return { valid: false, migratedFields: false };
  }

  let migratedFields = false;
  const copy = { ...raw, bounds: { ...b } };

  if (fillDefaults) {
    if (typeof copy.displayName !== "string" || copy.displayName.length === 0) {
      copy.displayName = copy.cmdName;
      migratedFields = true;
    }
    if (typeof copy.ownerName !== "string" || copy.ownerName.length === 0) {
      copy.ownerName = copy.ownerId;
      migratedFields = true;
    }
    if (typeof copy.preset !== "string" || copy.preset.length === 0) {
      copy.preset = "custom";
      migratedFields = true;
    }
    if (typeof copy.preload !== "boolean") {
      copy.preload = false;
      migratedFields = true;
    }
    if (typeof copy.createdAt !== "number" || !Number.isFinite(copy.createdAt)) {
      copy.createdAt = 0;
      migratedFields = true;
    }
  }

  return { valid: true, record: copy, migratedFields };
}

/**
 * Create the single-writer global state store.
 * @param {{
 *   world?: {
 *     getDynamicProperty?: (id: string) => unknown,
 *     setDynamicProperty?: (id: string, value: unknown) => void,
 *     getDynamicPropertyIds?: () => string[],
 *     getDynamicPropertyTotalByteCount?: () => number
 *   },
 *   pubsub?: {
 *     hasTopic?: (topic: string) => boolean,
 *     registerTopic: (topic: string, opts?: object) => void,
 *     subscribe: (topic: string, handler: Function, opts?: object) => Function
 *   },
 *   logger?: { debug?: Function, info?: Function, warn?: Function, error?: Function },
 *   getCurrentTick?: () => number
 * }} [deps]
 */
export function createStateStore(deps = {}) {
  const world = deps.world ?? null;
  const pubsub = deps.pubsub ?? null;
  const logger = deps.logger ?? null;
  const getCurrentTick = typeof deps.getCurrentTick === "function" ? deps.getCurrentTick : () => 0;

  let policy = { ...DEFAULT_POLICY };
  /** @type {Map<string, Readonly<object>>} */
  const areas = new Map();
  /** @type {Map<string, string>} lowercase cmdName -> area.id */
  const cmdNameIndex = new Map();

  // Ephemeral RAM-only runtime sessions (never persisted to DynamicProperties)
  /** @type {Map<string, Readonly<object>>} */
  const activePreviews = new Map();
  /** @type {Map<string, Readonly<object>>} */
  const activeHighlights = new Map();
  /** @type {Set<string>} */
  const uiLocks = new Set();

  let unsubPlayerLeft = null;

  function safeTick() {
    try {
      const t = getCurrentTick();
      return typeof t === "number" && Number.isFinite(t) ? Math.trunc(t) : 0;
    } catch {
      return 0;
    }
  }

  function serializeGuarded(key, value) {
    const json = JSON.stringify(value);
    const bytes = utf8ByteLength(json);
    if (bytes >= MAX_DYNAMIC_PROPERTY_BYTES) {
      throw new RangeError(
        `Serialized dynamic property "${key}" (${bytes} UTF-8 bytes) exceeds shard ceiling (< ${MAX_DYNAMIC_PROPERTY_BYTES} bytes)`
      );
    }
    return json;
  }

  function writeDp(key, jsonOrUndefined) {
    if (!world || typeof world.setDynamicProperty !== "function") return;
    world.setDynamicProperty(key, jsonOrUndefined);
  }

  function readDp(key) {
    if (!world || typeof world.getDynamicProperty !== "function") return undefined;
    try {
      return world.getDynamicProperty(key);
    } catch (err) {
      logger?.error?.("core/state_store", "Failed reading dynamic property", { key, error: err });
      return undefined;
    }
  }

  function listDpIds() {
    if (!world || typeof world.getDynamicPropertyIds !== "function") return [];
    try {
      const ids = world.getDynamicPropertyIds();
      return Array.isArray(ids) ? ids : [];
    } catch {
      return [];
    }
  }

  function buildMetaPayload(areaIdList) {
    return {
      schemaVersion: SCHEMA_VERSION,
      areaIds: areaIdList,
      updatedAt: safeTick() || Date.now(),
    };
  }

  function persistMeta() {
    const json = serializeGuarded(DP_KEYS.META, buildMetaPayload([...areas.keys()]));
    writeDp(DP_KEYS.META, json);
  }

  function persistPolicy() {
    const json = serializeGuarded(DP_KEYS.POLICY, policy);
    writeDp(DP_KEYS.POLICY, json);
  }

  /**
   * Hydrate store state from World Dynamic Properties.
   * Handles v0/legacy migration and corrupt-JSON recovery without throwing.
   * @returns {{ loadedAreas: number, migrated: boolean, recoveredFromError: boolean }}
   */
  function hydrate() {
    areas.clear();
    cmdNameIndex.clear();
    policy = { ...DEFAULT_POLICY };

    let migrated = false;
    let recoveredFromError = false;
    let needsMetaRewrite = false;

    if (!world) {
      return { loadedAreas: 0, migrated: false, recoveredFromError: false };
    }

    // 1. Check legacy monolithic keys if v1 meta is absent
    const rawMetaInitial = readDp(DP_KEYS.META);
    if (rawMetaInitial === undefined) {
      for (const legacyKey of LEGACY_KEYS) {
        const rawLegacy = readDp(legacyKey);
        if (rawLegacy === undefined) continue;
        try {
          if (typeof rawLegacy !== "string") {
            throw new Error("Legacy payload is not a JSON string");
          }
          const parsed = JSON.parse(rawLegacy);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("Legacy payload is not an object");
          }
          if (parsed.policy && typeof parsed.policy === "object" && !Array.isArray(parsed.policy)) {
            const merged = mergePolicySafe(parsed.policy, DEFAULT_POLICY);
            policy = merged.policy;
            if (merged.hadInvalidField) recoveredFromError = true;
            persistPolicy();
          }
          const legacyAreas = Array.isArray(parsed.areas)
            ? parsed.areas
            : parsed.areas && typeof parsed.areas === "object"
              ? Object.values(parsed.areas)
              : [];
          for (const candidate of legacyAreas) {
            const checked = validateAreaRecord(candidate, true);
            if (!checked.valid) {
              recoveredFromError = true;
              continue;
            }
            const frozen = deepFreezeClone(checked.record);
            const lowerCmd = frozen.cmdName.toLowerCase();
            const existingOwner = cmdNameIndex.get(lowerCmd);
            if (existingOwner !== undefined && existingOwner !== frozen.id) {
              recoveredFromError = true;
              continue;
            }
            const shardKey = DP_KEYS.AREA_PREFIX + frozen.id;
            const shardJson = serializeGuarded(shardKey, frozen);
            writeDp(shardKey, shardJson);
            areas.set(frozen.id, frozen);
            cmdNameIndex.set(lowerCmd, frozen.id);
          }
          persistMeta();
          writeDp(legacyKey, undefined);
          migrated = true;
        } catch (err) {
          recoveredFromError = true;
          logger?.error?.("core/state_store", "Failed migrating legacy state key; removing corrupt key", {
            legacyKey,
            error: err,
          });
          try {
            writeDp(legacyKey, undefined);
          } catch {
            // Ignore cleanup failure.
          }
        }
      }
    }

    // 2. Hydrate policy shard
    const rawPolicy = readDp(DP_KEYS.POLICY);
    if (rawPolicy !== undefined) {
      try {
        if (typeof rawPolicy !== "string") {
          throw new Error("Policy dynamic property is not a string");
        }
        const parsedPolicy = JSON.parse(rawPolicy);
        if (!parsedPolicy || typeof parsedPolicy !== "object" || Array.isArray(parsedPolicy)) {
          throw new Error("Policy JSON is not an object");
        }
        const merged = mergePolicySafe(parsedPolicy, DEFAULT_POLICY);
        policy = merged.policy;
        if (merged.hadInvalidField) {
          recoveredFromError = true;
          persistPolicy();
        }
      } catch (err) {
        recoveredFromError = true;
        policy = { ...DEFAULT_POLICY };
        logger?.error?.("core/state_store", "Corrupt policy dynamic property; reset to defaults", { error: err });
        try {
          persistPolicy();
        } catch {
          // Ignore recovery write error.
        }
      }
    }

    // 3. Hydrate meta + area shards (skip re-scanning if legacy migration already populated them)
    if (!migrated) {
      const rawMeta = readDp(DP_KEYS.META);
      const candidateIds = new Set();

      if (rawMeta === undefined) {
        // Recover orphaned area shards if meta was missing
        const allIds = listDpIds();
        for (const key of allIds) {
          if (typeof key === "string" && key.startsWith(DP_KEYS.AREA_PREFIX)) {
            const extracted = key.slice(DP_KEYS.AREA_PREFIX.length);
            if (extracted.length > 0) {
              candidateIds.add(extracted);
            }
          }
        }
        if (candidateIds.size > 0) {
          recoveredFromError = true;
          needsMetaRewrite = true;
          logger?.warn?.("core/state_store", "Rebuilding missing meta shard from surviving area shards", {
            count: candidateIds.size,
          });
        }
      } else {
        try {
          if (typeof rawMeta !== "string") {
            throw new Error("Meta dynamic property is not a string");
          }
          const parsedMeta = JSON.parse(rawMeta);
          if (!parsedMeta || typeof parsedMeta !== "object" || !Array.isArray(parsedMeta.areaIds)) {
            throw new Error("Meta JSON missing valid areaIds array");
          }
          if (parsedMeta.schemaVersion === undefined || parsedMeta.schemaVersion === 0) {
            migrated = true;
            needsMetaRewrite = true;
          } else if (parsedMeta.schemaVersion !== SCHEMA_VERSION) {
            recoveredFromError = true;
            needsMetaRewrite = true;
          }
          for (const id of parsedMeta.areaIds) {
            if (typeof id === "string" && id.length > 0) {
              candidateIds.add(id);
            } else {
              recoveredFromError = true;
              needsMetaRewrite = true;
            }
          }
        } catch (err) {
          recoveredFromError = true;
          needsMetaRewrite = true;
          logger?.error?.("core/state_store", "Corrupt meta shard; scanning surviving area shards", { error: err });
          const allIds = listDpIds();
          for (const key of allIds) {
            if (typeof key === "string" && key.startsWith(DP_KEYS.AREA_PREFIX)) {
              const extracted = key.slice(DP_KEYS.AREA_PREFIX.length);
              if (extracted.length > 0) {
                candidateIds.add(extracted);
              }
            }
          }
        }
      }

      for (const areaId of candidateIds) {
        const shardKey = DP_KEYS.AREA_PREFIX + areaId;
        const rawArea = readDp(shardKey);
        if (rawArea === undefined) {
          recoveredFromError = true;
          needsMetaRewrite = true;
          logger?.warn?.("core/state_store", "Area shard listed in meta was missing", { areaId });
          continue;
        }
        try {
          if (typeof rawArea !== "string") {
            throw new Error("Area shard is not a string");
          }
          const parsedArea = JSON.parse(rawArea);
          const checked = validateAreaRecord(parsedArea, migrated);
          if (!checked.valid) {
            throw new Error("Area shard failed schema validation");
          }
          if (checked.record.id !== areaId) {
            throw new Error(`Area shard ID "${checked.record.id}" does not match shard key "${areaId}"`);
          }
          const lowerCmd = checked.record.cmdName.toLowerCase();
          const existingCmdOwner = cmdNameIndex.get(lowerCmd);
          if (existingCmdOwner !== undefined && existingCmdOwner !== checked.record.id) {
            throw new Error(
              `Duplicate cmdName "${checked.record.cmdName}" already owned by "${existingCmdOwner}"`
            );
          }
          const frozen = deepFreezeClone(checked.record);
          if (checked.migratedFields) {
            const rewritten = serializeGuarded(shardKey, frozen);
            writeDp(shardKey, rewritten);
          }
          areas.set(frozen.id, frozen);
          cmdNameIndex.set(lowerCmd, frozen.id);
        } catch (err) {
          recoveredFromError = true;
          needsMetaRewrite = true;
          logger?.error?.("core/state_store", "Corrupt area shard removed during hydrate", {
            areaId,
            error: err,
          });
          try {
            writeDp(shardKey, undefined);
          } catch {
            // Ignore cleanup failure.
          }
        }
      }

      if (needsMetaRewrite) {
        try {
          persistMeta();
        } catch (err) {
          logger?.error?.("core/state_store", "Failed rewriting repaired meta shard", { error: err });
        }
      }
    }

    return {
      loadedAreas: areas.size,
      migrated,
      recoveredFromError,
    };
  }

  /**
   * Return a frozen snapshot of the active policy.
   */
  function getPolicy() {
    return deepFreezeClone(policy);
  }

  /**
   * Merge a partial policy patch, enforce the 16 KB shard cap, persist, and return frozen policy.
   * @param {Partial<typeof DEFAULT_POLICY>} patch
   */
  function updatePolicy(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new TypeError("Policy patch must be a plain object");
    }
    const merged = mergePolicySafe(patch, policy);
    const json = serializeGuarded(DP_KEYS.POLICY, merged.policy);
    writeDp(DP_KEYS.POLICY, json);
    policy = merged.policy;
    return deepFreezeClone(policy);
  }

  /**
   * Get an immutable area record by ID.
   * @param {string} id
   */
  function getArea(id) {
    if (typeof id !== "string") return undefined;
    return areas.get(id);
  }

  /**
   * Get an immutable area record by command name (case-insensitive O(1) lookup).
   * @param {string} cmdName
   */
  function getAreaByCmdName(cmdName) {
    if (typeof cmdName !== "string" || cmdName.length === 0) return undefined;
    const id = cmdNameIndex.get(cmdName.toLowerCase());
    return id ? areas.get(id) : undefined;
  }

  /**
   * List immutable area records filtered optionally by ownerId, dimensionId, or preset.
   * Sorted deterministically by createdAt ascending, then id ascending.
   * @param {{ ownerId?: string, dimensionId?: string, preset?: string }} [filter]
   */
  function listAreas(filter = {}) {
    const f = filter && typeof filter === "object" ? filter : {};
    const out = [];
    for (const area of areas.values()) {
      if (f.ownerId !== undefined && area.ownerId !== f.ownerId) continue;
      if (f.dimensionId !== undefined && area.dimensionId !== f.dimensionId) continue;
      if (f.preset !== undefined && area.preset !== f.preset) continue;
      out.push(area);
    }
    out.sort((a, b) => {
      const ca = typeof a.createdAt === "number" ? a.createdAt : 0;
      const cb = typeof b.createdAt === "number" ? b.createdAt : 0;
      if (ca !== cb) return ca - cb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return Object.freeze(out);
  }

  /**
   * Insert or update an AreaRecord, validating the < 16 KB shard cap BEFORE mutating state.
   * @param {object} record
   */
  function upsertArea(record) {
    const checked = validateAreaRecord(record, false);
    if (!checked.valid) {
      throw new TypeError("Invalid AreaRecord passed to upsertArea");
    }

    const frozen = deepFreezeClone(checked.record);
    const lowerCmd = frozen.cmdName.toLowerCase();
    const existingCmdOwnerId = cmdNameIndex.get(lowerCmd);
    if (existingCmdOwnerId !== undefined && existingCmdOwnerId !== frozen.id) {
      throw new RangeError(
        `Duplicate cmdName "${frozen.cmdName}" already owned by area "${existingCmdOwnerId}"`
      );
    }

    const shardKey = DP_KEYS.AREA_PREFIX + frozen.id;
    const shardJson = serializeGuarded(shardKey, frozen);

    const nextIds = areas.has(frozen.id) ? [...areas.keys()] : [...areas.keys(), frozen.id];
    const metaJson = serializeGuarded(DP_KEYS.META, buildMetaPayload(nextIds));

    // Write shard first, then meta index; only mutate in-memory maps if both succeed.
    writeDp(shardKey, shardJson);
    writeDp(DP_KEYS.META, metaJson);

    const existing = areas.get(frozen.id);
    if (existing) {
      const oldLower = existing.cmdName.toLowerCase();
      if (oldLower !== lowerCmd && cmdNameIndex.get(oldLower) === existing.id) {
        cmdNameIndex.delete(oldLower);
      }
    }
    areas.set(frozen.id, frozen);
    cmdNameIndex.set(lowerCmd, frozen.id);

    return frozen;
  }

  /**
   * Delete an area record by ID and remove its Dynamic Property shard.
   * @param {string} id
   * @returns {boolean}
   */
  function deleteArea(id) {
    if (typeof id !== "string" || !areas.has(id)) return false;
    const existing = areas.get(id);
    const nextIds = [...areas.keys()].filter((k) => k !== id);
    const metaJson = serializeGuarded(DP_KEYS.META, buildMetaPayload(nextIds));

    writeDp(DP_KEYS.AREA_PREFIX + id, undefined);
    writeDp(DP_KEYS.META, metaJson);

    areas.delete(id);
    const oldLower = existing.cmdName.toLowerCase();
    if (cmdNameIndex.get(oldLower) === existing.id) {
      cmdNameIndex.delete(oldLower);
    }
    return true;
  }

  /**
   * Delete all tracked area records and their Dynamic Property shards.
   * @returns {number} Count of deleted areas.
   */
  function clearAllAreas() {
    const ids = [...areas.keys()];
    const count = ids.length;
    const metaJson = serializeGuarded(DP_KEYS.META, buildMetaPayload([]));

    for (const id of ids) {
      writeDp(DP_KEYS.AREA_PREFIX + id, undefined);
    }
    writeDp(DP_KEYS.META, metaJson);

    areas.clear();
    cmdNameIndex.clear();
    return count;
  }

  /**
   * Compute dynamic property byte footprint across World Dynamic Properties.
   * @returns {number}
   */
  function computeDynamicPropertyBytes() {
    if (world && typeof world.getDynamicPropertyTotalByteCount === "function") {
      try {
        const total = world.getDynamicPropertyTotalByteCount();
        if (typeof total === "number" && Number.isFinite(total) && total >= 0) {
          return total;
        }
      } catch {
        // Fall through to manual calculation.
      }
    }
    if (world && typeof world.getDynamicPropertyIds === "function") {
      let sum = 0;
      for (const id of listDpIds()) {
        const val = readDp(id);
        if (typeof val === "string") {
          sum += utf8ByteLength(id) + utf8ByteLength(val);
        } else if (typeof val === "number") {
          sum += utf8ByteLength(id) + 8;
        } else if (typeof val === "boolean") {
          sum += utf8ByteLength(id) + 1;
        } else if (val && typeof val === "object") {
          sum += utf8ByteLength(id) + 12;
        }
      }
      return sum;
    }

    let inMem = utf8ByteLength(JSON.stringify(policy)) + utf8ByteLength(JSON.stringify(buildMetaPayload([...areas.keys()])));
    for (const area of areas.values()) {
      inMem += utf8ByteLength(JSON.stringify(area));
    }
    return inMem;
  }

  /**
   * Compute frozen server-wide area, chunk, RAM, owner, dimension, and DP byte statistics.
   */
  function getServerStats() {
    let totalChunks = 0;
    const byDimension = Object.create(null);
    const byOwner = Object.create(null);

    for (const area of areas.values()) {
      const chunks = area.bounds?.chunkCount ?? 0;
      totalChunks += chunks;

      if (!Object.prototype.hasOwnProperty.call(byDimension, area.dimensionId)) {
        byDimension[area.dimensionId] = { areas: 0, chunks: 0 };
      }
      byDimension[area.dimensionId].areas++;
      byDimension[area.dimensionId].chunks += chunks;

      if (!Object.prototype.hasOwnProperty.call(byOwner, area.ownerId)) {
        byOwner[area.ownerId] = {
          ownerName: area.ownerName ?? area.ownerId,
          areas: 0,
          chunks: 0,
        };
      }
      byOwner[area.ownerId].areas++;
      byOwner[area.ownerId].chunks += chunks;
    }

    return deepFreezeClone({
      totalAreas: areas.size,
      totalChunks,
      estimatedRamMb: estimateRamMb(totalChunks, policy.mbPerChunk),
      byDimension,
      byOwner,
      dynamicPropertyBytes: computeDynamicPropertyBytes(),
    });
  }

  // --- Ephemeral Sessions (RAM-only, NEVER written to DynamicProperties) ---

  function setPreview(playerId, session) {
    if (typeof playerId !== "string" || playerId.length === 0) {
      throw new TypeError("playerId must be a non-empty string");
    }
    if (!session || typeof session !== "object") {
      throw new TypeError("Preview session must be an object");
    }
    activePreviews.set(playerId, deepFreezeClone(session));
  }

  function getPreview(playerId) {
    return typeof playerId === "string" ? activePreviews.get(playerId) : undefined;
  }

  function clearPreview(playerId) {
    return typeof playerId === "string" ? activePreviews.delete(playerId) : false;
  }

  function listPreviews() {
    return Object.freeze([...activePreviews.values()]);
  }

  function setHighlight(playerId, session) {
    if (typeof playerId !== "string" || playerId.length === 0) {
      throw new TypeError("playerId must be a non-empty string");
    }
    if (!session || typeof session !== "object") {
      throw new TypeError("Highlight session must be an object");
    }
    activeHighlights.set(playerId, deepFreezeClone(session));
  }

  function getHighlight(playerId) {
    return typeof playerId === "string" ? activeHighlights.get(playerId) : undefined;
  }

  function clearHighlight(playerId) {
    return typeof playerId === "string" ? activeHighlights.delete(playerId) : false;
  }

  function listHighlights() {
    return Object.freeze([...activeHighlights.values()]);
  }

  function acquireUiLock(playerId) {
    if (typeof playerId !== "string" || playerId.length === 0) return false;
    if (uiLocks.has(playerId)) return false;
    uiLocks.add(playerId);
    return true;
  }

  function releaseUiLock(playerId) {
    if (typeof playerId === "string") {
      uiLocks.delete(playerId);
    }
  }

  function cleanupPlayer(playerId) {
    if (typeof playerId !== "string" || playerId.length === 0) return;
    activePreviews.delete(playerId);
    activeHighlights.delete(playerId);
    uiLocks.delete(playerId);
  }

  // Wire automatic ephemeral cleanup on player leave when pubsub is provided
  if (pubsub && typeof pubsub.subscribe === "function") {
    if (typeof pubsub.hasTopic === "function") {
      if (!pubsub.hasTopic(TOPICS.SYSTEM_PLAYER_LEFT)) {
        pubsub.registerTopic(TOPICS.SYSTEM_PLAYER_LEFT, DEFAULT_TOPIC_CONFIGS[TOPICS.SYSTEM_PLAYER_LEFT]);
      }
    } else if (typeof pubsub.registerTopic === "function") {
      pubsub.registerTopic(TOPICS.SYSTEM_PLAYER_LEFT, DEFAULT_TOPIC_CONFIGS[TOPICS.SYSTEM_PLAYER_LEFT]);
    }

    unsubPlayerLeft = pubsub.subscribe(
      TOPICS.SYSTEM_PLAYER_LEFT,
      (envelope) => {
        const pid = envelope?.payload?.playerId ?? envelope?.payload?.player?.id;
        if (typeof pid === "string" && pid.length > 0) {
          cleanupPlayer(pid);
        }
      },
      { ownerModule: "core/state_store", priority: 100 }
    );
  }

  function dispose() {
    if (typeof unsubPlayerLeft === "function") {
      unsubPlayerLeft();
      unsubPlayerLeft = null;
    }
  }

  return Object.freeze({
    hydrate,
    getPolicy,
    updatePolicy,
    getArea,
    getAreaByCmdName,
    listAreas,
    upsertArea,
    deleteArea,
    clearAllAreas,
    getServerStats,
    setPreview,
    getPreview,
    clearPreview,
    listPreviews,
    setHighlight,
    getHighlight,
    clearHighlight,
    listHighlights,
    acquireUiLock,
    releaseUiLock,
    cleanupPlayer,
    dispose,
  });
}
