/**
 * Tier 4 — Workload W3: Emergency RAM Crisis, Panic Purge All & Clean Recovery Without Restart
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  addOperator,
  readPersistedState,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  highlightAreaFlow,
  adminDiagnosticsFlow,
  adminPurgeAllFlow,
} from "../harness/ui_driver.mjs";

test("W3: Full-cap RAM crisis across Overworld+Nether, declined abort check, double-confirm Emergency Purge All & clean post-purge recovery", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p1 = addMember(sim, "p1", "P1", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "P2", { location: { x: 100, y: 66, z: 8 } });
    const p3 = addMember(sim, "p3", "P3", { dimensionId: "minecraft:nether", location: { x: 8, y: 64, z: 8 } });

    // Populate server to full default 6-area / 32-chunk A03s cap across Overworld & Nether
    await createAreaFlow(sim, p1, { name: "OW_1", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 9
    sim.movePlayer(p1, { x: 8, y: 66, z: 80 });
    await createAreaFlow(sim, p1, { name: "OW_2", shape: "rect", width: 1, depth: 3, action: "confirm" }); // 12
    await createAreaFlow(sim, p2, { name: "OW_3", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 21
    sim.movePlayer(p2, { x: 100, y: 66, z: 80 });
    await createAreaFlow(sim, p2, { name: "OW_4", shape: "rect", width: 1, depth: 3, action: "confirm" }); // 24
    await createAreaFlow(sim, p3, { name: "NE_1", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 28
    sim.movePlayer(p3, { x: 80, y: 64, z: 8 });
    await createAreaFlow(sim, p3, { name: "NE_2", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 32

    assert.strictEqual(sim.getAllTickingAreas().length, 6);
    assert.strictEqual(sim.getAllTickingAreas().reduce((s, a) => s + a.chunkCount, 0), 32);

    // Activate highlight sessions before crisis intervention
    await highlightAreaFlow(sim, p1, "OW_1");

    // Stage 1: Admin inspects diagnostics
    const { diagForm } = await adminDiagnosticsFlow(sim, admin);
    assert.ok(diagForm);

    // Stage 2: Admin starts Emergency Purge All but declines first confirmation -> everything stays intact!
    await adminPurgeAllFlow(sim, admin, { confirmFirst: false });
    assert.strictEqual(sim.getAllTickingAreas().length, 6);
    assert.strictEqual(readPersistedState(sim).areas.length, 6);

    // Stage 3: Admin executes Emergency Purge All with double confirm -> full clean wipe!
    await adminPurgeAllFlow(sim, admin, { confirmFirst: true, confirmSecond: true });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
    assert.strictEqual(sim.getActiveIntervalCount(), 0);

    // Stage 4: Without restarting server, players cleanly create a fresh area
    await createAreaFlow(sim, p1, { name: "PostPurgeFresh", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(readPersistedState(sim).areas.length, 1);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
