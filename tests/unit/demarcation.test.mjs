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
const { createDemarcation, PRIMARY_PARTICLE_ID, FALLBACK_PARTICLE_ID } = await import(
  "../../packs/BP/scripts/modules/visual/demarcation.js"
);

describe("visual/demarcation", () => {
  beforeEach(() => {
    resetMockWorld();
  });

  it("spawns capped per-player border particles with zero idle intervals", () => {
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
    assert.ok(spawned1.every((p) => p.effectName === PRIMARY_PARTICLE_ID));
    assert.ok(spawned1.every((p) => p.playerId === "p1"));

    // Auto-expire clears interval back to zero
    tick(40);
    assert.strictEqual(demarcation.getActiveSessionCount(), 0);
    assert.strictEqual(getActiveIntervalCount(), 0);
    demarcation.dispose();
  });

  it("skips unloaded chunks and falls back cleanly if custom particle throws", () => {
    const store = createStateStore({ world });
    const demarcation = createDemarcation({
      world,
      system,
      stateStore: store,
      MolangVariableMap,
    });
    const player = createMockPlayer({ id: "p2", name: "Alex", location: { x: 8, y: 64, z: 8 } });
    const origSpawn = player.spawnParticle.bind(player);
    player.spawnParticle = (id, loc, molang) => {
      if (id === PRIMARY_PARTICLE_ID) throw new Error("unknown particle");
      return origSpawn(id, loc, molang);
    };

    // Unload chunk (1, 0)
    setChunkUnloaded("minecraft:overworld", 1, 0, true);
    const bounds = normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 15 });
    demarcation.startPreview(player, { dimensionId: "minecraft:overworld", bounds, ttlTicks: 20 });

    const spawned = getSpawnedParticles();
    assert.ok(spawned.length > 0);
    assert.ok(spawned.every((p) => p.effectName === FALLBACK_PARTICLE_ID));
    assert.ok(spawned.every((p) => Math.floor(p.location.x / 16) !== 1));
    demarcation.dispose();
  });

  it("cleans sessions on player leave via Pub/Sub", () => {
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
