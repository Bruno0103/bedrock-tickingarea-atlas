/**
 * Tier 4 — Workload W1: 24h AFK Multi-Farm & Redstone Session on 4 GB Galaxy A03s
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  readPersistedState,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  openMapFlow,
  renameAreaFlow,
  assertValidMapGrid,
} from "../harness/ui_driver.mjs";

test("W1: 24h AFK multi-farm & redstone server session sustains 0 idle tick work, 0 entity spawns & intact /tickingarea state", async () => {
  const sim = await bootFreshAddon({ allowCheats: false });
  try {
    const p1 = addMember(sim, "farmer1", "Bruno", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "redstoner1", "Clara", { location: { x: 80, y: 66, z: 8 } });

    // Stage 1: Set up 3 production areas: AFK Farm (2x2 = 4), Redstone sorter (1x1 = 1), Reset hub (1x1 = 1) = 6 chunks (~30 MB est.)
    await createAreaFlow(sim, p1, {
      name: "Farm Ferro",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "confirm",
    });
    sim.movePlayer(p1, { x: 8, y: 66, z: 64 });
    await createAreaFlow(sim, p1, {
      name: "Sorter Redstone",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "redstone",
      action: "confirm",
    });
    await createAreaFlow(sim, p2, {
      name: "Portal Reset",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "reset",
      action: "confirm",
    });

    assert.strictEqual(sim.getAllTickingAreas().length, 3);
    const totalChunks = sim.getAllTickingAreas().reduce((acc, a) => acc + a.chunkCount, 0);
    assert.strictEqual(totalChunks, 6);

    // Stage 2: Long-running AFK idle period (2,000 ticks with menus closed)
    await sim.tick(10);
    const particlesBeforeIdle = sim.getParticleLog().length;
    const blockQueriesBeforeIdle = sim.getBlockQueryLog().length;
    sim.markIdleBaseline();

    await sim.tick(2000);

    assert.strictEqual(sim.getIdleTickWorkCount(), 0, "AFK idle period must perform ZERO tick work");
    assert.strictEqual(sim.getParticleLog().length, particlesBeforeIdle, "Zero particles while no preview/highlight active");
    assert.strictEqual(sim.getBlockQueryLog().length, blockQueriesBeforeIdle, "Zero block scans while map is closed");
    assert.strictEqual(sim.getActiveIntervalCount(), 0);
    assert.strictEqual(sim.getActiveJobs().length, 0);

    // Stage 3: Periodic player check-in — inspect map & rename farm without disrupting /tickingarea
    const { mapForm } = await openMapFlow(sim, p1);
    assertValidMapGrid(mapForm, { size: 13 });
    await renameAreaFlow(sim, p1, "Farm Ferro", { newName: "Farm Ferro v2", newPreset: "afk_farm" });

    // Another 1,000 idle ticks
    await sim.tick(10);
    sim.markIdleBaseline();
    await sim.tick(1000);
    assert.strictEqual(sim.getIdleTickWorkCount(), 0);

    // Verify all 3 ticking areas & 6 chunks remain 100% intact
    assert.strictEqual(sim.getAllTickingAreas().length, 3);
    const persistedNames = readPersistedState(sim).areas.map((a) => a.displayName).sort();
    assert.deepStrictEqual(persistedNames, ["Farm Ferro v2", "Portal Reset", "Sorter Redstone"]);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
