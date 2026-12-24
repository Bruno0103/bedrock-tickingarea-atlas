import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { LOG_LEVELS, createLogger } from "../../packs/BP/scripts/modules/core/logger.js";

describe("core/logger", () => {
  it("exports frozen LOG_LEVELS and filters by minLevel & setMinLevel", () => {
    assert.equal(Object.isFrozen(LOG_LEVELS), true);
    assert.deepEqual(LOG_LEVELS, { debug: 10, info: 20, warn: 30, error: 40 });

    let currentTick = 5;
    const logger = createLogger({ minLevel: "info", getCurrentTick: () => currentTick });

    assert.equal(logger.getMinLevel(), "info");
    assert.equal(logger.debug("mod", "ignored debug"), null);
    const infoEntry = logger.info("mod", "hello", { a: 1 });
    assert.equal(infoEntry.level, "info");
    assert.equal(infoEntry.tick, 5);
    assert.equal(infoEntry.module, "mod");
    assert.equal(infoEntry.message, "hello");
    assert.deepEqual(infoEntry.data, { a: 1 });
    assert.equal(Object.isFrozen(infoEntry), true);

    assert.equal(logger.getStats().suppressedTotal, 1);
    assert.equal(logger.getStats().totalLogged, 1);

    logger.setMinLevel("debug");
    assert.equal(logger.getMinLevel(), "debug");
    currentTick = 12;
    const dbgEntry = logger.debug("mod", "visible debug");
    assert.equal(dbgEntry.level, "debug");
    assert.equal(dbgEntry.tick, 12);

    assert.throws(() => logger.setMinLevel("verbose"), RangeError);
  });

  it("enforces bounded ring buffer ceiling (O(1) eviction, zero unbounded growth after 5,000 logs)", () => {
    const logger = createLogger({ maxEntries: 50, minLevel: "debug" });

    for (let i = 1; i <= 5000; i++) {
      logger.info("stress", `msg-${i}`, { idx: i });
    }

    const entries = logger.getEntries();
    assert.equal(entries.length, 50);
    assert.equal(entries[0].message, "msg-4951");
    assert.equal(entries[49].message, "msg-5000");

    const stats = logger.getStats();
    assert.equal(stats.size, 50);
    assert.equal(stats.capacity, 50);
    assert.equal(stats.totalLogged, 5000);
    assert.equal(stats.evictedTotal, 4950);
    assert.equal(stats.countsByLevel.info, 5000);
  });

  it("safely serializes Errors, circular objects, deep nesting, huge strings, BigInt, Map/Set, and throwing getters", () => {
    const logger = createLogger({ minLevel: "debug" });

    // Error preservation
    const err = new Error("disk full");
    err.code = "ENOSPC";
    const e1 = logger.error("io", "write failed", err);
    assert.equal(e1.data.name, "Error");
    assert.equal(e1.data.message, "disk full");
    assert.equal(e1.data.code, "ENOSPC");
    assert.equal(typeof e1.data.stack, "string");

    // Circular object + shared non-circular sibling
    const shared = { tag: "shared" };
    const cyclic = { a: shared, b: shared };
    cyclic.self = cyclic;
    const e2 = logger.info("mem", "cyclic", cyclic);
    assert.deepEqual(e2.data.a, { tag: "shared" });
    assert.deepEqual(e2.data.b, { tag: "shared" });
    assert.equal(e2.data.self, "[Circular]");

    // Deep nesting capped at depth 4
    const deep = { l1: { l2: { l3: { l4: { l5: "too deep" } } } } };
    const e3 = logger.info("mem", "deep", deep);
    assert.equal(e3.data.l1.l2.l3.l4, "[MaxDepth]");

    // Oversized strings, BigInt, Symbol, Function, Infinity, NaN, Set, Map, huge arrays/objects
    const hugeObj = {};
    for (let i = 0; i < 40; i++) hugeObj[`k${i}`] = i;
    const hugeArr = Array.from({ length: 40 }, (_, i) => i);
    const throwingObj = {};
    Object.defineProperty(throwingObj, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter exploded");
      },
    });

    const e4 = logger.warn("edge", "A".repeat(1000), {
      str: "B".repeat(500),
      big: 9007199254740993n,
      sym: Symbol("s"),
      fn: () => {},
      inf: Infinity,
      nan: NaN,
      set: new Set([1, 2, 3]),
      map: new Map([["x", 10]]),
      arr: hugeArr,
      obj: hugeObj,
      bad: throwingObj,
    });

    assert.equal(e4.message.length, 512);
    assert.equal(e4.message.endsWith("..."), true);
    assert.equal(e4.data.str.length, 256);
    assert.equal(e4.data.big, "9007199254740993");
    assert.equal(e4.data.fn, "[Function]");
    assert.equal(e4.data.inf, "Infinity");
    assert.equal(e4.data.nan, "NaN");
    assert.deepEqual(e4.data.set, [1, 2, 3]);
    assert.deepEqual(e4.data.map, { x: 10 });
    assert.equal(e4.data.arr.length, 25);
    assert.equal(e4.data.arr[24], "[+16 more]");
    assert.equal(e4.data.obj._truncatedKeys, 16);
    assert.equal(e4.data.bad.boom, "[ThrownGetter]");
  });

  it("filters getEntries by level, minLevel, module, sinceTick, and limit chronologically", () => {
    let tickNow = 0;
    const logger = createLogger({ minLevel: "debug", getCurrentTick: () => tickNow });

    tickNow = 1;
    logger.debug("core/pubsub", "d1");
    tickNow = 2;
    logger.info("core/state", "i1");
    tickNow = 5;
    logger.warn("core/pubsub", "w1");
    tickNow = 10;
    logger.error("engine/adapter", "e1");
    tickNow = 15;
    logger.warn("core/pubsub", "w2");
    tickNow = 20;
    logger.error("core/pubsub", "e2");

    assert.deepEqual(
      logger.getEntries({ module: "core/pubsub" }).map((e) => e.message),
      ["d1", "w1", "w2", "e2"]
    );
    assert.deepEqual(
      logger.getEntries({ minLevel: "warn", sinceTick: 10 }).map((e) => e.message),
      ["e1", "w2", "e2"]
    );
    assert.deepEqual(
      logger.getEntries({ level: "warn", limit: 1 }).map((e) => e.message),
      ["w2"]
    );
    assert.deepEqual(logger.getEntries({ limit: 0 }), []);
  });

  it("isolates throwing sinks, supports clear(), and captures safe getDiagnosticsSnapshot", () => {
    const sinkSeen = [];
    const logger = createLogger({
      maxEntries: 10,
      minLevel: "debug",
      sink: (entry) => {
        sinkSeen.push(entry.seq);
        throw new Error("sink error");
      },
    });

    logger.warn("m1", "warn-1");
    logger.error("m2", "err-1");
    assert.equal(sinkSeen.length, 2);

    const snap = logger.getDiagnosticsSnapshot({
      pubsub: { getMetrics: () => ({ queued: 0, processedTotal: 5 }) },
      stateStore: {
        getServerStats: () => {
          throw new Error("store unavailable");
        },
      },
      mapRenderer: { getCacheStats: () => ({ entries: 12, maxEntries: 256 }) },
      demarcation: { getActiveSessionCount: () => 2 },
    });

    assert.equal(Object.isFrozen(snap), true);
    assert.equal(snap.logger.totalLogged, 2);
    assert.equal(snap.recentErrors.length, 1);
    assert.equal(snap.recentWarnings.length, 1);
    assert.deepEqual(snap.pubsub, { queued: 0, processedTotal: 5 });
    assert.equal(snap.state, null); // throwing collaborator safely isolated
    assert.deepEqual(snap.mapCache, { entries: 12, maxEntries: 256 });
    assert.equal(snap.activeDemarcationSessions, 2);

    logger.clear();
    assert.equal(logger.getEntries().length, 0);
    assert.equal(logger.getStats().size, 0);
    assert.equal(logger.getStats().totalLogged, 0);
    assert.equal(logger.getStats().evictedTotal, 0);
    assert.equal(logger.getStats().countsByLevel.error, 0);
  });

  it("hardens safeSerialize against null-proto Map keys, throwing Array/Error getters, huge Error.code, and __proto__ keys", () => {
    const logger = createLogger({ minLevel: "debug" });

    // 1. Map with Object.create(null) key and oversized Map/Set
    const trickyMap = new Map([[Object.create(null), 1]]);
    for (let i = 0; i < 40; i++) trickyMap.set(`k${i}`, i);
    const eMap = logger.info("m", "map", trickyMap);
    assert.equal(eMap.data["[UnstringifiableKey]"], 1);
    assert.equal(eMap.data._truncatedKeys, 17);

    const bigSet = new Set(Array.from({ length: 40 }, (_, i) => i));
    const eSet = logger.info("m", "set", bigSet);
    assert.equal(eSet.data.length, 25);
    assert.equal(eSet.data[24], "[+16 more]");

    // 2. Array with throwing element getter
    const badArr = [1];
    Object.defineProperty(badArr, 1, {
      enumerable: true,
      get() {
        throw new Error("array getter boom");
      },
    });
    const eArr = logger.info("m", "arr", badArr);
    assert.deepEqual(eArr.data, [1, "[ThrownGetter]"]);

    // 3. Error with throwing getters + 50KB .code truncation
    const throwingErr = new Error("ignored");
    Object.defineProperty(throwingErr, "message", {
      get() {
        throw new Error("msg getter boom");
      },
    });
    Object.defineProperty(throwingErr, "code", {
      get() {
        throw new Error("code getter boom");
      },
    });
    const eThrowErr = logger.error("m", "throwing-err", throwingErr);
    assert.equal(eThrowErr.data.message, "[ThrownGetter]");
    assert.equal(eThrowErr.data.code, "[ThrownGetter]");

    const hugeCodeErr = new Error("fail");
    hugeCodeErr.code = "C".repeat(50000);
    const eHugeCode = logger.error("m", "huge-code", hugeCodeErr);
    assert.equal(eHugeCode.data.code.length, 64);
    assert.equal(eHugeCode.data.code.endsWith("..."), true);

    // 4. __proto__ key in logged plain object does NOT hijack prototype
    const protoObj = JSON.parse('{"ok":1,"__proto__":{"polluted":true}}');
    const eProto = logger.info("m", "proto", protoObj);
    assert.equal(Object.getPrototypeOf(eProto.data), Object.prototype);
    assert.equal(eProto.data.polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(eProto.data, "__proto__"), true);
  });
});
