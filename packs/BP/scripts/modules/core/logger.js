/**
 * @module core/logger
 * Bounded ring-buffer diagnostics logger for low-RAM BDS servers.
 * Guarantees O(1) appends and strictly bounded heap usage with zero unbounded growth.
 */

export const LOG_LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
});

const DEFAULT_MAX_ENTRIES = 200;
const MAX_STRING_LEN = 256;
const MAX_STACK_LEN = 512;
const MAX_MESSAGE_LEN = 512;
const MAX_MODULE_LEN = 64;
const MAX_DEPTH = 4;
const MAX_ARRAY_LEN = 24;
const MAX_OBJECT_KEYS = 24;

/**
 * Truncate a string cleanly with an ellipsis suffix when exceeding maxLen.
 * @param {string} str
 * @param {number} maxLen
 * @returns {string}
 */
function truncate(str, maxLen) {
  if (str.length <= maxLen) return str;
  if (maxLen <= 3) return str.slice(0, maxLen);
  return str.slice(0, maxLen - 3) + "...";
}

/**
 * Safely serialize arbitrary data into a bounded, cycle-safe, frozen value.
 * Preserves Error metadata and prevents heap spikes from huge payloads.
 * @param {unknown} value
 * @param {number} [depth=0]
 * @param {Set<object>} [ancestors]
 * @returns {unknown}
 */
function safeSerialize(value, depth = 0, ancestors = new Set()) {
  if (value === null || value === undefined) return value === undefined ? null : null;
  const t = typeof value;
  if (t === "boolean") return value;
  if (t === "number") return Number.isFinite(value) ? value : String(value);
  if (t === "string") return truncate(value, MAX_STRING_LEN);
  if (t === "bigint" || t === "symbol") return truncate(String(value), MAX_STRING_LEN);
  if (t === "function") return "[Function]";

  if (value instanceof Error) {
    let errName = "Error";
    try {
      errName = truncate(String(value.name || "Error"), 64);
    } catch {
      errName = "[ThrownGetter]";
    }
    let errMessage = "";
    try {
      errMessage = truncate(String(value.message || ""), MAX_STRING_LEN);
    } catch {
      errMessage = "[ThrownGetter]";
    }
    const out = {
      name: errName,
      message: errMessage,
    };
    try {
      const code = value.code;
      if (typeof code === "string") {
        out.code = truncate(code, 64);
      } else if (typeof code === "number") {
        out.code = Number.isFinite(code) ? code : String(code);
      }
    } catch {
      out.code = "[ThrownGetter]";
    }
    try {
      const stack = value.stack;
      if (typeof stack === "string" && stack.length > 0) {
        out.stack = truncate(stack, MAX_STACK_LEN);
      }
    } catch {
      out.stack = "[ThrownGetter]";
    }
    return Object.freeze(out);
  }

  if (depth >= MAX_DEPTH) {
    return "[MaxDepth]";
  }

  if (ancestors.has(value)) {
    return "[Circular]";
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const len = Math.min(value.length, MAX_ARRAY_LEN);
      const out = [];
      for (let i = 0; i < len; i++) {
        try {
          out.push(safeSerialize(value[i], depth + 1, ancestors));
        } catch {
          out.push("[ThrownGetter]");
        }
      }
      if (value.length > MAX_ARRAY_LEN) {
        out.push(`[+${value.length - MAX_ARRAY_LEN} more]`);
      }
      return Object.freeze(out);
    }

    if (value instanceof Set) {
      const out = [];
      let count = 0;
      for (const item of value) {
        if (count >= MAX_ARRAY_LEN) break;
        out.push(safeSerialize(item, depth + 1, ancestors));
        count++;
      }
      if (value.size > MAX_ARRAY_LEN) {
        out.push(`[+${value.size - MAX_ARRAY_LEN} more]`);
      }
      return Object.freeze(out);
    }

    if (value instanceof Map) {
      const out = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= MAX_OBJECT_KEYS) break;
        let keyStr;
        try {
          keyStr = truncate(String(k), 64);
        } catch {
          keyStr = "[UnstringifiableKey]";
        }
        Object.defineProperty(out, keyStr, {
          value: safeSerialize(v, depth + 1, ancestors),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        count++;
      }
      if (value.size > MAX_OBJECT_KEYS) {
        Object.defineProperty(out, "_truncatedKeys", {
          value: value.size - MAX_OBJECT_KEYS,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return Object.freeze(out);
    }

    let keys;
    try {
      keys = Object.keys(value);
    } catch {
      return "[UnreadableObject]";
    }

    const out = {};
    const limit = Math.min(keys.length, MAX_OBJECT_KEYS);
    for (let i = 0; i < limit; i++) {
      const key = keys[i];
      const safeKey = truncate(key, 64);
      let serializedVal;
      try {
        serializedVal = safeSerialize(value[key], depth + 1, ancestors);
      } catch {
        serializedVal = "[ThrownGetter]";
      }
      Object.defineProperty(out, safeKey, {
        value: serializedVal,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    if (keys.length > MAX_OBJECT_KEYS) {
      Object.defineProperty(out, "_truncatedKeys", {
        value: keys.length - MAX_OBJECT_KEYS,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return Object.freeze(out);
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Safely call a diagnostics callback, returning null on failure.
 * @param {() => unknown} fn
 * @returns {unknown}
 */
function safeCall(fn) {
  try {
    const res = fn();
    return res === undefined ? null : res;
  } catch {
    return null;
  }
}

/**
 * Create a bounded ring-buffer diagnostics logger.
 * @param {{
 *   maxEntries?: number,
 *   minLevel?: 'debug' | 'info' | 'warn' | 'error',
 *   getCurrentTick?: () => number,
 *   sink?: (entry: Readonly<object>) => void
 * }} [options]
 */
export function createLogger(options = {}) {
  const capacity =
    typeof options.maxEntries === "number" &&
    Number.isInteger(options.maxEntries) &&
    options.maxEntries >= 1
      ? options.maxEntries
      : DEFAULT_MAX_ENTRIES;

  let minLevel =
    typeof options.minLevel === "string" && Object.prototype.hasOwnProperty.call(LOG_LEVELS, options.minLevel)
      ? options.minLevel
      : "info";

  const getCurrentTick = typeof options.getCurrentTick === "function" ? options.getCurrentTick : () => 0;
  const sink = typeof options.sink === "function" ? options.sink : null;

  const buffer = new Array(capacity);
  let head = 0;
  let size = 0;
  let seq = 0;
  let totalLogged = 0;
  let evictedTotal = 0;
  let suppressedTotal = 0;
  const countsByLevel = { debug: 0, info: 0, warn: 0, error: 0 };

  function safeGetTick() {
    try {
      const t = getCurrentTick();
      return typeof t === "number" && Number.isFinite(t) ? Math.trunc(t) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Append a structured entry to the ring buffer if severity >= minLevel.
   * @param {'debug' | 'info' | 'warn' | 'error'} level
   * @param {string} moduleName
   * @param {string} message
   * @param {unknown} [data]
   */
  function log(level, moduleName, message, data) {
    const normalizedLevel =
      typeof level === "string" && Object.prototype.hasOwnProperty.call(LOG_LEVELS, level)
        ? level
        : "info";

    if (LOG_LEVELS[normalizedLevel] < LOG_LEVELS[minLevel]) {
      suppressedTotal++;
      return null;
    }

    const entry = Object.freeze({
      seq: ++seq,
      ts: Date.now(),
      tick: safeGetTick(),
      level: normalizedLevel,
      module: truncate(String(moduleName || "core"), MAX_MODULE_LEN),
      message: truncate(String(message ?? ""), MAX_MESSAGE_LEN),
      data: data === undefined ? null : safeSerialize(data),
    });

    if (size < capacity) {
      buffer[(head + size) % capacity] = entry;
      size++;
    } else {
      buffer[head] = entry;
      head = (head + 1) % capacity;
      evictedTotal++;
    }

    totalLogged++;
    countsByLevel[normalizedLevel]++;

    if (sink) {
      try {
        sink(entry);
      } catch {
        // Sink failures must never disrupt callers.
      }
    }

    return entry;
  }

  function debug(moduleName, message, data) {
    return log("debug", moduleName, message, data);
  }

  function info(moduleName, message, data) {
    return log("info", moduleName, message, data);
  }

  function warn(moduleName, message, data) {
    return log("warn", moduleName, message, data);
  }

  function error(moduleName, message, data) {
    return log("error", moduleName, message, data);
  }

  /**
   * Update the minimum severity recorded by this logger.
   * @param {'debug' | 'info' | 'warn' | 'error'} level
   */
  function setMinLevel(level) {
    if (typeof level !== "string" || !Object.prototype.hasOwnProperty.call(LOG_LEVELS, level)) {
      throw new RangeError(`Invalid log level: ${String(level)}`);
    }
    minLevel = level;
  }

  function getMinLevel() {
    return minLevel;
  }

  /**
   * Read buffered entries in chronological order with optional filters.
   * @param {{
   *   level?: 'debug' | 'info' | 'warn' | 'error',
   *   minLevel?: 'debug' | 'info' | 'warn' | 'error',
   *   module?: string,
   *   sinceTick?: number,
   *   limit?: number
   * }} [filter]
   */
  function getEntries(filter = {}) {
    const f = filter && typeof filter === "object" ? filter : {};
    const hasLevel = typeof f.level === "string" && Object.prototype.hasOwnProperty.call(LOG_LEVELS, f.level);
    const hasMinLevel =
      typeof f.minLevel === "string" && Object.prototype.hasOwnProperty.call(LOG_LEVELS, f.minLevel);
    const hasModule = typeof f.module === "string" && f.module.length > 0;
    const hasSinceTick = typeof f.sinceTick === "number" && Number.isFinite(f.sinceTick);

    const matched = [];
    for (let i = 0; i < size; i++) {
      const entry = buffer[(head + i) % capacity];
      if (!entry) continue;
      if (hasLevel && entry.level !== f.level) continue;
      if (hasMinLevel && LOG_LEVELS[entry.level] < LOG_LEVELS[f.minLevel]) continue;
      if (hasModule && entry.module !== f.module) continue;
      if (hasSinceTick && entry.tick < f.sinceTick) continue;
      matched.push(entry);
    }

    if (typeof f.limit === "number" && Number.isInteger(f.limit) && f.limit >= 0) {
      if (f.limit === 0) return Object.freeze([]);
      return Object.freeze(matched.slice(-f.limit));
    }

    return Object.freeze(matched);
  }

  /**
   * Return current ring-buffer statistics snapshot.
   */
  function getStats() {
    return Object.freeze({
      size,
      capacity,
      totalLogged,
      evictedTotal,
      suppressedTotal,
      minLevel,
      countsByLevel: Object.freeze({
        debug: countsByLevel.debug,
        info: countsByLevel.info,
        warn: countsByLevel.warn,
        error: countsByLevel.error,
      }),
    });
  }

  /**
   * Empty the ring buffer and reset counters, releasing all object references for GC.
   */
  function clear() {
    for (let i = 0; i < capacity; i++) {
      buffer[i] = undefined;
    }
    head = 0;
    size = 0;
    totalLogged = 0;
    evictedTotal = 0;
    suppressedTotal = 0;
    countsByLevel.debug = 0;
    countsByLevel.info = 0;
    countsByLevel.warn = 0;
    countsByLevel.error = 0;
  }

  /**
   * Capture a safe, read-only diagnostics snapshot for the Admin Panel.
   * Tolerates missing or throwing collaborators.
   * @param {{ pubsub?: object, stateStore?: object, mapRenderer?: object, demarcation?: object }} [deps]
   */
  function getDiagnosticsSnapshot(deps = {}) {
    const d = deps && typeof deps === "object" ? deps : {};
    return Object.freeze({
      capturedAt: Date.now(),
      tick: safeGetTick(),
      logger: getStats(),
      recentErrors: getEntries({ level: "error", limit: 10 }),
      recentWarnings: getEntries({ level: "warn", limit: 10 }),
      pubsub: safeCall(() => (typeof d.pubsub?.getMetrics === "function" ? d.pubsub.getMetrics() : null)),
      state: safeCall(() =>
        typeof d.stateStore?.getServerStats === "function" ? d.stateStore.getServerStats() : null
      ),
      mapCache: safeCall(() =>
        typeof d.mapRenderer?.getCacheStats === "function" ? d.mapRenderer.getCacheStats() : null
      ),
      activeDemarcationSessions: safeCall(() =>
        typeof d.demarcation?.getActiveSessionCount === "function"
          ? d.demarcation.getActiveSessionCount()
          : null
      ),
    });
  }

  return Object.freeze({
    debug,
    info,
    warn,
    error,
    log,
    setMinLevel,
    getMinLevel,
    getEntries,
    getStats,
    clear,
    getDiagnosticsSnapshot,
  });
}
