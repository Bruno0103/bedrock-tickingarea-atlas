/**
 * Tier 4 — Workload W2: Multi-Player SMP Guild Competing for 32-Chunk RAM Budget + Admin Intervention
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
  openAdminPanelFlow,
  adminRevokeAreaFlow,
  adminUpdatePolicyFlow,
} from "../harness/ui_driver.mjs";

test("W2: 5-player SMP guild hits 32-chunk RAM cap, Admin inspects/revokes inactive farm & tunes budget to unblock Player 5", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "ServerOwner", { location: { x: 8, y: 66, z: 8 } });
    const p1 = addMember(sim, "p1", "InactiveBob", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "Alice", { location: { x: 100, y: 66, z: 8 } });
    const p3 = addMember(sim, "p3", "Carlos", { location: { x: 200, y: 66, z: 8 } });
    const p4 = addMember(sim, "p4", "Diana", { location: { x: 300, y: 66, z: 8 } });
    const p5 = addMember(sim, "p5", "Elena", { location: { x: 400, y: 66, z: 8 } });

    // Guild players fill up the default 32-chunk / 6-area budget
    await createAreaFlow(sim, p1, { name: "BobMegaFarm", shape: "rect", width: 3, depth: 3, preset: "afk_farm", action: "confirm" }); // 9
    await createAreaFlow(sim, p2, { name: "AliceBase", shape: "rect", width: 3, depth: 3, preset: "work", action: "confirm" }); // 18
    await createAreaFlow(sim, p3, { name: "CarlosFarm", shape: "rect", width: 3, depth: 3, preset: "afk_farm", action: "confirm" }); // 27
    await createAreaFlow(sim, p4, { name: "DianaRedstone", shape: "rect", width: 2, depth: 2, preset: "redstone", action: "confirm" }); // 31

    // Player 5 tries to create a 2x2 base (4 chunks -> 35 > 32) -> rejected cleanly
    await createAreaFlow(sim, p5, { name: "ElenaBase", shape: "rect", width: 2, depth: 2, preset: "work", action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 4);

    // Admin inspects dashboard, revokes InactiveBob's 9-chunk area, and tunes budget to 36 chunks / 7 areas
    const { adminForm } = await openAdminPanelFlow(sim, admin, { closeAfter: true });
    assert.match(adminForm.plainBody, /31/);

    await adminRevokeAreaFlow(sim, admin, "BobMegaFarm", { confirm: true });
    await adminUpdatePolicyFlow(sim, admin, { maxGlobalChunks: 36, maxGlobalAreas: 7 });

    // Player 5 retries -> succeeds cleanly!
    await createAreaFlow(sim, p5, { name: "ElenaBase", shape: "rect", width: 2, depth: 2, preset: "work", action: "confirm" });

    // Verify exact final state: 4 areas (9 + 9 + 4 + 4 = 26 chunks), 100% engine/DP parity
    assert.strictEqual(sim.getAllTickingAreas().length, 4);
    const finalChunks = sim.getAllTickingAreas().reduce((acc, a) => acc + a.chunkCount, 0);
    assert.strictEqual(finalChunks, 26);

    const persisted = readPersistedState(sim);
    assert.strictEqual(persisted.areas.length, 4);
    assert.strictEqual(persisted.areas.some((a) => a.displayName === "BobMegaFarm"), false);
    assert.strictEqual(persisted.areas.some((a) => a.displayName === "ElenaBase"), true);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
