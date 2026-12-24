/**
 * Tier 1 — Interactive 13x13 Unicode Map & 26.70 Terrain Palette (7 tests — F11, F12)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { bootFreshAddon, addMember, assertCoreInvariants } from "../harness/e2e_helpers.mjs";
import {
  openMapFlow,
  createAreaFlow,
  assertValidMapGrid,
  parseMapGrid,
} from "../harness/ui_driver.mjs";

test("T1-04-01: Renders compact 13x13 uniform-width Unicode block grid inside ActionFormData", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Cartographer", { location: { x: 8, y: 66, z: 8 } });
    const { mapForm } = await openMapFlow(sim, p);

    assert.strictEqual(mapForm.kind, "action");
    const parsed = assertValidMapGrid(mapForm, {
      size: 13,
      requireLegend: true,
      requireCoords: true,
      expectAtLeastDistinctColors: 2,
    });
    assert.strictEqual(parsed.rows, 13);
    assert.strictEqual(parsed.cols, 13);
    assert.strictEqual(parsed.hasIllegalInlineSpaces, false);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-04-02: Overworld 26.70 terrain blocks map to distinct Bedrock § color codes", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "BiomeScout", { location: { x: 8, y: 66, z: 8 } });
    // Seed distinct terrain blocks across adjacent chunks
    const blocks = [
      [0, 0, "minecraft:grass_block"],
      [1, 0, "minecraft:water"],
      [2, 0, "minecraft:sand"],
      [-1, 0, "minecraft:snow"],
      [-2, 0, "minecraft:stone"],
      [0, 1, "minecraft:pale_oak_leaves"],
      [0, -1, "minecraft:terracotta"],
    ];
    for (const [cx, cz, blockId] of blocks) {
      sim.setChunkLoaded("minecraft:overworld", cx, cz, true);
      for (let dx = 0; dx < 16; dx += 4) {
        for (let dz = 0; dz < 16; dz += 4) {
          sim.setColumnTop("minecraft:overworld", cx * 16 + dx, cz * 16 + dz, blockId, 68);
        }
      }
      sim.setColumnTop("minecraft:overworld", cx * 16 + 8, cz * 16 + 8, blockId, 68);
    }

    const { mapForm } = await openMapFlow(sim, p);
    const parsed = assertValidMapGrid(mapForm, { size: 13, expectAtLeastDistinctColors: 4 });
    assert.ok(
      parsed.distinctColors.size >= 4,
      `Expected >= 4 distinct § terrain colors, got ${[...parsed.distinctColors].join(", ")}`
    );
  } finally {
    sim.shutdown();
  }
});

test("T1-04-03: Nether map scans below Y=127 bedrock roof using minHeight <= 120", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "NetherMapper", {
      dimensionId: "minecraft:nether",
      location: { x: 8, y: 64, z: 8 },
    });
    sim.clearBlockQueryLog();

    const { mapForm } = await openMapFlow(sim, p);
    const parsed = assertValidMapGrid(mapForm, { size: 13, expectAtLeastDistinctColors: 2 });

    const netherQueries = sim
      .getBlockQueryLog()
      .filter((q) => q.dimensionId === "minecraft:nether" && q.method === "getTopmostBlock");
    assert.ok(netherQueries.length > 0, "Expected getTopmostBlock queries in Nether");
    for (const q of netherQueries) {
      assert.ok(
        q.minHeight !== undefined && q.minHeight <= 120,
        `Nether getTopmostBlock MUST pass minHeight <= 120 to skip Y=127 bedrock roof; got ${q.minHeight}`
      );
    }
    assert.ok(parsed.distinctColors.size >= 2);
  } finally {
    sim.shutdown();
  }
});

test("T1-04-04: The End map renders End stone/obsidian and handles void chunks cleanly without throwing", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "EndMapper", {
      dimensionId: "minecraft:the_end",
      location: { x: 8, y: 64, z: 8 },
    });
    // Force outer chunks to be loaded void (getTopmostBlock -> undefined)
    for (let cx = -6; cx <= 6; cx++) {
      for (let cz = -6; cz <= 6; cz++) {
        sim.setChunkLoaded("minecraft:the_end", cx, cz, true);
        if (Math.abs(cx) >= 4 || Math.abs(cz) >= 4) {
          sim.setColumnTop("minecraft:the_end", cx * 16 + 8, cz * 16 + 8, undefined);
        }
      }
    }

    const { mapForm } = await openMapFlow(sim, p);
    const parsed = assertValidMapGrid(mapForm, { size: 13, expectAtLeastDistinctColors: 2 });
    assert.strictEqual(parsed.rows, 13);
    assert.strictEqual(parsed.cols, 13);
  } finally {
    sim.shutdown();
  }
});

test("T1-04-05: Map visually distinguishes own areas, other players' areas, preview bounds & player center", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const playerA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const playerB = addMember(sim, "pB", "Bob", { location: { x: 56, y: 66, z: 8 } });

    const baseline = (await openMapFlow(sim, playerA)).parsed;

    await createAreaFlow(sim, playerA, {
      name: "AliceFarm",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "confirm",
    });
    await createAreaFlow(sim, playerB, {
      name: "BobFarm",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "work",
      action: "confirm",
    });

    // Move Player A to a nearby offset chunk and start a preview to inspect map overlay
    sim.movePlayer(playerA, { x: 8, y: 66, z: 56 });
    let previewMapParsed = null;
    await createAreaFlow(sim, playerA, {
      name: "AlicePreview",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "redstone",
      action: "cancel",
      onPreview: async ({ previewForm }) => {
        previewMapParsed = parseMapGrid(previewForm);
      },
    });

    const afterMap = await openMapFlow(sim, playerA);
    assertValidMapGrid(afterMap.mapForm, {
      size: 13,
      expectCenterDistinct: true,
      expectAtLeastDistinctColors: 3,
      diffFrom: baseline,
      minChangedCells: 4,
    });
    if (previewMapParsed?.found) {
      assert.strictEqual(previewMapParsed.rows, 13);
      assert.strictEqual(previewMapParsed.cols, 13);
    }
  } finally {
    sim.shutdown();
  }
});

test("T1-04-06: Cooperative system.runJob scanning yields across multiple ticks & populates LRU cache", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7, jobYieldBudgetPerTick: 1 });
  try {
    const p = addMember(sim, "m1", "JobScout", { location: { x: 8, y: 66, z: 8 } });
    const jobsBefore = sim.jobStats.jobsStarted;
    sim.clearBlockQueryLog();

    await openMapFlow(sim, p);
    const firstRenderQueries = sim.getBlockQueryLog().length;
    assert.ok(
      sim.jobStats.jobsStarted > jobsBefore,
      "Expected map renderer to scan terrain via system.runJob"
    );
    assert.ok(firstRenderQueries > 0, "Fresh map scan must query terrain columns");

    // Verify queries were spread across multiple ticks (cooperative slicing, not 169 in 1 tick!)
    const ticksUsed = new Set(sim.getBlockQueryLog().map((q) => q.tick));
    assert.ok(
      ticksUsed.size >= 2,
      `Expected cooperative multi-tick runJob scan, but all ${firstRenderQueries} queries ran in ${ticksUsed.size} tick(s)`
    );

    // Second render immediately at same center must hit LRU cache dramatically
    sim.clearBlockQueryLog();
    await openMapFlow(sim, p);
    const secondRenderQueries = sim.getBlockQueryLog().length;
    assert.ok(
      secondRenderQueries < firstRenderQueries,
      `Expected LRU cache hits on immediate reopen (${secondRenderQueries} queries vs ${firstRenderQueries} initial)`
    );
  } finally {
    sim.shutdown();
  }
});

test("T1-04-07: Map displays center chunk coordinates, dimension label & human-readable legend", async () => {
  const sim = await bootFreshAddon();
  try {
    // Chunk (5, -3) -> blocks x=88, z=-40
    const p = addMember(sim, "m1", "CoordUser", { location: { x: 88, y: 66, z: -40 } });
    const { mapForm } = await openMapFlow(sim, p);
    const parsed = assertValidMapGrid(mapForm, { size: 13, requireLegend: true, requireCoords: true });
    assert.match(parsed.plainNonGridText, /5/);
    assert.match(parsed.plainNonGridText, /-3/);
  } finally {
    sim.shutdown();
  }
});
