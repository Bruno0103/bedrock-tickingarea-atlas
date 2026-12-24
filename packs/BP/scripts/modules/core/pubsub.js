/**
 * @module core/pubsub
 * Asynchronous topic-based Pub/Sub event bus with bounded FIFO queues,
 * per-tick backpressure, priority-aware coalescing/eviction, per-subscriber
 * error isolation, and zero idle tick overhead.
 */

const VALID_PRIORITIES = Object.freeze(["high", "normal", "low"]);
const DEFAULT_MAX_QUEUE_SIZE = 256;
const DEFAULT_MAX_EVENTS_PER_TICK = 32;
const QUEUE_COMPACT_THRESHOLD = 64;

/**
 * Canonical v1 Pub/Sub topic catalog (24 topics).
 */
export const TOPICS = Object.freeze({
  // System lifecycle (4)
  SYSTEM_LIFECYCLE_READY: "system.lifecycle.ready",
  SYSTEM_PLAYER_JOINED: "system.player.joined",
  SYSTEM_PLAYER_LEFT: "system.player.left",
  SYSTEM_LIFECYCLE_SHUTDOWN: "system.lifecycle.shutdown",

  // UI entry (1)
  UI_MENU_OPEN_REQUESTED: "ui.menu.open.requested",

  // Preview lifecycle (3)
  PREVIEW_START_REQUESTED: "preview.start.requested",
  PREVIEW_UPDATED: "preview.updated",
  PREVIEW_CANCELLED: "preview.cancelled",

  // Area CRUD (6)
  AREA_CREATE_REQUESTED: "area.create.requested",
  AREA_CREATED: "area.created",
  AREA_CREATE_REJECTED: "area.create.rejected",
  AREA_REMOVE_REQUESTED: "area.remove.requested",
  AREA_REMOVED: "area.removed",
  AREA_REMOVE_REJECTED: "area.remove.rejected",

  // Highlight (1)
  AREA_HIGHLIGHT_REQUESTED: "area.highlight.requested",

  // Map rendering (2)
  MAP_RENDER_REQUESTED: "map.render.requested",
  MAP_RENDER_COMPLETED: "map.render.completed",

  // Admin policy, purge & reconcile (7)
  ADMIN_POLICY_UPDATE_REQUESTED: "admin.policy.update.requested",
  ADMIN_POLICY_UPDATED: "admin.policy.updated",
  ADMIN_POLICY_REJECTED: "admin.policy.rejected",
  ADMIN_PURGE_ALL_REQUESTED: "admin.purge_all.requested",
  ADMIN_PURGE_ALL_COMPLETED: "admin.purge_all.completed",
  ADMIN_RECONCILE_REQUESTED: "admin.reconcile.requested",
  ADMIN_RECONCILE_COMPLETED: "admin.reconcile.completed",
});

/**
 * Build a safe per-player coalescing key extractor for low-priority visual topics.
 * @param {string} prefix
 * @returns {(payload: Record<string, unknown>) => string}
 */
function playerCoalesceKey(prefix) {
  return (payload) => {
    if (payload && typeof payload.playerId === "string" && payload.playerId.length > 0) {
      return `${prefix}:${payload.playerId}`;
    }
    if (payload && payload.player && typeof payload.player.id === "string" && payload.player.id.length > 0) {
      return `${prefix}:${payload.player.id}`;
    }
    return "";
  };
}

/**
 * Default priority and coalescing configuration for all 24 canonical v1 topics.
 */
export const DEFAULT_TOPIC_CONFIGS = Object.freeze({
  [TOPICS.SYSTEM_LIFECYCLE_READY]: Object.freeze({ priority: "high" }),
  [TOPICS.SYSTEM_PLAYER_JOINED]: Object.freeze({ priority: "high" }),
  [TOPICS.SYSTEM_PLAYER_LEFT]: Object.freeze({ priority: "high" }),
  [TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN]: Object.freeze({ priority: "high" }),

  [TOPICS.UI_MENU_OPEN_REQUESTED]: Object.freeze({ priority: "normal" }),

  [TOPICS.PREVIEW_START_REQUESTED]: Object.freeze({
    priority: "low",
    coalesceKey: playerCoalesceKey("preview:start"),
  }),
  [TOPICS.PREVIEW_UPDATED]: Object.freeze({
    priority: "low",
    coalesceKey: playerCoalesceKey("preview:updated"),
  }),
  [TOPICS.PREVIEW_CANCELLED]: Object.freeze({
    priority: "low",
    coalesceKey: playerCoalesceKey("preview:cancelled"),
  }),

  [TOPICS.AREA_CREATE_REQUESTED]: Object.freeze({ priority: "normal" }),
  [TOPICS.AREA_CREATED]: Object.freeze({ priority: "normal" }),
  [TOPICS.AREA_CREATE_REJECTED]: Object.freeze({ priority: "normal" }),
  [TOPICS.AREA_REMOVE_REQUESTED]: Object.freeze({ priority: "normal" }),
  [TOPICS.AREA_REMOVED]: Object.freeze({ priority: "normal" }),
  [TOPICS.AREA_REMOVE_REJECTED]: Object.freeze({ priority: "normal" }),

  [TOPICS.AREA_HIGHLIGHT_REQUESTED]: Object.freeze({
    priority: "low",
    coalesceKey: playerCoalesceKey("highlight"),
  }),

  [TOPICS.MAP_RENDER_REQUESTED]: Object.freeze({
    priority: "low",
    coalesceKey: playerCoalesceKey("map:req"),
  }),
  [TOPICS.MAP_RENDER_COMPLETED]: Object.freeze({
    priority: "low",
    coalesceKey: playerCoalesceKey("map:done"),
  }),

  [TOPICS.ADMIN_POLICY_UPDATE_REQUESTED]: Object.freeze({ priority: "normal" }),
  [TOPICS.ADMIN_POLICY_UPDATED]: Object.freeze({ priority: "normal" }),
  [TOPICS.ADMIN_POLICY_REJECTED]: Object.freeze({ priority: "normal" }),
  [TOPICS.ADMIN_PURGE_ALL_REQUESTED]: Object.freeze({ priority: "high" }),
  [TOPICS.ADMIN_PURGE_ALL_COMPLETED]: Object.freeze({ priority: "high" }),
  [TOPICS.ADMIN_RECONCILE_REQUESTED]: Object.freeze({ priority: "high" }),
  [TOPICS.ADMIN_RECONCILE_COMPLETED]: Object.freeze({ priority: "high" }),
});

/**
 * Register all 24 canonical v1 topics on a Pub/Sub bus instance.
 * @param {{ registerTopic: (topic: string, config?: object) => void }} pubsub
 */
export function registerCanonicalTopics(pubsub) {
  for (const topic of Object.values(TOPICS)) {
    pubsub.registerTopic(topic, DEFAULT_TOPIC_CONFIGS[topic]);
  }
}

/**
 * Determine whether an object is a plain JS object safe to deep-clone and freeze.
 * Native host instances (such as Player or Dimension) are preserved by reference.
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively clone and freeze plain objects and arrays while preserving
 * native class instances intact and guarding against circular references.
 * @param {unknown} value
 * @param {WeakMap<object, object>} [seen]
 * @returns {unknown}
 */
function snapshotAndFreezePayload(value, seen = new WeakMap()) {
  if (value === null || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    if (seen.has(value)) return seen.get(value);
    const out = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out.push(snapshotAndFreezePayload(value[i], seen));
    }
    return Object.freeze(out);
  }

  if (!isPlainObject(value)) {
    return value;
  }

  if (seen.has(value)) return seen.get(value);
  const out = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) {
    Object.defineProperty(out, key, {
      value: snapshotAndFreezePayload(value[key], seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return Object.freeze(out);
}

/**
 * Create an asynchronous topic-based Pub/Sub bus instance.
 * @param {{
 *   maxQueueSize?: number,
 *   maxEventsPerTick?: number,
 *   scheduleTick?: (fn: () => void) => number,
 *   cancelTick?: (handle: number) => void,
 *   getCurrentTick?: () => number,
 *   logger?: { debug?: Function, info?: Function, warn?: Function, error?: Function },
 *   registerCanonical?: boolean
 * }} [options]
 */
export function createPubSub(options = {}) {
  const maxQueueSize =
    typeof options.maxQueueSize === "number" &&
    Number.isInteger(options.maxQueueSize) &&
    options.maxQueueSize >= 1
      ? options.maxQueueSize
      : DEFAULT_MAX_QUEUE_SIZE;

  const maxEventsPerTick =
    typeof options.maxEventsPerTick === "number" &&
    Number.isInteger(options.maxEventsPerTick) &&
    options.maxEventsPerTick >= 1
      ? options.maxEventsPerTick
      : DEFAULT_MAX_EVENTS_PER_TICK;

  const scheduleTick = typeof options.scheduleTick === "function" ? options.scheduleTick : null;
  const cancelTick = typeof options.cancelTick === "function" ? options.cancelTick : null;
  const customGetTick = typeof options.getCurrentTick === "function" ? options.getCurrentTick : null;
  const logger = options.logger ?? null;

  /** @type {Map<string, { priority: 'high'|'normal'|'low', coalesceKey: Function|null, validator: Function|null }>} */
  const topics = new Map();
  /** @type {Map<string, Array<{ id: string, handler: Function, ownerModule: string, priority: number, seq: number, once: boolean, active: boolean }>>} */
  const subscribers = new Map();

  const queues = { high: [], normal: [], low: [] };
  const heads = { high: 0, normal: 0, low: 0 };
  /** @type {Map<string, { id: string, topic: string, priority: 'high'|'normal'|'low', fullCoalesceKey: string|null, envelope: Readonly<object>, dropped: boolean }>} */
  const coalesceIndex = new Map();

  let queuedCount = 0;
  let eventSeq = 0;
  let subSeq = 0;
  let subscriberCount = 0;
  let internalTick = 0;

  let processedTotal = 0;
  let droppedTotal = 0;
  let errorsTotal = 0;
  let coalescedTotal = 0;
  let rejectedTotal = 0;

  let isScheduled = false;
  let scheduledHandle = null;
  let isFlushing = false;

  function resolveTick() {
    if (customGetTick) {
      try {
        const t = customGetTick();
        if (typeof t === "number" && Number.isFinite(t)) return Math.trunc(t);
      } catch {
        // Fall through to internal tick counter.
      }
    }
    return internalTick;
  }

  function compactQueue(tier) {
    const arr = queues[tier];
    const head = heads[tier];
    if (head >= arr.length) {
      queues[tier] = [];
      heads[tier] = 0;
    } else if (head >= QUEUE_COMPACT_THRESHOLD && head * 2 >= arr.length) {
      queues[tier] = arr.slice(head);
      heads[tier] = 0;
    }
  }

  function dequeueFromTier(tier) {
    const arr = queues[tier];
    while (heads[tier] < arr.length) {
      const node = arr[heads[tier]];
      arr[heads[tier]] = undefined;
      heads[tier]++;
      if (!node || node.dropped) {
        continue;
      }
      queuedCount--;
      if (node.fullCoalesceKey && coalesceIndex.get(node.fullCoalesceKey) === node) {
        coalesceIndex.delete(node.fullCoalesceKey);
      }
      compactQueue(tier);
      return node;
    }
    compactQueue(tier);
    return null;
  }

  function evictOldest(tier) {
    const evicted = dequeueFromTier(tier);
    if (!evicted) return false;
    evicted.dropped = true;
    droppedTotal++;
    return true;
  }

  function ensureScheduled() {
    if (isFlushing || isScheduled || queuedCount <= 0 || !scheduleTick) return;
    isScheduled = true;
    scheduledHandle = scheduleTick(onScheduledTick);
  }

  function cancelScheduledIfIdle() {
    if (queuedCount === 0 && isScheduled) {
      const handle = scheduledHandle;
      isScheduled = false;
      scheduledHandle = null;
      if (cancelTick && handle !== null && handle !== undefined) {
        try {
          cancelTick(handle);
        } catch {
          // Ignore timer cancellation errors.
        }
      }
    }
  }

  function onScheduledTick() {
    isScheduled = false;
    scheduledHandle = null;
    flushTick();
    ensureScheduled();
  }

  /**
   * Check whether a topic is already registered on this bus.
   * @param {string} topic
   * @returns {boolean}
   */
  function hasTopic(topic) {
    return typeof topic === "string" && topics.has(topic);
  }

  /**
   * Register a topic with optional priority tier, coalesceKey extractor, and payload validator.
   * Idempotent: re-registering updates configuration without dropping subscribers.
   * @param {string} topic
   * @param {{ priority?: 'high'|'normal'|'low', coalesceKey?: (payload: object) => string, validator?: (payload: object) => boolean }} [topicOptions]
   */
  function registerTopic(topic, topicOptions = {}) {
    if (typeof topic !== "string" || topic.trim().length === 0) {
      throw new TypeError("Topic name must be a non-empty string");
    }
    const opts = topicOptions && typeof topicOptions === "object" ? topicOptions : {};
    const priority = opts.priority === undefined ? "normal" : opts.priority;
    if (!VALID_PRIORITIES.includes(priority)) {
      throw new RangeError(`Invalid topic priority "${String(priority)}"; expected high, normal, or low`);
    }
    if (opts.coalesceKey !== undefined && typeof opts.coalesceKey !== "function") {
      throw new TypeError("coalesceKey must be a function");
    }
    if (opts.validator !== undefined && typeof opts.validator !== "function") {
      throw new TypeError("validator must be a function");
    }

    topics.set(topic, {
      priority,
      coalesceKey: opts.coalesceKey ?? null,
      validator: opts.validator ?? null,
    });
    if (!subscribers.has(topic)) {
      subscribers.set(topic, []);
    }
  }

  /**
   * Unsubscribe a handler by topic and subscription ID (or returned disposer function).
   * @param {string} topic
   * @param {string | (Function & { id?: string })} subscriptionId
   * @returns {boolean}
   */
  function unsubscribe(topic, subscriptionId) {
    const id = typeof subscriptionId === "function" ? subscriptionId.id : subscriptionId;
    if (typeof id !== "string" || !subscribers.has(topic)) {
      return false;
    }
    const list = subscribers.get(topic);
    const idx = list.findIndex((s) => s.id === id && s.active);
    if (idx === -1) return false;
    list[idx].active = false;
    list.splice(idx, 1);
    subscriberCount--;
    return true;
  }

  /**
   * Subscribe to a registered topic.
   * Higher numeric priority executes first; ties preserve registration order.
   * @param {string} topic
   * @param {(envelope: Readonly<object>) => void | Promise<void>} handler
   * @param {{ ownerModule?: string, priority?: number, once?: boolean }} [subOptions]
   * @returns {(() => boolean) & { id: string }}
   */
  function subscribe(topic, handler, subOptions = {}) {
    if (!topics.has(topic)) {
      throw new Error(`Cannot subscribe to unregistered topic: ${String(topic)}`);
    }
    if (typeof handler !== "function") {
      throw new TypeError("Subscriber handler must be a function");
    }

    const opts = subOptions && typeof subOptions === "object" ? subOptions : {};
    const ownerModule =
      typeof opts.ownerModule === "string" && opts.ownerModule.length > 0 ? opts.ownerModule : "anonymous";
    const priority = typeof opts.priority === "number" && Number.isFinite(opts.priority) ? opts.priority : 0;
    const onceFlag = Boolean(opts.once);

    const seq = ++subSeq;
    const id = `sub_${seq}`;
    const entry = {
      id,
      handler,
      ownerModule,
      priority,
      seq,
      once: onceFlag,
      active: true,
    };

    const list = subscribers.get(topic);
    let insertAt = list.length;
    for (let i = 0; i < list.length; i++) {
      if (priority > list[i].priority) {
        insertAt = i;
        break;
      }
    }
    list.splice(insertAt, 0, entry);
    subscriberCount++;

    const disposer = () => unsubscribe(topic, id);
    disposer.id = id;
    return disposer;
  }

  /**
   * Subscribe for a single event delivery, auto-unsubscribing before invoking the handler.
   * @param {string} topic
   * @param {(envelope: Readonly<object>) => void | Promise<void>} handler
   * @param {{ ownerModule?: string, priority?: number }} [subOptions]
   */
  function once(topic, handler, subOptions = {}) {
    const opts = subOptions && typeof subOptions === "object" ? subOptions : {};
    return subscribe(topic, handler, { ...opts, once: true });
  }

  /**
   * Enqueue an event asynchronously for dispatch on a subsequent tick.
   * Never invokes subscribers synchronously.
   * @param {string} topic
   * @param {object} payload
   * @param {{ source?: string, correlationId?: string }} [meta]
   */
  function publish(topic, payload, meta = {}) {
    if (!topics.has(topic)) {
      throw new Error(`Unregistered topic: ${String(topic)}`);
    }

    if (payload === null || typeof payload !== "object") {
      rejectedTotal++;
      logger?.warn?.("core/pubsub", "Rejected non-object payload", { topic });
      return { accepted: false, dropped: false, reason: "invalid_payload" };
    }

    const config = topics.get(topic);
    if (config.validator) {
      let valid = false;
      try {
        valid = Boolean(config.validator(payload));
      } catch (err) {
        valid = false;
        logger?.warn?.("core/pubsub", "Topic validator threw an error", { topic, error: err });
      }
      if (!valid) {
        rejectedTotal++;
        logger?.warn?.("core/pubsub", "Topic payload failed validation", { topic });
        return { accepted: false, dropped: false, reason: "validation_failed" };
      }
    }

    const frozenPayload = snapshotAndFreezePayload(payload);
    const id = `evt_${++eventSeq}`;
    const envelope = Object.freeze({
      id,
      topic,
      payload: frozenPayload,
      meta: Object.freeze({
        source: typeof meta?.source === "string" && meta.source.length > 0 ? meta.source : "unknown",
        correlationId: typeof meta?.correlationId === "string" ? meta.correlationId : "",
        enqueuedTick: resolveTick(),
      }),
    });

    let fullCoalesceKey = null;
    if (config.coalesceKey) {
      try {
        const rawKey = config.coalesceKey(frozenPayload);
        if (typeof rawKey === "string" && rawKey.length > 0) {
          fullCoalesceKey = `${topic}\0${rawKey}`;
        }
      } catch (err) {
        logger?.warn?.("core/pubsub", "Topic coalesceKey threw an error", { topic, error: err });
      }
    }

    if (fullCoalesceKey && coalesceIndex.has(fullCoalesceKey)) {
      const existing = coalesceIndex.get(fullCoalesceKey);
      if (existing && !existing.dropped) {
        existing.id = id;
        existing.envelope = envelope;
        coalescedTotal++;
        ensureScheduled();
        return { accepted: true, coalesced: true, id };
      }
      coalesceIndex.delete(fullCoalesceKey);
    }

    if (queuedCount >= maxQueueSize) {
      if (config.priority === "low") {
        droppedTotal++;
        logger?.warn?.("core/pubsub", "Dropped low-priority event due to full queue", { topic, maxQueueSize });
        return { accepted: false, dropped: true };
      }
      if (config.priority === "normal") {
        if (!evictOldest("low")) {
          droppedTotal++;
          logger?.warn?.("core/pubsub", "Dropped normal-priority event due to full queue", { topic, maxQueueSize });
          return { accepted: false, dropped: true };
        }
      } else {
        if (!evictOldest("low") && !evictOldest("normal")) {
          droppedTotal++;
          logger?.error?.("core/pubsub", "Dropped high-priority event: queue full of high-priority items", {
            topic,
            maxQueueSize,
          });
          return { accepted: false, dropped: true };
        }
      }
    }

    const node = {
      id,
      topic,
      priority: config.priority,
      fullCoalesceKey,
      envelope,
      dropped: false,
    };

    queues[config.priority].push(node);
    queuedCount++;
    if (fullCoalesceKey) {
      coalesceIndex.set(fullCoalesceKey, node);
    }

    ensureScheduled();
    return { accepted: true, id };
  }

  /**
   * Dispatch up to maxEvents queued envelopes in strict priority + FIFO order.
   * Isolates synchronous and asynchronous subscriber errors.
   * @param {number} [maxEvents]
   * @returns {{ processed: number, remaining: number, errors: number }}
   */
  function flushTick(maxEvents) {
    const limit =
      typeof maxEvents === "number" && Number.isInteger(maxEvents) && maxEvents > 0
        ? maxEvents
        : maxEventsPerTick;

    if (!customGetTick) {
      internalTick++;
    }

    let processed = 0;
    let errors = 0;

    const wasFlushing = isFlushing;
    isFlushing = true;
    try {
      while (processed < limit && queuedCount > 0) {
        const node =
          dequeueFromTier("high") ||
          dequeueFromTier("normal") ||
          dequeueFromTier("low");

        if (!node) break;

        const list = subscribers.get(node.topic);
        const snapshot = list ? list.slice() : [];

        for (let i = 0; i < snapshot.length; i++) {
          const sub = snapshot[i];
          if (!sub.active) continue;

          if (sub.once) {
            unsubscribe(node.topic, sub.id);
          }

          try {
            const ret = sub.handler(node.envelope);
            if (ret !== null && ret !== undefined && typeof ret.then === "function") {
              ret.catch((asyncErr) => {
                errorsTotal++;
                logger?.error?.("core/pubsub", "Async subscriber rejected", {
                  topic: node.topic,
                  ownerModule: sub.ownerModule,
                  subscriptionId: sub.id,
                  error: asyncErr,
                });
              });
            }
          } catch (syncErr) {
            errors++;
            errorsTotal++;
            logger?.error?.("core/pubsub", "Subscriber threw synchronous error", {
              topic: node.topic,
              ownerModule: sub.ownerModule,
              subscriptionId: sub.id,
              error: syncErr,
            });
          }
        }

        processed++;
        processedTotal++;
      }
    } finally {
      isFlushing = wasFlushing;
    }

    if (!isFlushing) {
      if (queuedCount === 0) {
        cancelScheduledIfIdle();
      } else {
        ensureScheduled();
      }
    }
    return { processed, remaining: queuedCount, errors };
  }

  /**
   * Return an immutable snapshot of bus metrics.
   */
  function getMetrics() {
    return Object.freeze({
      queued: queuedCount,
      processedTotal,
      droppedTotal,
      errorsTotal,
      coalescedTotal,
      rejectedTotal,
      topicCount: topics.size,
      subscriberCount,
    });
  }

  /**
   * Drain queued events, cancel any scheduled flush tick, and optionally clear subscribers/topics.
   * @param {{ keepSubscribers?: boolean, clearTopics?: boolean }} [clearOptions]
   */
  function clear(clearOptions = {}) {
    const opts = clearOptions && typeof clearOptions === "object" ? clearOptions : {};

    if (isScheduled) {
      const handle = scheduledHandle;
      isScheduled = false;
      scheduledHandle = null;
      if (cancelTick && handle !== null && handle !== undefined) {
        try {
          cancelTick(handle);
        } catch {
          // Ignore cancellation errors.
        }
      }
    }

    queues.high = [];
    queues.normal = [];
    queues.low = [];
    heads.high = 0;
    heads.normal = 0;
    heads.low = 0;
    queuedCount = 0;
    coalesceIndex.clear();

    if (opts.keepSubscribers !== true || opts.clearTopics === true) {
      for (const list of subscribers.values()) {
        for (const sub of list) {
          sub.active = false;
        }
        list.length = 0;
      }
      subscriberCount = 0;
    }

    if (opts.clearTopics === true) {
      topics.clear();
      subscribers.clear();
      subscriberCount = 0;
    }
  }

  const bus = Object.freeze({
    registerTopic,
    hasTopic,
    subscribe,
    once,
    unsubscribe,
    publish,
    flushTick,
    getMetrics,
    clear,
  });

  if (options.registerCanonical === true) {
    registerCanonicalTopics(bus);
  }

  return bus;
}
