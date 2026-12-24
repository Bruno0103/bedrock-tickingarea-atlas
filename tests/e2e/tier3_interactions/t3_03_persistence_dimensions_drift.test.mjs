/**
 * Tier 3 — Pairwise Interaction: Restart Persistence + Multi-Dimension + Console Drift + Multi-Quadrant (4 tests)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  addOperator,
  readPersistedState,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  openMapFlow,
  adminReconcileFlow,
  assertValidMapGrid,
} from "../harness/ui_driver.mjs";

test("T3-09: Restart persistence + external console remove & add drift reconciliation", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "Bob", { location: { x: 100, y: 66, z: 8 } });

    await createAreaFlow(sim, p1, { name: "Area1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p1, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "Area2_ConsoleDel", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "Area3", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const victim = readPersistedState(sim).areas.find((a) => a.displayName === "Area2_ConsoleDel");

    await sim.restartServer();

    // Console externally deletes Area2 and creates an unmanaged external area
    sim.consoleRunCommand("minecraft:overworld", `tickingarea remove ${victim.cmdName}`);
    sim.consoleRunCommand("minecraft:overworld", "tickingarea add 400 0 400 415 0 415 external_console_area false");

    const admin = addOperator(sim, "op1", "Admin");
    await adminReconcileFlow(sim, admin);

    const managed = readPersistedState(sim).areas.map((a) => a.displayName).sort();
    assert.deepStrictEqual(managed, ["Area1", "Area3"]);
    // Engine still has 3 areas total (2 managed + 1 unmanaged console area)
    assert.strictEqual(sim.getAllTickingAreas().length, 3);
  } finally {
    sim.shutdown();
  }
});

test("T3-10: Simultaneous Overworld + Nether + End ticking areas & per-dimension map isolation", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const pOw = addMember(sim, "pOw", "OwUser", { dimensionId: "minecraft:overworld", location: { x: 8, y: 66, z: 8 } });
    const pNe = addMember(sim, "pNe", "NeUser", { dimensionId: "minecraft:nether", location: { x: 8, y: 64, z: 8 } });
    const pEn = addMember(sim, "pEn", "EnUser", { dimensionId: "minecraft:the_end", location: { x: 8, y: 64, z: 8 } });

    await createAreaFlow(sim, pOw, { name: "OwBase", shape: "rect", width: 2, depth: 2, action: "confirm" });
    await createAreaFlow(sim, pNe, { name: "NeBase", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pEn, { name: "EnBase", shape: "rect", width: 1, depth: 1, action: "confirm" });

    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:overworld").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:nether").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:the_end").length, 1);

    for (const actor of [pOw, pNe, pEn]) {
      const { mapForm } = await openMapFlow(sim, actor);
      assertValidMapGrid(mapForm, { size: 13, expectAtLeastDistinctColors: 2 });
    }
  } finally {
    sim.shutdown();
  }
});

test("T3-11: Corrupt DP shard + external /tickingarea removal across restart -> graceful combined recovery", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "Bob", { location: { x: 100, y: 66, z: 8 } });

    await createAreaFlow(sim, p1, { name: "Survivor1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p1, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "Corrupt2", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "Removed3", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const before = readPersistedState(sim).areas;
    const a2 = before.find((a) => a.displayName === "Corrupt2");
    const a3 = before.find((a) => a.displayName === "Removed3");

    sim.corruptDynamicProperty(`ta:v1:area:${a2.id}`, "{truncated_json");
    sim.consoleRunCommand("minecraft:overworld", `tickingarea remove ${a3.cmdName}`);

    await sim.restartServer();
    const admin = addOperator(sim, "op1", "Admin");
    await adminReconcileFlow(sim, admin);

    const surviving = readPersistedState(sim).areas;
    assert.strictEqual(surviving.length, 1);
    assert.strictEqual(surviving[0].displayName, "Survivor1");
  } finally {
    sim.shutdown();
  }
});

test("T3-12: Multi-quadrant areas (+/+, -/+, +/-, -/-) render accurately on 13x13 map centered at (0, 0)", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p1 = addMember(sim, "p1", "Q1", { location: { x: 24, y: 66, z: 24 } });
    const p2 = addMember(sim, "p2", "Q2", { location: { x: -24, y: 66, z: 24 } });

    const centerObserver = addMember(sim, "obs", "Observer", { location: { x: 8, y: 66, z: 8 } });
    const baseline = (await openMapFlow(sim, centerObserver)).parsed;

    await createAreaFlow(sim, p1, { name: "QuadPP", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p1, { x: 24, y: 66, z: -24 });
    await createAreaFlow(sim, p1, { name: "QuadPM", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "QuadMP", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p2, { x: -24, y: 66, z: -24 });
    await createAreaFlow(sim, p2, { name: "QuadMM", shape: "rect", width: 1, depth: 1, action: "confirm" });

    assert.strictEqual(sim.getAllTickingAreas().length, 4);
    const { mapForm } = await openMapFlow(sim, centerObserver);
    assertValidMapGrid(mapForm, { size: 13, diffFrom: baseline, minChangedCells: 4 });
  } finally {
    sim.shutdown();
  }
});
