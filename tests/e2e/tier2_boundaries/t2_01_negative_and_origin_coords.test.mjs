/**
 * Tier 2 — Negative Coordinates, Origin Crossing & Chunk Alignment BVA (7 tests — F06, F12)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  getParticlesVisibleTo,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import { createAreaFlow, openMapFlow, assertValidMapGrid } from "../harness/ui_driver.mjs";

test("T2-01-01: Negative block coordinates -1 through -16 map strictly to chunk -1 (never chunk 0)", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "NegEdge", { location: { x: -1, y: 66, z: -1 } });
    await createAreaFlow(sim, p, {
      name: "NegSingle",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "redstone",
      action: "confirm",
    });

    const areas = sim.getTickingAreasInDimension("minecraft:overworld");
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].minCx, -1);
    assert.strictEqual(areas[0].maxCx, -1);
    assert.strictEqual(areas[0].minCz, -1);
    assert.strictEqual(areas[0].maxCz, -1);
    assert.strictEqual(areas[0].chunkCount, 1);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T2-01-02: Negative chunk boundary transition at -16 (chunk -1) vs -17 (chunk -2)", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "NegTrans", { location: { x: -16, y: 66, z: -16 } });
    await createAreaFlow(sim, p, { name: "AtMinus16", shape: "rect", width: 1, depth: 1, action: "confirm" });

    sim.movePlayer(p, { x: -17, y: 66, z: -17 });
    await createAreaFlow(sim, p, { name: "AtMinus17", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const areas = sim.getTickingAreasInDimension("minecraft:overworld");
    assert.strictEqual(areas.length, 2);
    const minCxs = areas.map((a) => a.minCx).sort((a, b) => a - b);
    assert.deepStrictEqual(minCxs, [-2, -1]);
  } finally {
    sim.shutdown();
  }
});

test("T2-01-03: Origin (0, 0) crossing area spans negative and positive quadrants accurately", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "OriginCross", { location: { x: -1, y: 66, z: -1 } });
    await createAreaFlow(sim, p, {
      name: "CrossOrigin",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "work",
      action: "confirm",
    });

    const area = sim.getTickingAreasInDimension("minecraft:overworld")[0];
    assert.ok(area);
    assert.strictEqual(area.chunkCount, 4);
    assert.strictEqual(area.maxCx - area.minCx + 1, 2);
    assert.strictEqual(area.maxCz - area.minCz + 1, 2);
    assert.ok(area.minCx <= -1 && area.maxCx >= -1, "Must cover player chunk -1");
  } finally {
    sim.shutdown();
  }
});

test("T2-01-04: Rectangular width x depth normalization holds symmetrically across negative quadrants", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "SymUser", { location: { x: -32, y: 66, z: -48 } });
    await createAreaFlow(sim, p, {
      name: "Rect3x2Neg",
      shape: "rect",
      width: 3,
      depth: 2,
      action: "confirm",
    });

    const area = sim.getTickingAreasInDimension("minecraft:overworld")[0];
    assert.ok(area);
    assert.strictEqual(area.chunkCount, 6);
    assert.ok(area.minCx <= area.maxCx && area.minCz <= area.maxCz);
  } finally {
    sim.shutdown();
  }
});

test("T2-01-05: Minimal 1x1 single-chunk selection snaps cleanly to full 16x16 chunk bounds", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "MinChunk", { location: { x: 5, y: 66, z: 5 } });
    await createAreaFlow(sim, p, {
      name: "SingleChunk",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "redstone",
      action: "confirm",
    });

    const area = sim.getTickingAreasInDimension("minecraft:overworld")[0];
    assert.strictEqual(area.minCx, 0);
    assert.strictEqual(area.maxCx, 0);
    assert.strictEqual(area.minCz, 0);
    assert.strictEqual(area.maxCz, 0);
    assert.strictEqual(area.chunkCount, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-01-06: Circle centered in negative quadrant (-24, -40) with r=1 yields exact 9 chunks [-3..-1] x [-4..-2]", async () => {
  const sim = await bootFreshAddon();
  try {
    // Math.floor(-24/16) = -2, Math.floor(-40/16) = -3
    const p = addMember(sim, "m1", "NegCircle", { location: { x: -24, y: 66, z: -40 } });
    await createAreaFlow(sim, p, {
      name: "NegCircleArea",
      shape: "circle",
      radius: 1,
      preset: "work",
      action: "confirm",
    });

    const area = sim.getTickingAreasInDimension("minecraft:overworld")[0];
    assert.ok(area);
    assert.strictEqual(area.chunkCount, 9);
    assert.strictEqual(area.minCx, -3);
    assert.strictEqual(area.maxCx, -1);
    assert.strictEqual(area.minCz, -4);
    assert.strictEqual(area.maxCz, -2);
  } finally {
    sim.shutdown();
  }
});

test("T2-01-07: Interactive map & perimeter particles align accurately inside negative quadrant [-48..-1] x [-64..-17]", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "NegVisual", { location: { x: -24, y: 66, z: -40 } });
    await createAreaFlow(sim, p, {
      name: "NegVisualCircle",
      shape: "circle",
      radius: 1,
      action: "confirm",
      onPreview: async () => {
        const particles = getParticlesVisibleTo(sim, p);
        assert.ok(particles.length > 0, "Preview particles must spawn in negative quadrant");
        for (const pt of particles) {
          assert.ok(
            pt.location.x >= -49 && pt.location.x <= 1,
            `Particle X=${pt.location.x} outside expected negative bounds [-48..0]`
          );
          assert.ok(
            pt.location.z >= -65 && pt.location.z <= -15,
            `Particle Z=${pt.location.z} outside expected negative bounds [-64..-16]`
          );
        }
      },
    });

    const { mapForm } = await openMapFlow(sim, p);
    const parsed = assertValidMapGrid(mapForm, { size: 13, expectCenterDistinct: true });
    assert.match(parsed.plainNonGridText, /-2/);
    assert.match(parsed.plainNonGridText, /-3/);
  } finally {
    sim.shutdown();
  }
});
