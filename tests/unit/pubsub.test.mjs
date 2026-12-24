import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { registerUnitLoader } from "../harness/loader.mjs";
import {
  system,
  tick,
  tickAsync,
  getPendingTimerCount,
  getActiveIntervalCount,
  resetMockWorld,
} from "../harness/mock_mc_server.mjs";

registerUnitLoader();

const {
  TOPICS,
  DEFAULT_TOPIC_CONFIGS,
  registerCanonicalTopics,
  createPubSub,
} = await import("../../packs/BP/scripts/modules/core/pubsub.js");
const { createLogger } = await import("../../packs/BP/scripts/modules/core/logger.js");

const EXPECTED_24_TOPICS = [
  "system.lifecycle.ready",
  "system.player.joined",
  "system.player.left",
  "system.lifecycle.shutdown",
  "ui.menu.open.requested",
  "preview.start.requested",
  "preview.updated",
  "preview.cancelled",
  "area.create.requested",
  "area.created",
  "area.create.rejected",
  "area.remove.requested",
  "area.removed",
  "area.remove.rejected",
  "area.highlight.requested",
  "map.render.requested",
  "map.render.completed",
  "admin.policy.update.requested",
  "admin.policy.updated",
  "admin.policy.rejected",
  "admin.purge_all.requested",
  "admin.purge_all.completed",
  "admin.reconcile.requested",
  "admin.reconcile.completed",
];

describe("core/pubsub", () => {
  beforeEach(() => {
    resetMockWorld();
  });

  it("exports all 24 canonical frozen TOPICS and registers them via registerCanonicalTopics", () => {
    assert.equal(Object.isFrozen(TOPICS), true);
    const values = Object.values(TOPICS);
    assert.equal(values.length, 24);
    for (const topic of EXPECTED_24_TOPICS) {
      assert.ok(values.includes(topic), `Missing canonical topic: ${topic}`);
      assert.ok(DEFAULT_TOPIC_CONFIGS[topic], `Missing default config for: ${topic}`);
    }

    const bus = createPubSub({ registerCanonical: true });
    assert.equal(bus.getMetrics().topicCount, 24);
    for (const topic of EXPECTED_24_TOPICS) {
      assert.equal(bus.hasTopic(topic), true);
    }

    const bus2 = createPubSub();
    assert.equal(bus2.getMetrics().topicCount, 0);
    registerCanonicalTopics(bus2);
    assert.equal(bus2.getMetrics().topicCount, 24);
  });

  it("throws on unregistered topic publish/subscribe and rejects invalid registration args", () => {
    const bus = createPubSub();
    assert.throws(() => bus.publish("unknown.topic", {}), /Unregistered topic/);
    assert.throws(() => bus.subscribe("unknown.topic", () => {}), /unregistered topic/i);
    assert.throws(() => bus.registerTopic(""), TypeError);
    assert.throws(() => bus.registerTopic("a.b", { priority: "urgent" }), RangeError);
    assert.throws(() => bus.registerTopic("a.b", { coalesceKey: "bad" }), TypeError);
    assert.throws(() => bus.registerTopic("a.b", { validator: 123 }), TypeError);

    // Idempotent re-registration preserves subscribers and does not double-count topics
    bus.registerTopic("test.idem", { priority: "normal" });
    let hits = 0;
    bus.subscribe("test.idem", () => {
      hits++;
    });
    bus.registerTopic("test.idem", { priority: "high" });
    assert.equal(bus.getMetrics().topicCount, 1);
    assert.equal(bus.getMetrics().subscriberCount, 1);
    bus.publish("test.idem", { ok: true });
    bus.flushTick();
    assert.equal(hits, 1);
  });

  it("never invokes subscribers synchronously in publish() and delivers frozen envelopes on next tick", () => {
    const bus = createPubSub({
      scheduleTick: (fn) => system.run(fn),
      cancelTick: (id) => system.clearRun(id),
      getCurrentTick: () => system.currentTick,
    });
    bus.registerTopic("area.created", { priority: "normal" });

    class FakeHostPlayer {
      constructor(id) {
        this.id = id;
      }
      ping() {
        return "pong";
      }
    }
    const hostPlayer = new FakeHostPlayer("p_host");
    const received = [];
    bus.subscribe("area.created", (env) => received.push(env), { ownerModule: "test" });

    const originalPayload = { nested: { a: 1 }, list: [1, 2], player: hostPlayer };
    const pubRes = bus.publish("area.created", originalPayload, {
      source: "unit_test",
      correlationId: "corr-42",
    });

    assert.equal(pubRes.accepted, true);
    assert.equal(typeof pubRes.id, "string");
    assert.equal(received.length, 0, "Subscriber must NEVER run synchronously in publish()");

    // Mutate caller's payload before dispatch; snapshot must be isolated
    originalPayload.nested.a = 999;
    originalPayload.list.push(3);

    tick(1);
    assert.equal(received.length, 1);
    const env = received[0];
    assert.equal(Object.isFrozen(env), true);
    assert.equal(Object.isFrozen(env.meta), true);
    assert.equal(Object.isFrozen(env.payload), true);
    assert.equal(Object.isFrozen(env.payload.nested), true);
    assert.equal(Object.isFrozen(env.payload.list), true);
    assert.equal(env.payload.nested.a, 1);
    assert.deepEqual(env.payload.list, [1, 2]);
    // Native class instance preserved intact
    assert.equal(env.payload.player, hostPlayer);
    assert.equal(env.payload.player.ping(), "pong");
    assert.equal(env.meta.source, "unit_test");
    assert.equal(env.meta.correlationId, "corr-42");
    assert.equal(env.meta.enqueuedTick, 0);
  });

  it("dispatches in strict priority tier order (high > normal > low) with FIFO inside each tier", () => {
    const bus = createPubSub();
    bus.registerTopic("t.low", { priority: "low" });
    bus.registerTopic("t.normal", { priority: "normal" });
    bus.registerTopic("t.high", { priority: "high" });

    const order = [];
    for (const t of ["t.low", "t.normal", "t.high"]) {
      bus.subscribe(t, (env) => order.push(env.payload.label));
    }

    bus.publish("t.low", { label: "low1" });
    bus.publish("t.normal", { label: "normal1" });
    bus.publish("t.high", { label: "high1" });
    bus.publish("t.low", { label: "low2" });
    bus.publish("t.normal", { label: "normal2" });
    bus.publish("t.high", { label: "high2" });

    bus.flushTick(32);
    assert.deepEqual(order, ["high1", "high2", "normal1", "normal2", "low1", "low2"]);
  });

  it("orders subscribers by numeric priority (FIFO ties), supports once() / { once: true }, and unsubscribes cleanly", () => {
    const bus = createPubSub();
    bus.registerTopic("evt.order");

    const calls = [];
    const unsubLow = bus.subscribe("evt.order", () => calls.push("low"), { priority: -5 });
    const unsubMed1 = bus.subscribe("evt.order", () => calls.push("med1"), { priority: 0 });
    const unsubHigh = bus.subscribe("evt.order", () => calls.push("high"), { priority: 10 });
    const unsubMed2 = bus.subscribe("evt.order", () => calls.push("med2"), { priority: 0 });
    bus.subscribe("evt.order", () => calls.push("onceOpt"), { priority: 5, once: true });
    bus.once("evt.order", () => calls.push("onceMethod"), { priority: 4 });

    assert.equal(bus.getMetrics().subscriberCount, 6);

    bus.publish("evt.order", {});
    bus.flushTick();
    assert.deepEqual(calls, ["high", "onceOpt", "onceMethod", "med1", "med2", "low"]);
    assert.equal(bus.getMetrics().subscriberCount, 4);

    // Unsubscribe via disposer AND via bus.unsubscribe(topic, id)
    assert.equal(unsubLow(), true);
    assert.equal(unsubLow(), false); // idempotent
    assert.equal(bus.unsubscribe("evt.order", unsubMed1.id), true);
    assert.equal(bus.unsubscribe("evt.order", unsubMed1.id), false);
    assert.equal(bus.getMetrics().subscriberCount, 2);

    calls.length = 0;
    bus.publish("evt.order", {});
    bus.flushTick();
    assert.deepEqual(calls, ["high", "med2"]);

    unsubHigh();
    unsubMed2();
    assert.equal(bus.getMetrics().subscriberCount, 0);
  });

  it("enforces payload validation and rejects non-object payloads without enqueuing", () => {
    const logger = createLogger({ minLevel: "debug" });
    const bus = createPubSub({ logger });
    bus.registerTopic("validated.topic", {
      validator: (p) => typeof p.count === "number" && p.count > 0,
    });

    const r1 = bus.publish("validated.topic", null);
    assert.equal(r1.accepted, false);
    assert.equal(r1.reason, "invalid_payload");

    const r2 = bus.publish("validated.topic", { count: -1 });
    assert.equal(r2.accepted, false);
    assert.equal(r2.reason, "validation_failed");

    bus.registerTopic("throwing.validator", {
      validator: () => {
        throw new Error("boom");
      },
    });
    const r3 = bus.publish("throwing.validator", { a: 1 });
    assert.equal(r3.accepted, false);
    assert.equal(r3.reason, "validation_failed");

    assert.equal(bus.getMetrics().queued, 0);
    assert.equal(bus.getMetrics().rejectedTotal, 3);
  });

  it("enforces per-tick backpressure (maxEventsPerTick: 32) across multiple ticks", () => {
    const bus = createPubSub({ maxEventsPerTick: 32, maxQueueSize: 256 });
    bus.registerTopic("bulk.evt");

    let count = 0;
    bus.subscribe("bulk.evt", () => {
      count++;
    });

    for (let i = 0; i < 80; i++) {
      const res = bus.publish("bulk.evt", { i });
      assert.equal(res.accepted, true);
    }
    assert.equal(bus.getMetrics().queued, 80);

    const t1 = bus.flushTick();
    assert.deepEqual(t1, { processed: 32, remaining: 48, errors: 0 });

    const t2 = bus.flushTick();
    assert.deepEqual(t2, { processed: 32, remaining: 16, errors: 0 });

    const t3 = bus.flushTick();
    assert.deepEqual(t3, { processed: 16, remaining: 0, errors: 0 });

    assert.equal(count, 80);
    assert.equal(bus.getMetrics().processedTotal, 80);
  });

  it("coalesces low-priority visual events before queue-full eviction and drops low -> normal -> high", () => {
    const bus = createPubSub({ maxQueueSize: 4, maxEventsPerTick: 32 });
    bus.registerTopic(TOPICS.MAP_RENDER_REQUESTED, DEFAULT_TOPIC_CONFIGS[TOPICS.MAP_RENDER_REQUESTED]);
    bus.registerTopic("t.normal", { priority: "normal" });
    bus.registerTopic("t.high", { priority: "high" });

    const receivedMaps = [];
    const receivedNormal = [];
    const receivedHigh = [];
    bus.subscribe(TOPICS.MAP_RENDER_REQUESTED, (e) => receivedMaps.push(e.payload.seq));
    bus.subscribe("t.normal", (e) => receivedNormal.push(e.payload.seq));
    bus.subscribe("t.high", (e) => receivedHigh.push(e.payload.seq));

    // Fill queue to 4: 2 low (p1, p2) + 2 normal (n1, n2)
    assert.equal(bus.publish(TOPICS.MAP_RENDER_REQUESTED, { playerId: "p1", seq: 1 }).accepted, true);
    assert.equal(bus.publish(TOPICS.MAP_RENDER_REQUESTED, { playerId: "p2", seq: 10 }).accepted, true);
    assert.equal(bus.publish("t.normal", { seq: 100 }).accepted, true);
    assert.equal(bus.publish("t.normal", { seq: 101 }).accepted, true);
    assert.equal(bus.getMetrics().queued, 4);

    // Coalescing p1 succeeds even when queue is full (replaces payload in-place!)
    const coalRes = bus.publish(TOPICS.MAP_RENDER_REQUESTED, { playerId: "p1", seq: 2 });
    assert.equal(coalRes.accepted, true);
    assert.equal(coalRes.coalesced, true);
    assert.equal(bus.getMetrics().queued, 4);
    assert.equal(bus.getMetrics().coalescedTotal, 1);

    // New low-priority event (p3) at full queue is dropped immediately
    const dropLow = bus.publish(TOPICS.MAP_RENDER_REQUESTED, { playerId: "p3", seq: 30 });
    assert.equal(dropLow.accepted, false);
    assert.equal(dropLow.dropped, true);

    // Normal event evicts oldest low (p1)
    assert.equal(bus.publish("t.normal", { seq: 102 }).accepted, true);
    // High event evicts remaining low (p2)
    assert.equal(bus.publish("t.high", { seq: 200 }).accepted, true);
    // Another high event evicts oldest normal (100)
    assert.equal(bus.publish("t.high", { seq: 201 }).accepted, true);

    assert.equal(bus.getMetrics().queued, 4);
    bus.flushTick(32);

    assert.deepEqual(receivedMaps, []);
    assert.deepEqual(receivedNormal, [101, 102]);
    assert.deepEqual(receivedHigh, [200, 201]);
    assert.equal(bus.getMetrics().droppedTotal, 4);

    // Fill entirely with high priority -> incoming high drops when 100% high
    for (let i = 0; i < 4; i++) {
      assert.equal(bus.publish("t.high", { seq: 300 + i }).accepted, true);
    }
    const dropHigh = bus.publish("t.high", { seq: 999 });
    assert.equal(dropHigh.accepted, false);
    assert.equal(dropHigh.dropped, true);
  });

  it("isolates synchronous and asynchronous subscriber errors without aborting siblings", async () => {
    const logger = createLogger({ minLevel: "debug" });
    const bus = createPubSub({
      logger,
      scheduleTick: (fn) => system.run(fn),
      cancelTick: (id) => system.clearRun(id),
    });
    bus.registerTopic("err.test");

    const seen = [];
    bus.subscribe("err.test", () => {
      throw new Error("sync boom");
    }, { ownerModule: "mod_sync", priority: 10 });

    bus.subscribe("err.test", async () => {
      throw new Error("async boom");
    }, { ownerModule: "mod_async", priority: 5 });

    bus.subscribe("err.test", (env) => {
      seen.push(env.payload.ok);
    }, { ownerModule: "mod_healthy", priority: 0 });

    bus.publish("err.test", { ok: "survived" });
    await tickAsync(1);

    assert.deepEqual(seen, ["survived"]);
    assert.equal(bus.getMetrics().errorsTotal, 2);
    assert.equal(bus.getMetrics().processedTotal, 1);

    const errLogs = logger.getEntries({ level: "error" });
    assert.equal(errLogs.length, 2);
  });

  it("maintains zero idle tick overhead (one-shot system.run on 0->1, stops when drained, clear cancels)", () => {
    let scheduleCalls = 0;
    const bus = createPubSub({
      maxEventsPerTick: 2,
      scheduleTick: (fn) => {
        scheduleCalls++;
        return system.run(fn);
      },
      cancelTick: (id) => system.clearRun(id),
    });
    bus.registerTopic("idle.check");

    let handled = 0;
    bus.subscribe("idle.check", () => {
      handled++;
    });

    // Zero timers/intervals before publish
    assert.equal(getPendingTimerCount(), 0);
    assert.equal(getActiveIntervalCount(), 0);
    assert.equal(scheduleCalls, 0);

    // Publish 5 events -> only ONE one-shot timer scheduled, ZERO intervals
    for (let i = 0; i < 5; i++) {
      bus.publish("idle.check", { i });
    }
    assert.equal(scheduleCalls, 1);
    assert.equal(getPendingTimerCount(), 1);
    assert.equal(getActiveIntervalCount(), 0);

    // Tick 1: processes 2 (3 remaining -> reschedules)
    tick(1);
    assert.equal(handled, 2);
    assert.equal(getPendingTimerCount(), 1);

    // Tick 2: processes 2 (1 remaining -> reschedules)
    tick(1);
    assert.equal(handled, 4);
    assert.equal(getPendingTimerCount(), 1);

    // Tick 3: processes 1 (0 remaining -> stops! zero idle timers)
    tick(1);
    assert.equal(handled, 5);
    assert.equal(getPendingTimerCount(), 0);
    assert.equal(getActiveIntervalCount(), 0);

    // Idle ticks do nothing
    tick(10);
    assert.equal(scheduleCalls, 3);
    assert.equal(getPendingTimerCount(), 0);

    // clear() cancels pending timer & clears queue/subscribers
    bus.publish("idle.check", { i: 99 });
    assert.equal(getPendingTimerCount(), 1);
    bus.clear();
    assert.equal(getPendingTimerCount(), 0);
    assert.equal(bus.getMetrics().queued, 0);
    assert.equal(bus.getMetrics().subscriberCount, 0);
  });

  it("prevents duplicate tick scheduling, exponential fan-out, and idle tick leaks on re-entrant publish", () => {
    // 1. Saturated chained re-entrant publish over 6 ticks must keep pending timers strictly at 1
    let nextHandle = 1;
    const scheduled = new Map();
    const bus = createPubSub({
      maxEventsPerTick: 1,
      scheduleTick: (fn) => {
        const id = nextHandle++;
        scheduled.set(id, fn);
        return id;
      },
      cancelTick: (id) => {
        scheduled.delete(id);
      },
    });
    bus.registerTopic("loop");
    let ticksSeen = 0;
    bus.subscribe("loop", (e) => {
      ticksSeen++;
      if (e.payload.n < 10) {
        bus.publish("loop", { n: e.payload.n + 1 });
      }
    });

    bus.publish("loop", { n: 1 });
    const pendingPerTick = [];
    for (let t = 1; t <= 6; t++) {
      pendingPerTick.push(scheduled.size);
      const batch = [...scheduled.values()];
      scheduled.clear();
      for (const fn of batch) fn();
    }
    assert.deepEqual(pendingPerTick, [1, 1, 1, 1, 1, 1]);
    assert.equal(ticksSeen, 6);
    assert.equal(scheduled.size, 1);

    // clear() cancels the single active timer cleanly (zero leaked handles)
    bus.clear();
    assert.equal(scheduled.size, 0);

    // 2. Re-entrant publish drained within the same tick with cancelTick omitted must NOT schedule an idle tick
    let noCancelScheduleCalls = 0;
    const noCancelCallbacks = [];
    const busNoCancel = createPubSub({
      maxEventsPerTick: 32,
      scheduleTick: (fn) => {
        noCancelScheduleCalls++;
        noCancelCallbacks.push(fn);
        return noCancelScheduleCalls;
      },
    });
    busNoCancel.registerTopic("req");
    busNoCancel.registerTopic("res");
    const gotRes = [];
    busNoCancel.subscribe("req", (e) => {
      busNoCancel.publish("res", { id: e.payload.id });
    });
    busNoCancel.subscribe("res", (e) => {
      gotRes.push(e.payload.id);
    });

    busNoCancel.publish("req", { id: 1 });
    assert.equal(noCancelScheduleCalls, 1);
    const fn = noCancelCallbacks.shift();
    fn();
    assert.deepEqual(gotRes, [1]);
    assert.equal(noCancelScheduleCalls, 1, "Must not schedule a redundant idle tick when queue drained in same flushTick");
    assert.equal(noCancelCallbacks.length, 0);
  });

  it("deactivates subscribers on clear({ keepSubscribers: true, clearTopics: true }) during dispatch", () => {
    const bus = createPubSub();
    bus.registerTopic("t.clear");
    let siblingCalled = false;

    bus.subscribe(
      "t.clear",
      () => {
        bus.clear({ keepSubscribers: true, clearTopics: true });
      },
      { priority: 10 }
    );
    bus.subscribe(
      "t.clear",
      () => {
        siblingCalled = true;
      },
      { priority: 0 }
    );

    bus.publish("t.clear", { ok: true });
    bus.flushTick();
    assert.equal(siblingCalled, false);
    assert.equal(bus.getMetrics().topicCount, 0);
    assert.equal(bus.getMetrics().subscriberCount, 0);
  });

  it("preserves __proto__ payload key as own data property without prototype hijacking or TypeError", () => {
    const bus = createPubSub();
    bus.registerTopic("proto.test");
    const received = [];
    bus.subscribe("proto.test", (e) => received.push(e.payload));

    const payload1 = JSON.parse('{"ok":1,"__proto__":{"isAdmin":true}}');
    const payload2 = JSON.parse('{"__proto__":{"maxGlobalAreas":999},"maxGlobalAreas":8}');

    assert.equal(bus.publish("proto.test", payload1).accepted, true);
    assert.equal(bus.publish("proto.test", payload2).accepted, true);
    bus.flushTick();

    assert.equal(received.length, 2);
    assert.equal(Object.getPrototypeOf(received[0]), Object.prototype);
    assert.equal(received[0].isAdmin, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(received[0], "__proto__"), true);
    assert.ok(Object.keys(received[0]).includes("__proto__"));

    assert.equal(Object.getPrototypeOf(received[1]), Object.prototype);
    assert.equal(received[1].maxGlobalAreas, 8);
    assert.equal(Object.prototype.hasOwnProperty.call(received[1], "__proto__"), true);
  });
});
