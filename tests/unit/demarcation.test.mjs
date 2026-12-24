import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerUnitLoader } from "../harness/loader.mjs";
import {
  world,
  system,
  MolangVariableMap,
  tick,
  resetMockWorld,
  createMockPlayer,
  getSpawnedParticles,
  getActiveIntervalCount,
  setChunkUnloaded,
} from "../harness/mock_mc_server.mjs";

registerUnitLoader();

const { createPubSub, TOPICS } = await import("../../packs/BP/scripts/modules/core/pubsub.js");
const { createStateStore } = await import("../../packs/BP/scripts/modules/core/state_store.js");
const { normalizeRectBounds } = await import("../../packs/BP/scripts/modules/core/geometry.js");
const {
  createDemarcation,
  LINE_PARTICLE_ID,
  LINE_FLAT_PARTICLE_ID,
  LINE_VERTICAL_PARTICLE_ID,
  FALLBACK_PARTICLE_ID,
} = await import("../../packs/BP/scripts/modules/visual/demarcation.js");

const LINE_IDS = new Set([LINE_PARTICLE_ID, LINE_FLAT_PARTICLE_ID, LINE_VERTICAL_PARTICLE_ID]);

describe("visual/demarcation", () => {
  beforeEach(() => {
    resetMockWorld();
  });

  it("emits capped white overlay wireframe lines on dimension (visible to all players) with zero idle intervals", () => {
    const pubsub = createPubSub({ registerCanonical: true, scheduleTick: (fn) => system.run(fn) });
    const store = createStateStore({ world, pubsub });
    const demarcation = createDemarcation({
      world,
      system,
      stateStore: store,
      pubsub,
      MolangVariableMap,
    });
    const player = createMockPlayer({ id: "p1", name: "Steve", location: { x: 8, y: 64, z: 8 } });
    assert.strictEqual(getActiveIntervalCount(), 0);

    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 47, z: 47 });
    demarcation.startPreview(player, { dimensionId: "minecraft:overworld", bounds, shape: "rect", ttlTicks: 30 });

    assert.strictEqual(demarcation.getActiveSessionCount(), 1);
    assert.strictEqual(getActiveIntervalCount(), 1);
    const spawned1 = getSpawnedParticles();
    assert.ok(spawned1.length > 0 && spawned1.length <= 48);
    assert.ok(spawned1.every((p) => LINE_IDS.has(p.effectName)));
    assert.ok(spawned1.every((p) => p.playerId === null));
    assert.ok(spawned1.some((p) => p.effectName === LINE_PARTICLE_ID));
    assert.ok(spawned1.some((p) => p.effectName === LINE_FLAT_PARTICLE_ID));
    assert.ok(spawned1.some((p) => p.effectName === LINE_VERTICAL_PARTICLE_ID));
    for (const p of spawned1) {
      assert.deepStrictEqual(p.molangVars?.["variable.color"], { red: 1.0, green: 1.0, blue: 1.0 });
    }

    // Auto-expire clears interval back to zero
    tick(40);
    assert.strictEqual(demarcation.getActiveSessionCount(), 0);
    assert.strictEqual(getActiveIntervalCount(), 0);
    demarcation.dispose();
  });

  it("skips unloaded chunks and falls back cleanly if custom line particle throws", () => {
    const store = createStateStore({ world });
    const baseDim = world.getDimension("minecraft:overworld");
    const wrappedDim = {
      ...baseDim,
      spawnParticle(id, loc, molang) {
        if (LINE_IDS.has(id)) throw new Error("unknown particle");
        return baseDim.spawnParticle(id, loc, molang);
      },
      isChunkLoaded: (loc) => baseDim.isChunkLoaded(loc),
    };
    const wrappedWorld = {
      ...world,
      getDimension: (dimId) => (dimId === "minecraft:overworld" ? wrappedDim : world.getDimension(dimId)),
    };
    const demarcation = createDemarcation({
      world: wrappedWorld,
      system,
      stateStore: store,
      MolangVariableMap,
    });
    const player = createMockPlayer({ id: "p2", name: "Alex", location: { x: 8, y: 64, z: 8 } });

    // Unload chunk (1, 0)
    setChunkUnloaded("minecraft:overworld", 1, 0, true);
    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 15 });
    demarcation.startPreview(player, { dimensionId: "minecraft:overworld", bounds, ttlTicks: 20 });

    const spawned = getSpawnedParticles();
    assert.ok(spawned.length > 0);
    assert.ok(spawned.every((p) => p.effectName === FALLBACK_PARTICLE_ID));
    assert.ok(spawned.every((p) => p.playerId === null));
    assert.ok(spawned.every((p) => p.location.x < 16 || p.location.x > 31.99));
    // Toda partícula fallback deve receber variable.color branco para não ficar preta/escura.
    assert.ok(
      spawned.every(
        (p) =>
          p.molangVars?.["variable.color"]?.red === 1.0 &&
          p.molangVars?.["variable.color"]?.green === 1.0 &&
          p.molangVars?.["variable.color"]?.blue === 1.0
      )
    );
    demarcation.dispose();
  });

  it("ignores transient unloaded-chunk errors without activating fallback or marking primary broken", () => {
    const store = createStateStore({ world });
    const baseDim = world.getDimension("minecraft:overworld");
    const wrappedDim = {
      ...baseDim,
      spawnParticle(id, loc, molang) {
        if (LINE_IDS.has(id)) {
          throw Object.assign(new Error("Chunk is unloaded"), {
            name: "LocationInUnloadedChunkError",
          });
        }
        return baseDim.spawnParticle(id, loc, molang);
      },
      isChunkLoaded: () => true,
    };
    const wrappedWorld = {
      ...world,
      getDimension: (dimId) => (dimId === "minecraft:overworld" ? wrappedDim : world.getDimension(dimId)),
    };
    const demarcation = createDemarcation({
      world: wrappedWorld,
      system,
      stateStore: store,
      MolangVariableMap,
    });
    const player = createMockPlayer({ id: "p_unloaded", name: "Alex", location: { x: 8, y: 64, z: 8 } });
    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });

    demarcation.startPreview(player, { dimensionId: "minecraft:overworld", bounds, ttlTicks: 40 });
    const metrics = demarcation.getMetrics();
    assert.strictEqual(metrics.primaryParticleBroken, false);
    assert.strictEqual(getSpawnedParticles().length, 0);
    assert.ok(getSpawnedParticles().every((p) => p.effectName !== FALLBACK_PARTICLE_ID));
    demarcation.dispose();
  });

  it("reuses cached MolangVariableMap instances across tick refreshes", () => {
    let constructions = 0;
    class CountingMolangMap extends MolangVariableMap {
      constructor() {
        super();
        constructions++;
      }
    }

    const store = createStateStore({ world });
    const demarcation = createDemarcation({
      world,
      system,
      stateStore: store,
      MolangVariableMap: CountingMolangMap,
    });
    const player = createMockPlayer({ id: "p_cache", name: "Steve", location: { x: 8, y: 64, z: 8 } });
    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });

    demarcation.startPreview(player, { dimensionId: "minecraft:overworld", bounds, ttlTicks: 200 });
    const afterFirstFrame = constructions;
    assert.ok(afterFirstFrame > 0);

    // Dois ciclos subsequentes devem reaproveitar os mapas em cache sem novas alocações.
    demarcation.tick();
    demarcation.tick();
    assert.strictEqual(constructions, afterFirstFrame);
    demarcation.dispose();
  });

  it("supports persistent per-area and global toggle ON/OFF without idle overhead when off", () => {
    const pubsub = createPubSub({ registerCanonical: true, scheduleTick: (fn) => system.run(fn) });
    const store = createStateStore({ world, pubsub });
    const demarcation = createDemarcation({ world, system, stateStore: store, pubsub, MolangVariableMap });
    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });
    const area = store.upsertArea({
      id: "area_1",
      cmdName: "ta_area_1",
      displayName: "Farm A",
      ownerId: "p1",
      ownerName: "Steve",
      dimensionId: "minecraft:overworld",
      shape: "rect",
      preset: "afk_farm",
      preload: false,
      bounds,
      createdAt: 1,
    });

    assert.strictEqual(demarcation.isAreaVisible(area.id), false);
    assert.strictEqual(getActiveIntervalCount(), 0);

    assert.strictEqual(demarcation.toggleAreaVisible(area, { y: 64 }), true);
    assert.strictEqual(demarcation.isAreaVisible(area.id), true);
    assert.strictEqual(demarcation.getVisibleAreaCount(), 1);
    assert.strictEqual(getActiveIntervalCount(), 1);

    // Persists beyond preview/highlight TTL
    tick(700);
    assert.strictEqual(demarcation.isAreaVisible(area.id), true);
    assert.ok(getSpawnedParticles().length > 0);

    // Toggle OFF stops interval immediately
    assert.strictEqual(demarcation.toggleAreaVisible(area), false);
    assert.strictEqual(demarcation.getVisibleAreaCount(), 0);
    assert.strictEqual(getActiveIntervalCount(), 0);

    // Global enable & disable
    assert.strictEqual(demarcation.setAllAreasVisible(true, [area], { y: 64 }), 1);
    assert.strictEqual(demarcation.getVisibleAreaCount(), 1);
    assert.strictEqual(demarcation.setAllAreasVisible(false), 0);
    assert.strictEqual(getActiveIntervalCount(), 0);

    // Area removal clears visibility automatically
    demarcation.setAreaVisible(area, true, { y: 64 });
    pubsub.publish(TOPICS.AREA_REMOVED, { areaId: area.id }, { source: "test" });
    tick(2);
    assert.strictEqual(demarcation.getVisibleAreaCount(), 0);
    assert.strictEqual(getActiveIntervalCount(), 0);
    demarcation.dispose();
  });

  it("cleans temporary player sessions on player leave via Pub/Sub", () => {
    const pubsub = createPubSub({ registerCanonical: true, scheduleTick: (fn) => system.run(fn) });
    const store = createStateStore({ world, pubsub });
    const demarcation = createDemarcation({ world, system, stateStore: store, pubsub, MolangVariableMap });
    const player = createMockPlayer({ id: "p3", name: "Bob", location: { x: 0, y: 64, z: 0 } });
    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });

    demarcation.startHighlight(player, { id: "a1", dimensionId: "minecraft:overworld", bounds }, 200);
    assert.strictEqual(demarcation.getActiveSessionCount(), 1);

    pubsub.publish(TOPICS.SYSTEM_PLAYER_LEFT, { playerId: "p3" }, { source: "test" });
    tick(2);
    assert.strictEqual(demarcation.getActiveSessionCount(), 0);
    assert.strictEqual(getActiveIntervalCount(), 0);
    demarcation.dispose();
  });
});
