import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { registerUnitLoader } from "../harness/loader.mjs";
import * as mockMcServer from "../harness/mock_mc_server.mjs";
import * as mockMcServerUi from "../harness/mock_mc_server_ui.mjs";

registerUnitLoader();

const { world, system, tick, resetMockWorld, MAX_DYNAMIC_PROPERTY_STRING_BYTES } = mockMcServer;

const {
  SCHEMA_VERSION,
  MAX_DYNAMIC_PROPERTY_BYTES,
  MAX_SHARD_BYTES,
  DP_KEYS,
  DEFAULT_POLICY,
  utf8ByteLength,
  createStateStore,
} = await import("../../packs/BP/scripts/modules/core/state_store.js");
const { createPubSub, TOPICS } = await import("../../packs/BP/scripts/modules/core/pubsub.js");
const { createLogger } = await import("../../packs/BP/scripts/modules/core/logger.js");
const { normalizeRectBounds } = await import("../../packs/BP/scripts/modules/core/geometry.js");

function makeArea(overrides = {}) {
  const id = overrides.id ?? "area_1";
  const bounds = overrides.bounds ?? normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 31 });
  return {
    id,
    cmdName: overrides.cmdName ?? `ta_${id}`,
    displayName: overrides.displayName ?? `Farm ${id}`,
    ownerId: overrides.ownerId ?? "p1",
    ownerName: overrides.ownerName ?? "Alice",
    dimensionId: overrides.dimensionId ?? "minecraft:overworld",
    shape: overrides.shape ?? "rect",
    bounds,
    preset: overrides.preset ?? "afk_farm",
    preload: overrides.preload ?? false,
    createdAt: overrides.createdAt ?? 1000,
  };
}

describe("core/state_store & unit harness", () => {
  beforeEach(() => {
    resetMockWorld();
  });

  it("unit loader resolves @minecraft/server & @minecraft/server-ui to exact mock singletons without removed 1.x APIs", async () => {
    const serverMod = await import("@minecraft/server");
    const uiMod = await import("@minecraft/server-ui");

    assert.equal(serverMod.world, mockMcServer.world);
    assert.equal(serverMod.system, mockMcServer.system);
    assert.equal(uiMod.ActionFormData, mockMcServerUi.ActionFormData);

    // Intentionally absent removed 1.x APIs
    const dim = serverMod.world.getDimension("minecraft:overworld");
    assert.equal(dim.runCommandAsync, undefined);
    assert.equal(serverMod.world.tickingAreaManager, undefined);
    assert.equal(serverMod.world.afterEvents.worldInitialize, undefined);
    assert.equal(serverMod.system.events, undefined);
    const p = mockMcServer.createMockPlayer();
    assert.equal(p.isOp, undefined);
  });

  it("exports canonical 18-key Galaxy A03s DEFAULT_POLICY and SCHEMA_VERSION === 1", () => {
    assert.equal(SCHEMA_VERSION, 1);
    assert.equal(MAX_DYNAMIC_PROPERTY_BYTES, 16384);
    assert.equal(MAX_SHARD_BYTES, 16384);
    assert.equal(Object.isFrozen(DEFAULT_POLICY), true);
    assert.equal(Object.keys(DEFAULT_POLICY).length, 18);
    assert.deepEqual(DEFAULT_POLICY, {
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
  });

  it("utf8ByteLength matches Buffer.byteLength across ASCII, Portuguese accents, section codes, block elements, and 4-byte emoji", () => {
    const samples = [
      "",
      "hello world",
      "Ação §a§lÁrea de Produção çãõéíóú",
      "█▓▒░■□",
      "🔥🗺️⚡🚀",
      "Mixed: §bFarm café █ 🚀",
    ];
    for (const s of samples) {
      assert.equal(utf8ByteLength(s), Buffer.byteLength(s, "utf8"), `Mismatch for: ${s}`);
    }
    assert.throws(() => utf8ByteLength(123), TypeError);
  });

  it("hydrates clean empty world, persists sharded DynamicProperties, and round-trips into a fresh store", () => {
    const store1 = createStateStore({ world });
    const h1 = store1.hydrate();
    assert.deepEqual(h1, { loadedAreas: 0, migrated: false, recoveredFromError: false });

    store1.updatePolicy({ maxGlobalAreas: 8, defaultLanguage: "en_US" });
    store1.upsertArea(makeArea({ id: "a1", cmdName: "ta_a1", createdAt: 200 }));
    store1.upsertArea(makeArea({ id: "a2", cmdName: "ta_a2", dimensionId: "minecraft:nether", createdAt: 100 }));
    store1.upsertArea(makeArea({ id: "a3", cmdName: "ta_a3", ownerId: "p2", ownerName: "Bob", preset: "redstone", createdAt: 300 }));

    // Verify exact sharded keys on world
    const dpIds = new Set(world.getDynamicPropertyIds());
    assert.equal(dpIds.has(DP_KEYS.META), true);
    assert.equal(dpIds.has(DP_KEYS.POLICY), true);
    assert.equal(dpIds.has("ta:v1:area:a1"), true);
    assert.equal(dpIds.has("ta:v1:area:a2"), true);
    assert.equal(dpIds.has("ta:v1:area:a3"), true);

    // Hydrate a brand new store instance against the same world
    const store2 = createStateStore({ world });
    const h2 = store2.hydrate();
    assert.deepEqual(h2, { loadedAreas: 3, migrated: false, recoveredFromError: false });
    assert.equal(store2.getPolicy().maxGlobalAreas, 8);
    assert.equal(store2.getPolicy().defaultLanguage, "en_US");
    assert.equal(store2.getArea("a1").cmdName, "ta_a1");
    assert.equal(store2.getAreaByCmdName("TA_A2").id, "a2"); // case-insensitive lookup

    // Deterministic ordering by createdAt ascending
    assert.deepEqual(
      store2.listAreas().map((a) => a.id),
      ["a2", "a1", "a3"]
    );
    assert.deepEqual(
      store2.listAreas({ ownerId: "p2" }).map((a) => a.id),
      ["a3"]
    );
    assert.deepEqual(
      store2.listAreas({ dimensionId: "minecraft:nether" }).map((a) => a.id),
      ["a2"]
    );
    assert.deepEqual(
      store2.listAreas({ preset: "redstone" }).map((a) => a.id),
      ["a3"]
    );
  });

  it("returns deep-frozen immutable snapshots and handles deleteArea & clearAllAreas", () => {
    const store = createStateStore({ world });
    store.hydrate();

    const input = makeArea({ id: "immut" });
    const saved = store.upsertArea(input);

    // Mutating original input does not affect stored record
    input.displayName = "HACKED";
    assert.equal(store.getArea("immut").displayName, "Farm immut");

    // Mutating returned snapshots throws in strict mode
    assert.equal(Object.isFrozen(saved), true);
    assert.equal(Object.isFrozen(saved.bounds), true);
    assert.throws(() => {
      saved.displayName = "MUTATED";
    }, TypeError);
    assert.throws(() => {
      store.getPolicy().maxGlobalAreas = 999;
    }, TypeError);

    // Updating cmdName updates cmdNameIndex cleanly
    store.upsertArea(makeArea({ id: "immut", cmdName: "ta_renamed" }));
    assert.equal(store.getAreaByCmdName("ta_immut"), undefined);
    assert.equal(store.getAreaByCmdName("ta_renamed").id, "immut");

    assert.equal(store.deleteArea("immut"), true);
    assert.equal(store.deleteArea("immut"), false);
    assert.equal(world.getDynamicProperty("ta:v1:area:immut"), undefined);
    assert.equal(store.getAreaByCmdName("ta_renamed"), undefined);

    store.upsertArea(makeArea({ id: "c1", cmdName: "ta_c1" }));
    store.upsertArea(makeArea({ id: "c2", cmdName: "ta_c2" }));
    assert.equal(store.clearAllAreas(), 2);
    assert.equal(store.listAreas().length, 0);
    assert.equal(world.getDynamicProperty("ta:v1:area:c1"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:c2"), undefined);
  });

  it("enforces < 16,384 UTF-8 byte shard ceiling BEFORE mutating state and verifies Bedrock 32,767 byte cap", () => {
    const store = createStateStore({ world });
    store.hydrate();

    const okArea = makeArea({ id: "safe1", cmdName: "ta_safe1" });
    store.upsertArea(okArea);

    // Oversized ASCII shard (>= 16,384 bytes)
    const oversizedAscii = makeArea({
      id: "big_ascii",
      cmdName: "ta_big1",
      displayName: "A".repeat(16384),
    });
    assert.throws(() => store.upsertArea(oversizedAscii), RangeError);
    assert.equal(store.getArea("big_ascii"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:big_ascii"), undefined);

    // Oversized multi-byte UTF-8 shard (8,200 'é' chars = 16,400 UTF-8 bytes > 16,384 despite .length < 16,384)
    const oversizedUtf8 = makeArea({
      id: "big_utf8",
      cmdName: "ta_big2",
      displayName: "é".repeat(8200),
    });
    assert.throws(() => store.upsertArea(oversizedUtf8), RangeError);
    assert.equal(store.getArea("big_utf8"), undefined);
    assert.equal(store.listAreas().length, 1);

    // Direct verification of mock_mc_server's exact 32,767 UTF-8 byte DynamicProperty limit
    world.setDynamicProperty("raw_exact", "a".repeat(MAX_DYNAMIC_PROPERTY_STRING_BYTES));
    assert.throws(
      () => world.setDynamicProperty("raw_over_ascii", "a".repeat(MAX_DYNAMIC_PROPERTY_STRING_BYTES + 1)),
      RangeError
    );
    assert.throws(
      () => world.setDynamicProperty("raw_over_utf8", "é".repeat(16384)), // 32,768 UTF-8 bytes
      RangeError
    );
  });

  it("recovers cleanly from corrupt JSON in meta, policy, and individual area shards while preserving healthy shards", () => {
    const logger = createLogger({ minLevel: "debug" });

    // Seed 1 healthy area + 1 corrupt area + corrupt policy + corrupt meta
    const healthy = makeArea({ id: "ok1", cmdName: "ta_ok1" });
    world.setDynamicProperty(DP_KEYS.META, "{corrupt json!!!");
    world.setDynamicProperty(DP_KEYS.POLICY, "not-valid-json");
    world.setDynamicProperty("ta:v1:area:ok1", JSON.stringify(healthy));
    world.setDynamicProperty("ta:v1:area:bad1", "{broken area");

    const store = createStateStore({ world, logger });
    const res = store.hydrate();

    assert.equal(res.recoveredFromError, true);
    assert.equal(res.loadedAreas, 1);
    assert.equal(store.getArea("ok1").cmdName, "ta_ok1");
    assert.equal(store.getArea("bad1"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:bad1"), undefined);
    assert.deepEqual(store.getPolicy(), DEFAULT_POLICY);

    // Meta was repaired cleanly
    const repairedMeta = JSON.parse(world.getDynamicProperty(DP_KEYS.META));
    assert.equal(repairedMeta.schemaVersion, SCHEMA_VERSION);
    assert.deepEqual(repairedMeta.areaIds, ["ok1"]);
  });

  it("migrates legacy monolithic v0 state and v0 meta records with default field backfilling", () => {
    // Case A: Legacy monolithic "ta:v0:state"
    const legacyArea = {
      id: "leg1",
      cmdName: "ta_leg1",
      ownerId: "p1",
      dimensionId: "minecraft:overworld",
      shape: "rect",
      bounds: { minCx: 0, maxCx: 0, minCz: 0, maxCz: 0, chunkCount: 1 },
    };
    world.setDynamicProperty(
      "ta:v0:state",
      JSON.stringify({
        policy: { maxGlobalAreas: 5 },
        areas: [legacyArea],
      })
    );

    const store = createStateStore({ world });
    const m1 = store.hydrate();
    assert.equal(m1.migrated, true);
    assert.equal(m1.loadedAreas, 1);
    assert.equal(world.getDynamicProperty("ta:v0:state"), undefined);
    assert.equal(store.getPolicy().maxGlobalAreas, 5);
    const migratedArea = store.getArea("leg1");
    assert.equal(migratedArea.preset, "custom");
    assert.equal(migratedArea.preload, false);

    // Case B: v0 schemaVersion in ta:v1:meta
    resetMockWorld();
    world.setDynamicProperty(
      DP_KEYS.META,
      JSON.stringify({ schemaVersion: 0, areaIds: ["v0a"] })
    );
    world.setDynamicProperty("ta:v1:area:v0a", JSON.stringify({ ...legacyArea, id: "v0a", cmdName: "ta_v0a" }));

    const store2 = createStateStore({ world });
    const m2 = store2.hydrate();
    assert.equal(m2.migrated, true);
    assert.equal(m2.loadedAreas, 1);
    assert.equal(JSON.parse(world.getDynamicProperty(DP_KEYS.META)).schemaVersion, 1);
  });

  it("computes accurate getServerStats() across dimensions and owners", () => {
    const store = createStateStore({ world });
    store.hydrate();

    store.upsertArea(
      makeArea({
        id: "s1",
        cmdName: "ta_s1",
        ownerId: "p1",
        ownerName: "Alice",
        dimensionId: "minecraft:overworld",
        bounds: normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 31 }), // 4 chunks
      })
    );
    store.upsertArea(
      makeArea({
        id: "s2",
        cmdName: "ta_s2",
        ownerId: "p1",
        ownerName: "Alice",
        dimensionId: "minecraft:nether",
        bounds: normalizeRectBounds({ x: 0, z: 0 }, { x: 47, z: 47 }), // 9 chunks
      })
    );
    store.upsertArea(
      makeArea({
        id: "s3",
        cmdName: "ta_s3",
        ownerId: "p2",
        ownerName: "Bob",
        dimensionId: "minecraft:overworld",
        bounds: normalizeRectBounds({ x: 64, z: 64 }, { x: 79, z: 79 }), // 1 chunk
      })
    );

    const stats = store.getServerStats();
    assert.equal(Object.isFrozen(stats), true);
    assert.equal(stats.totalAreas, 3);
    assert.equal(stats.totalChunks, 14);
    assert.equal(stats.estimatedRamMb, 70); // 14 * 5.0
    assert.deepEqual(stats.byDimension["minecraft:overworld"], { areas: 2, chunks: 5 });
    assert.deepEqual(stats.byDimension["minecraft:nether"], { areas: 1, chunks: 9 });
    assert.deepEqual(stats.byOwner.p1, { ownerName: "Alice", areas: 2, chunks: 13 });
    assert.deepEqual(stats.byOwner.p2, { ownerName: "Bob", areas: 1, chunks: 1 });
    assert.equal(stats.dynamicPropertyBytes, world.getDynamicPropertyTotalByteCount());
  });

  it("keeps ephemeral sessions RAM-only and purges them automatically on system.player.left", () => {
    const pubsub = createPubSub({
      registerCanonical: true,
      scheduleTick: (fn) => system.run(fn),
      cancelTick: (id) => system.clearRun(id),
    });
    const store = createStateStore({ world, pubsub });
    store.hydrate();

    const dpCountBefore = world.getDynamicPropertyIds().length;

    store.setPreview("p1", { playerId: "p1", expiresAtTick: 600 });
    store.setHighlight("p1", { playerId: "p1", areaId: "a1" });
    assert.equal(store.acquireUiLock("p1"), true);
    assert.equal(store.acquireUiLock("p1"), false); // already locked

    store.setPreview("p2", { playerId: "p2", expiresAtTick: 600 });
    assert.equal(store.acquireUiLock("p2"), true);

    // Ephemeral sessions NEVER touch DynamicProperties
    assert.equal(world.getDynamicPropertyIds().length, dpCountBefore);
    assert.equal(store.getPreview("p1").expiresAtTick, 600);
    assert.equal(store.getHighlight("p1").areaId, "a1");
    assert.equal(store.listPreviews().length, 2);
    assert.equal(store.listHighlights().length, 1);

    // Publishing system.player.left purges p1 automatically while preserving p2
    pubsub.publish(TOPICS.SYSTEM_PLAYER_LEFT, { playerId: "p1" }, { source: "main" });
    tick(1);

    assert.equal(store.getPreview("p1"), undefined);
    assert.equal(store.getHighlight("p1"), undefined);
    assert.equal(store.acquireUiLock("p1"), true); // lock was released
    store.releaseUiLock("p1");

    // p2 remains untouched
    assert.equal(store.getPreview("p2").playerId, "p2");
    assert.equal(store.acquireUiLock("p2"), false);

    // Direct cleanupPlayer
    store.cleanupPlayer("p2");
    assert.equal(store.getPreview("p2"), undefined);
    assert.equal(store.acquireUiLock("p2"), true);

    store.dispose();
  });

  it("prevents global Object.prototype pollution in getServerStats() for __proto__ and toString keys", () => {
    const store = createStateStore({ world });
    store.hydrate();

    store.upsertArea(
      makeArea({
        id: "proto_owner",
        cmdName: "ta_proto_o",
        ownerId: "__proto__",
        ownerName: "ProtoPlayer",
        dimensionId: "minecraft:overworld",
      })
    );
    store.upsertArea(
      makeArea({
        id: "tostring_owner",
        cmdName: "ta_tostr_o",
        ownerId: "toString",
        ownerName: "ToStringPlayer",
        dimensionId: "minecraft:nether",
      })
    );

    const stats = store.getServerStats();
    assert.equal(({}).areas, undefined, "Object.prototype.areas must NOT be polluted");
    assert.equal(({}).chunks, undefined, "Object.prototype.chunks must NOT be polluted");
    assert.equal(Object.getPrototypeOf(stats.byOwner), Object.prototype);
    assert.equal(Object.prototype.hasOwnProperty.call(stats.byOwner, "__proto__"), true);
    assert.deepEqual(Object.getOwnPropertyDescriptor(stats.byOwner, "__proto__").value, {
      ownerName: "ProtoPlayer",
      areas: 1,
      chunks: 4,
    });
    assert.deepEqual(stats.byOwner.toString, {
      ownerName: "ToStringPlayer",
      areas: 1,
      chunks: 4,
    });
    assert.equal(stats.totalAreas, 2);
    assert.equal(stats.totalChunks, 8);
  });

  it("rejects duplicate cmdName on distinct ID in upsertArea without corrupting cmdNameIndex", () => {
    const store = createStateStore({ world });
    store.hydrate();

    store.upsertArea(makeArea({ id: "a1", cmdName: "ta_shared" }));
    assert.throws(
      () => store.upsertArea(makeArea({ id: "a2", cmdName: "TA_SHARED" })),
      RangeError
    );

    assert.equal(store.getArea("a2"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:a2"), undefined);
    assert.equal(store.getAreaByCmdName("ta_shared").id, "a1");

    // Deleting a1 cleans up the index cleanly, allowing reuse afterwards
    assert.equal(store.deleteArea("a1"), true);
    assert.equal(store.getAreaByCmdName("ta_shared"), undefined);
    store.upsertArea(makeArea({ id: "a2", cmdName: "ta_shared" }));
    assert.equal(store.getAreaByCmdName("ta_shared").id, "a2");
  });

  it("handles __proto__ keys safely in deepFreezeClone and setPreview without hijacking or throwing", () => {
    const store = createStateStore({ world });
    store.hydrate();

    const trickyPreview = JSON.parse('{"__proto__":{"x":1,"polluted":true},"x":2}');
    store.setPreview("p1", trickyPreview);
    const stored = store.getPreview("p1");
    assert.equal(Object.getPrototypeOf(stored), Object.prototype);
    assert.equal(stored.x, 2);
    assert.equal(stored.polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(stored, "__proto__"), true);

    const protoArea = JSON.parse(
      JSON.stringify(makeArea({ id: "p_area", cmdName: "ta_p_area" })).replace(
        "{",
        '{"__proto__":{"pollutedProp":true},'
      )
    );
    const saved = store.upsertArea(protoArea);
    assert.equal(Object.getPrototypeOf(saved), Object.prototype);
    assert.equal(saved.pollutedProp, undefined);
  });

  it("recovers from corrupt negative mbPerChunk, inverted bounds, shard key/ID mismatch, and duplicate cmdName shards", () => {
    // 1. Negative mbPerChunk & out-of-range numeric policy values recover safely
    world.setDynamicProperty(
      DP_KEYS.POLICY,
      JSON.stringify({ mbPerChunk: -5, maxGlobalAreas: -2, maxCircleRadius: 9, defaultLanguage: "xx_YY" })
    );
    const good = makeArea({ id: "good1", cmdName: "ta_good1" });
    const dupCmd = makeArea({ id: "dup_cmd", cmdName: "TA_GOOD1" });
    const mismatched = makeArea({ id: "real_id", cmdName: "ta_mismatch" });
    const inverted = makeArea({
      id: "inv1",
      cmdName: "ta_inv1",
      bounds: { minCx: 5, maxCx: 1, minCz: 0, maxCz: 0, width: 1, depth: 1, chunkCount: 1, minBlockX: 80, maxBlockX: 31, minBlockZ: 0, maxBlockZ: 15 },
    });

    world.setDynamicProperty(
      DP_KEYS.META,
      JSON.stringify({ schemaVersion: 1, areaIds: ["good1", "dup_cmd", "wrong_key", "inv1"], updatedAt: 1 })
    );
    world.setDynamicProperty("ta:v1:area:good1", JSON.stringify(good));
    world.setDynamicProperty("ta:v1:area:dup_cmd", JSON.stringify(dupCmd));
    world.setDynamicProperty("ta:v1:area:wrong_key", JSON.stringify(mismatched));
    world.setDynamicProperty("ta:v1:area:inv1", JSON.stringify(inverted));

    const store = createStateStore({ world });
    const res = store.hydrate();

    assert.equal(res.recoveredFromError, true);
    assert.equal(res.loadedAreas, 1);
    assert.equal(store.getPolicy().mbPerChunk, DEFAULT_POLICY.mbPerChunk);
    assert.equal(store.getPolicy().maxGlobalAreas, DEFAULT_POLICY.maxGlobalAreas);
    assert.equal(store.getPolicy().maxCircleRadius, DEFAULT_POLICY.maxCircleRadius);
    assert.equal(store.getPolicy().defaultLanguage, DEFAULT_POLICY.defaultLanguage);
    assert.doesNotThrow(() => store.getServerStats());
    assert.equal(store.getArea("good1").cmdName, "ta_good1");
    assert.equal(store.getArea("dup_cmd"), undefined);
    assert.equal(store.getArea("real_id"), undefined);
    assert.equal(store.getArea("inv1"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:wrong_key"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:dup_cmd"), undefined);
    assert.equal(world.getDynamicProperty("ta:v1:area:inv1"), undefined);

    // Direct upsertArea rejects inverted bounds and mismatched chunkCount
    assert.throws(() => store.upsertArea(inverted), TypeError);
    assert.throws(
      () =>
        store.upsertArea(
          makeArea({
            id: "bad_count",
            cmdName: "ta_bad_cnt",
            bounds: { minCx: 0, maxCx: 1, minCz: 0, maxCz: 1, chunkCount: 1 },
          })
        ),
      TypeError
    );
  });
});
