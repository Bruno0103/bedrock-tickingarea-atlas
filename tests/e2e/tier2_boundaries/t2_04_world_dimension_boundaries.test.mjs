/**
 * Tier 2 — World, Dimension, Unloaded Chunk & Height Range Boundaries (8 tests — F10, F11, F12)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  LocationInUnloadedChunkError,
  InvalidEntityError,
} from "../harness/sim_controller.mjs";
import { bootFreshAddon, addMember, getParticlesVisibleTo } from "../harness/e2e_helpers.mjs";
import {
  openMapFlow,
  createAreaFlow,
  assertValidMapGrid,
} from "../harness/ui_driver.mjs";

test("T2-04-01: Map renderer skips unloaded chunks safely without throwing LocationInUnloadedChunkError", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 2 });
  try {
    const p = addMember(sim, "m1", "UnloadedMap", { location: { x: 8, y: 66, z: 8 } });
    // Outer ring (distance 3..6) is unloaded!
    const { mapForm } = await openMapFlow(sim, p);
    const parsed = assertValidMapGrid(mapForm, { size: 13, expectAtLeastDistinctColors: 2 });
    assert.strictEqual(parsed.rows, 13);
    assert.strictEqual(parsed.cols, 13);
  } finally {
    sim.shutdown();
  }
});

test("T2-04-02: Demarcation skips unloaded perimeter chunks cleanly without crashing preview loop", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 1 });
  try {
    const p = addMember(sim, "m1", "UnloadedBorder", { location: { x: 8, y: 66, z: 8 } });
    // Explicitly unload adjacent chunk (1, 0) while keeping (0, 0) loaded
    sim.setChunkLoaded("minecraft:overworld", 1, 0, false);

    await createAreaFlow(sim, p, {
      name: "EdgePreview",
      shape: "rect",
      width: 2,
      depth: 2,
      action: "cancel",
      onPreview: async () => {
        const particles = getParticlesVisibleTo(sim, p);
        assert.ok(particles.length > 0, "Loaded portion of perimeter must still emit particles");
        // Verify none were attempted inside the unloaded chunk (1, 0) [x: 16..31, z: 0..15]
        for (const pt of particles) {
          const inUnloaded = pt.location.x >= 16 && pt.location.x < 32 && pt.location.z >= 0 && pt.location.z < 16;
          assert.strictEqual(inUnloaded, false);
        }
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T2-04-03: Nether roof Y=127 avoidance in terrain scanner & particle Y clamping to [0..127]", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "NetherHigh", {
      dimensionId: "minecraft:nether",
      location: { x: 8, y: 127, z: 8 },
    });

    await createAreaFlow(sim, p, {
      name: "NetherCeilingPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        const particles = getParticlesVisibleTo(sim, p);
        assert.ok(particles.length > 0);
        for (const pt of particles) {
          assert.ok(
            pt.location.y >= 0 && pt.location.y < 128,
            `Nether particle Y=${pt.location.y} exceeded heightRange [0..127]`
          );
        }
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T2-04-04: Overworld heightRange extremes Y=-64 and Y=325 clamp particle Y strictly within [-64..319]", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "VerticalExtreme", { location: { x: 8, y: -64, z: 8 } });
    await createAreaFlow(sim, p, {
      name: "BedrockFloor",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        const pts = getParticlesVisibleTo(sim, p);
        assert.ok(pts.length > 0);
        for (const pt of pts) {
          assert.ok(pt.location.y >= -64 && pt.location.y < 320, `Particle Y=${pt.location.y} out of Overworld bounds`);
        }
      },
    });

    sim.clearParticleLog();
    sim.movePlayer(p, { x: 8, y: 325, z: 8 });
    await createAreaFlow(sim, p, {
      name: "AboveSkyLimit",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        const pts = getParticlesVisibleTo(sim, p);
        assert.ok(pts.length > 0);
        for (const pt of pts) {
          assert.ok(pt.location.y >= -64 && pt.location.y < 320, `Particle Y=${pt.location.y} out of Overworld bounds`);
        }
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T2-04-05: The End heightRange [0..256] clamping & void column resilience", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "EndExtreme", {
      dimensionId: "minecraft:the_end",
      location: { x: 160, y: 260, z: 160 },
    });
    sim.setChunkLoaded("minecraft:the_end", 10, 10, true);
    sim.setColumnTop("minecraft:the_end", 160, 160, undefined);

    await createAreaFlow(sim, p, {
      name: "EndVoidPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        const pts = getParticlesVisibleTo(sim, p);
        assert.ok(pts.length > 0);
        for (const pt of pts) {
          assert.ok(pt.location.y >= 0 && pt.location.y < 256, `End particle Y=${pt.location.y} out of bounds [0..255]`);
        }
      },
    });

    const { mapForm } = await openMapFlow(sim, p);
    assertValidMapGrid(mapForm, { size: 13 });
  } finally {
    sim.shutdown();
  }
});

test("T2-04-06: Runtime spawnParticle errors (LocationInUnloadedChunkError / InvalidEntityError) caught without breaking sibling previews", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "FaultPlayer", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "SiblingPlayer", { location: { x: 80, y: 66, z: 8 } });

    sim.injectParticleErrorOnce(new LocationInUnloadedChunkError("Transient chunk unload"));
    sim.injectParticleErrorOnce(new InvalidEntityError("Transient invalid entity"));

    await createAreaFlow(sim, p1, {
      name: "FaultPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        await sim.tick(15);
      },
    });

    // Sibling player must still render demarcation particles cleanly afterward
    sim.clearParticleLog();
    await createAreaFlow(sim, p2, {
      name: "HealthySibling",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        assert.ok(getParticlesVisibleTo(sim, p2).length > 0, "Sibling preview must survive particle fault");
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T2-04-07: Corrupt persisted record containing invalid dimensionId recovers safely on boot & reconcile", async () => {
  const sim = await bootFreshAddon();
  try {
    sim.injectRawDynamicProperty(
      "ta:v1:meta",
      JSON.stringify({ schemaVersion: 1, areaIds: ["bad_dim_1"], updatedAt: 1 })
    );
    sim.injectRawDynamicProperty(
      "ta:v1:area:bad_dim_1",
      JSON.stringify({
        id: "bad_dim_1",
        cmdName: "ta_baddim1",
        displayName: "BrokenDim",
        dimensionId: "minecraft:invalid_dim",
        ownerId: "p1",
        ownerName: "Ghost",
        shape: "rect",
        bounds: { minCx: 0, maxCx: 0, minCz: 0, maxCz: 0, chunkCount: 1 },
        preset: "work",
        preload: false,
      })
    );

    // Must NOT crash during restart/worldLoad hydration!
    await sim.restartServer();
    const p = addMember(sim, "p1", "RecoveryPlayer", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "ValidAfterBadDim", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-04-08: Cross-dimension teleport during active preview isolates/cancels Overworld particles from spawning in Nether", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Teleporter", {
      dimensionId: "minecraft:overworld",
      location: { x: 8, y: 66, z: 8 },
    });

    await createAreaFlow(sim, p, {
      name: "CrossDimPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        sim.clearParticleLog();
        // Teleport player from Overworld to Nether mid-preview
        sim.movePlayer(p, { x: 8, y: 64, z: 8 }, "minecraft:nether");
        await sim.tick(25);
        const netherParticles = sim
          .getParticleLog()
          .filter((pt) => pt.dimensionId === "minecraft:nether");
        assert.strictEqual(
          netherParticles.length,
          0,
          "Overworld preview must NEVER emit particles into Nether after cross-dimension teleport"
        );
      },
    });
  } finally {
    sim.shutdown();
  }
});
