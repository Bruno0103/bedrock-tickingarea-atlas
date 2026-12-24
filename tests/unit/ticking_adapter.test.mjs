import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { registerUnitLoader } from "../harness/loader.mjs";
import {
  world,
  system,
  PlayerPermissionLevel,
  CommandError,
  createMockPlayer,
  tick,
  getCommandLog,
  clearCommandLog,
  setCommandInterceptor,
  setThrowOnEmptyList,
  injectEngineTickingArea,
  deleteEngineTickingArea,
  listEngineTickingAreas,
  resetMockWorld,
} from "../harness/mock_mc_server.mjs";

registerUnitLoader();

const { createPubSub, TOPICS } = await import("../../packs/BP/scripts/modules/core/pubsub.js");
const { createStateStore } = await import("../../packs/BP/scripts/modules/core/state_store.js");
const { createLogger } = await import("../../packs/BP/scripts/modules/core/logger.js");
const { normalizeRectBounds, circleToChunkBounds } = await import("../../packs/BP/scripts/modules/core/geometry.js");
const { createQuotaGuard } = await import("../../packs/BP/scripts/modules/engine/quota_guard.js");
const { createTickingAdapter } = await import("../../packs/BP/scripts/modules/engine/ticking_adapter.js");

describe("engine/ticking_adapter", () => {
  let logger;
  let pubsub;
  let stateStore;
  let quotaGuard;
  let adapter;

  beforeEach(() => {
    resetMockWorld();
    logger = createLogger({ minLevel: "debug" });
    pubsub = createPubSub({
      registerCanonical: true,
      logger,
      scheduleTick: (fn) => system.run(fn),
      cancelTick: (id) => system.clearRun(id),
    });
    stateStore = createStateStore({ world, pubsub, logger });
    stateStore.hydrate();
    quotaGuard = createQuotaGuard({ stateStore, pubsub, logger });
    adapter = createTickingAdapter({ world, stateStore, quotaGuard, pubsub, logger });
  });

  it("emits exact Bedrock 26.70 /tickingarea add rect & circle syntax with ZERO leading slash", () => {
    const rectBounds = normalizeRectBounds({ x: -32, z: -48 }, { x: -1, z: -17 });
    const r1 = adapter.addTickingArea({
      dimensionId: "minecraft:overworld",
      shape: "rect",
      cmdName: "ta_rect1",
      bounds: rectBounds,
      preload: false,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.command, "tickingarea add -32 0 -48 -1 0 -17 ta_rect1");

    const r2 = adapter.addTickingArea({
      dimensionId: "minecraft:nether",
      shape: "rect",
      cmdName: "ta_rect_pre",
      bounds: normalizeRectBounds({ x: -0, z: -0 }, { x: 15, z: 15 }),
      preload: true,
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.command, "tickingarea add 0 0 0 15 0 15 ta_rect_pre true");

    const c1 = adapter.addTickingArea({
      dimensionId: "minecraft:the_end",
      shape: "circle",
      cmdName: "ta_circ1",
      center: { x: -100.7, z: 50.2 },
      radius: 1,
      bounds: circleToChunkBounds({ x: -100.7, z: 50.2 }, 1),
      preload: false,
    });
    assert.equal(c1.ok, true);
    assert.equal(c1.command, "tickingarea add circle -101 0 50 1 ta_circ1");

    const c2 = adapter.addTickingArea({
      dimensionId: "minecraft:overworld",
      shape: "circle",
      cmdName: "ta_circ_pre",
      center: { x: 64, z: 64 },
      radius: 0,
      bounds: circleToChunkBounds({ x: 64, z: 64 }, 0),
      preload: true,
    });
    assert.equal(c2.ok, true);
    assert.equal(c2.command, "tickingarea add circle 64 0 64 0 ta_circ_pre true");

    // Verify EVERY logged command starts with "tickingarea " (never "/")
    const log = getCommandLog();
    assert.equal(log.length, 4);
    for (const entry of log) {
      assert.ok(entry.command.startsWith("tickingarea "), `Bad command: ${entry.command}`);
      assert.equal(entry.command.startsWith("/"), false);
    }

    assert.equal(adapter.queryGlobalEngineCount(), 4);
  });

  it("blocks malicious cmdNames, bad dimensions, and invalid shapes BEFORE touching runCommand", () => {
    clearCommandLog();

    const badPayloads = [
      { dimensionId: "minecraft:overworld", shape: "rect", cmdName: "bad; say hi", bounds: normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 }) },
      { dimensionId: "minecraft:overworld", shape: "rect", cmdName: "a\nb", bounds: normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 }) },
      { dimensionId: "minecraft:overworld", shape: "rect", cmdName: "/kill", bounds: normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 }) },
      { dimensionId: "minecraft:fake_dim", shape: "rect", cmdName: "ta_ok", bounds: normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 }) },
      { dimensionId: "minecraft:overworld", shape: "triangle", cmdName: "ta_ok" },
    ];

    for (const bad of badPayloads) {
      const res = adapter.addTickingArea(bad);
      assert.equal(res.ok, false);
    }

    assert.equal(adapter.removeTickingArea("minecraft:overworld", "../evil").ok, false);
    assert.equal(adapter.probeAreaExists("minecraft:overworld", "evil;cmd"), false);
    assert.equal(getCommandLog().length, 0, "Defense-in-depth must reject before calling runCommand");
  });

  it("supports removeTickingArea, removeAllInDimension, non-mutating probeAreaExists, and queryGlobalEngineCount", () => {
    const b = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });
    adapter.addTickingArea({ dimensionId: "minecraft:overworld", shape: "rect", cmdName: "ta_ow1", bounds: b, preload: false });
    adapter.addTickingArea({ dimensionId: "minecraft:nether", shape: "rect", cmdName: "ta_n1", bounds: b, preload: true });
    adapter.addTickingArea({ dimensionId: "minecraft:nether", shape: "rect", cmdName: "ta_n2", bounds: b, preload: false });

    // Non-mutating probe: checks exact "tickingarea preload <cmdName>" (no boolean) and preserves preload flag
    clearCommandLog();
    assert.equal(adapter.probeAreaExists("minecraft:overworld", "ta_ow1"), true);
    assert.equal(adapter.probeAreaExists("minecraft:nether", "ta_n1"), true);
    assert.equal(adapter.probeAreaExists("minecraft:overworld", "ta_n1"), false); // wrong dimension
    assert.equal(adapter.probeAreaExists("minecraft:overworld", "ta_missing"), false);

    const probeCmds = getCommandLog().map((e) => e.command);
    assert.deepEqual(probeCmds, [
      "tickingarea preload ta_ow1",
      "tickingarea preload ta_n1",
      "tickingarea preload ta_n1",
      "tickingarea preload ta_missing",
    ]);
    // Verify preload flags were NOT mutated by probe
    const owArea = listEngineTickingAreas("minecraft:overworld")[0];
    const n1Area = listEngineTickingAreas("minecraft:nether").find((a) => a.name === "ta_n1");
    assert.equal(owArea.preload, false);
    assert.equal(n1Area.preload, true);

    // removeAllInDimension only clears target dimension
    const remNether = adapter.removeAllInDimension("minecraft:nether");
    assert.equal(remNether.ok, true);
    assert.equal(remNether.successCount, 2);
    assert.equal(adapter.queryGlobalEngineCount(), 1);
    assert.equal(adapter.probeAreaExists("minecraft:overworld", "ta_ow1"), true);

    // Empty dimension removeAllInDimension fails cleanly without throwing
    const remEmpty = adapter.removeAllInDimension("minecraft:nether");
    assert.equal(remEmpty.ok, false);

    // Remove last area and verify queryGlobalEngineCount returns 0 even with throwOnEmptyList
    assert.equal(adapter.removeTickingArea("minecraft:overworld", "ta_ow1").ok, true);
    assert.equal(adapter.removeTickingArea("minecraft:overworld", "ta_ow1").ok, false);
    setThrowOnEmptyList(true);
    assert.equal(adapter.queryGlobalEngineCount(), 0);
  });

  it("reconciles drift: prunes orphans deleted externally and counts unmanaged external areas", () => {
    const b = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });
    const records = [
      { id: "a1", cmdName: "ta_a1", displayName: "A1", ownerId: "p1", ownerName: "P1", dimensionId: "minecraft:overworld", shape: "rect", bounds: b, preset: "work", preload: false, createdAt: 1 },
      { id: "a2", cmdName: "ta_a2", displayName: "A2", ownerId: "p1", ownerName: "P1", dimensionId: "minecraft:nether", shape: "rect", bounds: b, preset: "work", preload: false, createdAt: 2 },
      { id: "a3", cmdName: "ta_a3", displayName: "A3", ownerId: "p2", ownerName: "P2", dimensionId: "minecraft:the_end", shape: "rect", bounds: b, preset: "work", preload: false, createdAt: 3 },
    ];

    for (const r of records) {
      assert.equal(adapter.addTickingArea(r).ok, true);
      stateStore.upsertArea(r);
    }

    // External console drift: delete a2 from engine, add 2 unmanaged areas
    deleteEngineTickingArea("minecraft:nether", "ta_a2");
    injectEngineTickingArea("minecraft:overworld", { name: "console_farm_1" });
    injectEngineTickingArea("minecraft:nether", { name: "console_farm_2" });

    const report = adapter.reconcile();
    assert.deepEqual(report, {
      verified: 2,
      prunedOrphans: ["a2"],
      unmanagedEngineAreas: 2,
      engineTotalCount: 4,
    });

    assert.equal(stateStore.getArea("a2"), undefined);
    assert.ok(stateStore.getArea("a1"));
    assert.ok(stateStore.getArea("a3"));
    // Unmanaged areas are NOT deleted
    assert.equal(listEngineTickingAreas().length, 4);
  });

  it("orchestrates Pub/Sub area.create.requested including rollback if stateStore.upsertArea throws", () => {
    const p1 = createMockPlayer({ id: "p1", name: "Alice" });
    const created = [];
    const rejected = [];
    pubsub.subscribe(TOPICS.AREA_CREATED, (e) => created.push(e));
    pubsub.subscribe(TOPICS.AREA_CREATE_REJECTED, (e) => rejected.push(e));

    // Happy path create
    pubsub.publish(
      TOPICS.AREA_CREATE_REQUESTED,
      {
        player: p1,
        draft: {
          dimensionId: "minecraft:overworld",
          shape: "rect",
          from: { x: 0, z: 0 },
          to: { x: 31, z: 31 },
          displayName: "Iron Farm",
          preset: "afk_farm",
          preload: false,
        },
      },
      { source: "ui", correlationId: "c-1" }
    );
    tick(2);

    assert.equal(created.length, 1);
    const saved = created[0].payload.area;
    assert.equal(saved.displayName, "Iron Farm");
    assert.equal(saved.bounds.chunkCount, 4);
    assert.equal(stateStore.listAreas().length, 1);
    assert.equal(adapter.probeAreaExists("minecraft:overworld", saved.cmdName), true);

    // Quota failure -> rejected, zero new engine side effects
    pubsub.publish(
      TOPICS.AREA_CREATE_REQUESTED,
      {
        player: p1,
        draft: {
          dimensionId: "minecraft:overworld",
          shape: "circle",
          center: { x: 100, z: 100 },
          radius: 2, // > maxCircleRadius (1)
        },
      },
      { source: "ui", correlationId: "c-2" }
    );
    tick(2);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].payload.code, "CIRCLE_RADIUS_EXCEEDED");
    assert.equal(adapter.queryGlobalEngineCount(), 1);

    // Engine failure -> rejected, store untouched
    setCommandInterceptor(() => {
      throw new CommandError("Simulated engine failure");
    });
    pubsub.publish(
      TOPICS.AREA_CREATE_REQUESTED,
      {
        player: p1,
        draft: {
          dimensionId: "minecraft:overworld",
          shape: "rect",
          from: { x: 160, z: 160 },
          to: { x: 175, z: 175 },
        },
      },
      { source: "ui", correlationId: "c-3" }
    );
    tick(2);
    setCommandInterceptor(null);
    assert.equal(rejected.length, 2);
    assert.equal(rejected[1].payload.code, "ENGINE_COMMAND_FAILED");
    assert.equal(stateStore.listAreas().length, 1);

    // Rollback test: if stateStore.upsertArea throws after addTickingArea succeeded,
    // adapter MUST immediately execute removeTickingArea so zero orphan RAM leaks exist!
    const failingStore = {
      ...stateStore,
      upsertArea() {
        throw new RangeError("Simulated DP write failure");
      },
    };
    adapter.dispose();
    adapter = createTickingAdapter({
      world,
      stateStore: failingStore,
      quotaGuard,
      pubsub,
      logger,
    });

    pubsub.publish(
      TOPICS.AREA_CREATE_REQUESTED,
      {
        player: p1,
        draft: {
          dimensionId: "minecraft:overworld",
          shape: "rect",
          from: { x: 320, z: 320 },
          to: { x: 335, z: 335 },
          cmdName: "ta_rollback_me",
        },
      },
      { source: "ui", correlationId: "c-rollback" }
    );
    tick(2);

    assert.equal(rejected.length, 3);
    assert.equal(rejected[2].payload.code, "STATE_PERSISTENCE_FAILED");
    assert.equal(
      adapter.probeAreaExists("minecraft:overworld", "ta_rollback_me"),
      false,
      "Engine ticking area MUST be rolled back when state persistence fails"
    );
    assert.equal(adapter.queryGlobalEngineCount(), 1);
  });

  it("orchestrates Pub/Sub area.remove.requested (owner, admin override, non-owner reject, external orphan cleanup)", () => {
    const p1 = createMockPlayer({ id: "p1", name: "Alice" });
    const p2 = createMockPlayer({ id: "p2", name: "Bob" });
    const admin = createMockPlayer({
      id: "admin",
      playerPermissionLevel: PlayerPermissionLevel.Operator,
    });

    const removed = [];
    const removeRejected = [];
    pubsub.subscribe(TOPICS.AREA_REMOVED, (e) => removed.push(e));
    pubsub.subscribe(TOPICS.AREA_REMOVE_REJECTED, (e) => removeRejected.push(e));

    // Create two areas owned by p1
    const b1 = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });
    const b2 = normalizeRectBounds({ x: 64, z: 64 }, { x: 79, z: 79 });
    const rec1 = { id: "r1", cmdName: "ta_r1", displayName: "R1", ownerId: "p1", ownerName: "Alice", dimensionId: "minecraft:overworld", shape: "rect", bounds: b1, preset: "work", preload: false, createdAt: 1 };
    const rec2 = { id: "r2", cmdName: "ta_r2", displayName: "R2", ownerId: "p1", ownerName: "Alice", dimensionId: "minecraft:nether", shape: "rect", bounds: b2, preset: "work", preload: false, createdAt: 2 };
    adapter.addTickingArea(rec1);
    stateStore.upsertArea(rec1);
    adapter.addTickingArea(rec2);
    stateStore.upsertArea(rec2);

    // Non-owner rejected
    pubsub.publish(TOPICS.AREA_REMOVE_REQUESTED, { player: p2, areaId: "r1" }, { source: "ui" });
    tick(2);
    assert.equal(removeRejected.length, 1);
    assert.equal(removeRejected[0].payload.code, "FORBIDDEN_NOT_OWNER");
    assert.ok(stateStore.getArea("r1"));

    // Admin override succeeds
    pubsub.publish(TOPICS.AREA_REMOVE_REQUESTED, { player: admin, areaId: "r1" }, { source: "ui" });
    tick(2);
    assert.equal(removed.length, 1);
    assert.equal(removed[0].payload.isAdminOverride, true);
    assert.equal(stateStore.getArea("r1"), undefined);
    assert.equal(adapter.probeAreaExists("minecraft:overworld", "ta_r1"), false);

    // External deletion before owner removes r2 -> orphan cleaned gracefully with wasAlreadyMissingInEngine
    deleteEngineTickingArea("minecraft:nether", "ta_r2");
    pubsub.publish(TOPICS.AREA_REMOVE_REQUESTED, { player: p1, areaId: "r2" }, { source: "ui" });
    tick(2);
    assert.equal(removed.length, 2);
    assert.equal(removed[1].payload.wasAlreadyMissingInEngine, true);
    assert.equal(stateStore.getArea("r2"), undefined);
  });

  it("enforces strict Admin RBAC on admin.purge_all.requested and admin.reconcile.requested", () => {
    const member = createMockPlayer({ id: "m1" });
    const admin = createMockPlayer({
      id: "admin",
      playerPermissionLevel: PlayerPermissionLevel.Operator,
    });

    const b = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });
    const recOw = { id: "ow1", cmdName: "ta_ow1", displayName: "OW", ownerId: "m1", ownerName: "M1", dimensionId: "minecraft:overworld", shape: "rect", bounds: b, preset: "work", preload: false, createdAt: 1 };
    const recNe = { id: "ne1", cmdName: "ta_ne1", displayName: "NE", ownerId: "m1", ownerName: "M1", dimensionId: "minecraft:nether", shape: "rect", bounds: b, preset: "work", preload: false, createdAt: 2 };
    adapter.addTickingArea(recOw);
    stateStore.upsertArea(recOw);
    adapter.addTickingArea(recNe);
    stateStore.upsertArea(recNe);

    const purgeEvents = [];
    const reconcileEvents = [];
    pubsub.subscribe(TOPICS.ADMIN_PURGE_ALL_COMPLETED, (e) => purgeEvents.push(e));
    pubsub.subscribe(TOPICS.ADMIN_RECONCILE_COMPLETED, (e) => reconcileEvents.push(e));

    // 1. Non-admin reconcile blocked (even if spoofing systemInternal: true from non-system source!)
    clearCommandLog();
    pubsub.publish(
      TOPICS.ADMIN_RECONCILE_REQUESTED,
      { player: member, systemInternal: true },
      { source: "ui/player_ui" }
    );
    tick(2);
    assert.equal(reconcileEvents.length, 1);
    assert.equal(reconcileEvents[0].payload.ok, false);
    assert.equal(reconcileEvents[0].payload.code, "FORBIDDEN_ADMIN_ONLY");
    assert.equal(getCommandLog().length, 0);

    // 2. Trusted systemInternal reconcile from source === "system" allowed
    pubsub.publish(
      TOPICS.ADMIN_RECONCILE_REQUESTED,
      { systemInternal: true },
      { source: "system" }
    );
    tick(2);
    assert.equal(reconcileEvents.length, 2);
    assert.equal(reconcileEvents[1].payload.ok, true);
    assert.equal(reconcileEvents[1].payload.verified, 2);

    // 3. Admin reconcile allowed
    pubsub.publish(TOPICS.ADMIN_RECONCILE_REQUESTED, { player: admin }, { source: "ui/admin_ui" });
    tick(2);
    assert.equal(reconcileEvents.length, 3);
    assert.equal(reconcileEvents[2].payload.ok, true);

    // 4. Non-admin purge_all executes ZERO commands and preserves store
    clearCommandLog();
    pubsub.publish(
      TOPICS.ADMIN_PURGE_ALL_REQUESTED,
      { player: member, confirmed: true },
      { source: "ui" }
    );
    tick(2);
    assert.equal(purgeEvents.length, 1);
    assert.equal(purgeEvents[0].payload.ok, false);
    assert.equal(purgeEvents[0].payload.code, "FORBIDDEN_ADMIN_ONLY");
    assert.equal(getCommandLog().length, 0);
    assert.equal(stateStore.listAreas().length, 2);

    // 5. Unconfirmed admin purge_all rejected with 0 commands
    pubsub.publish(
      TOPICS.ADMIN_PURGE_ALL_REQUESTED,
      { player: admin, confirmed: false },
      { source: "ui" }
    );
    tick(2);
    assert.equal(purgeEvents.length, 2);
    assert.equal(purgeEvents[1].payload.ok, false);
    assert.equal(purgeEvents[1].payload.code, "PURGE_NOT_CONFIRMED");
    assert.equal(getCommandLog().length, 0);

    // 6. Confirmed admin purge_all clears all 3 dimensions (tolerating empty End) + clears store
    pubsub.publish(
      TOPICS.ADMIN_PURGE_ALL_REQUESTED,
      { player: admin, confirmed: true },
      { source: "ui" }
    );
    tick(2);
    assert.equal(purgeEvents.length, 3);
    assert.equal(purgeEvents[2].payload.ok, true);
    assert.equal(purgeEvents[2].payload.removedStoreCount, 2);
    assert.equal(purgeEvents[2].payload.removedEngineCount, 2);
    assert.equal(stateStore.listAreas().length, 0);
    assert.equal(adapter.queryGlobalEngineCount(), 0);

    adapter.dispose();
  });

  it("rejects explicit corrupt circle center without falling back to bounds, normalizes -0 radius, and aligns removal event payloads", () => {
    // 1. Direct addTickingArea(circle) with explicit corrupt center + valid bounds MUST reject with 0 runCommand calls
    clearCommandLog();
    const corruptCenterRes = adapter.addTickingArea({
      dimensionId: "minecraft:overworld",
      cmdName: "ta_nan_circ",
      shape: "circle",
      center: { x: NaN, z: 0 },
      bounds: { minCx: 0, maxCx: 0, minCz: 0, maxCz: 0 },
      radius: 1,
    });
    assert.equal(corruptCenterRes.ok, false);
    assert.equal(corruptCenterRes.error, "INVALID_COORDINATES");
    assert.equal(getCommandLog().length, 0);

    const corruptCenterBlockRes = adapter.addTickingArea({
      dimensionId: "minecraft:overworld",
      cmdName: "ta_nan_cb",
      shape: "circle",
      centerBlockX: Infinity,
      centerBlockZ: 0,
      bounds: { minCx: 0, maxCx: 0, minCz: 0, maxCz: 0 },
      radius: 1,
    });
    assert.equal(corruptCenterBlockRes.ok, false);
    assert.equal(corruptCenterBlockRes.error, "INVALID_COORDINATES");
    assert.equal(getCommandLog().length, 0);

    // 2. Circle creation with -0 radius normalizes to +0 in stored AreaRecord
    const p1 = createMockPlayer({ id: "p1", name: "Alice" });
    const p2 = createMockPlayer({ id: "p2", name: "Bob" });
    const created = [];
    const removed = [];
    const removeRejected = [];
    pubsub.subscribe(TOPICS.AREA_CREATED, (e) => created.push(e));
    pubsub.subscribe(TOPICS.AREA_REMOVED, (e) => removed.push(e));
    pubsub.subscribe(TOPICS.AREA_REMOVE_REJECTED, (e) => removeRejected.push(e));

    pubsub.publish(TOPICS.AREA_CREATE_REQUESTED, {
      player: p1,
      draft: {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: -0, z: -0 },
        radius: -0,
      },
    });
    tick(2);

    assert.equal(created.length, 1);
    const area = created[0].payload.area;
    assert.equal(Object.is(area.radius, 0), true, "Circle radius -0 must be normalized to +0");
    assert.equal(Object.is(area.center.x, 0), true);
    assert.equal(Object.is(area.center.z, 0), true);

    // 3. area.remove.rejected emits explicit details: null on validation errors
    pubsub.publish(TOPICS.AREA_REMOVE_REQUESTED, { player: p2, areaId: area.id });
    pubsub.publish(TOPICS.AREA_REMOVE_REQUESTED, { player: p1, areaId: "nonexistent_id" });
    tick(2);

    assert.equal(removeRejected.length, 2);
    assert.equal(removeRejected[0].payload.code, "FORBIDDEN_NOT_OWNER");
    assert.equal(Object.prototype.hasOwnProperty.call(removeRejected[0].payload, "details"), true);
    assert.equal(removeRejected[0].payload.details, null);
    assert.equal(removeRejected[1].payload.code, "AREA_NOT_FOUND");
    assert.equal(Object.prototype.hasOwnProperty.call(removeRejected[1].payload, "details"), true);
    assert.equal(removeRejected[1].payload.details, null);

    // 4. Normal area.removed explicitly emits wasAlreadyMissingInEngine: false
    pubsub.publish(TOPICS.AREA_REMOVE_REQUESTED, { player: p1, areaId: area.id });
    tick(2);

    assert.equal(removed.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(removed[0].payload, "wasAlreadyMissingInEngine"), true);
    assert.equal(removed[0].payload.wasAlreadyMissingInEngine, false);

    adapter.dispose();
  });
});
