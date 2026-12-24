/**
 * Tier 4 — Workload W4: 3 Multi-Cycle BDS Restarts + External Console Tamper + Admin Reconciliation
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
  renameAreaFlow,
  removeAreaFlow,
  adminUpdatePolicyFlow,
  adminReconcileFlow,
} from "../harness/ui_driver.mjs";

test("W4: 3 full BDS restart cycles with custom policy, external console tamper, reconciliation, rename & delete", async () => {
  const sim = await bootFreshAddon();
  try {
    // Cycle 1: Create 4 areas across 2 players + custom admin policy
    let admin = addOperator(sim, "op1", "Admin");
    let p1 = addMember(sim, "p1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    let p2 = addMember(sim, "p2", "Bob", { location: { x: 100, y: 66, z: 8 } });

    await adminUpdatePolicyFlow(sim, admin, { maxGlobalChunks: 40 });
    await createAreaFlow(sim, p1, { name: "C1_A", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p1, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "C1_B", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "C1_C", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p2, { x: 140, y: 66, z: 8 });
    await createAreaFlow(sim, p2, { name: "C1_D", shape: "rect", width: 1, depth: 1, action: "confirm" });

    // Restart 1: Verify 100% restoration of 4 areas + custom policy
    await sim.restartServer();
    assert.strictEqual(sim.getAllTickingAreas().length, 4);
    assert.strictEqual(readPersistedState(sim).areas.length, 4);
    assert.strictEqual(readPersistedState(sim).policy.maxGlobalChunks, 40);

    // External console tamper before Restart 2: remove C1_B and add 2 unmanaged console areas
    const c1b = readPersistedState(sim).areas.find((a) => a.displayName === "C1_B");
    sim.consoleRunCommand("minecraft:overworld", `tickingarea remove ${c1b.cmdName}`);
    sim.consoleRunCommand("minecraft:overworld", "tickingarea add 500 0 500 515 0 515 ext_console_1 false");
    sim.consoleRunCommand("minecraft:nether", "tickingarea add 500 0 500 515 0 515 ext_console_2 false");

    // Restart 2 + Admin Reconcile
    await sim.restartServer();
    admin = addOperator(sim, "op1", "Admin");
    await adminReconcileFlow(sim, admin);

    const afterR2 = readPersistedState(sim).areas.map((a) => a.displayName).sort();
    assert.deepStrictEqual(afterR2, ["C1_A", "C1_C", "C1_D"]);
    assert.strictEqual(sim.getAllTickingAreas().length, 5); // 3 managed + 2 unmanaged

    // Player renames C1_A -> C1_A_Renamed and removes C1_C before Restart 3
    p1 = addMember(sim, "p1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    p2 = addMember(sim, "p2", "Bob", { location: { x: 100, y: 66, z: 8 } });
    await renameAreaFlow(sim, p1, "C1_A", { newName: "C1_A_Renamed", newPreset: "work" });
    await removeAreaFlow(sim, p2, "C1_C", { confirm: true });

    // Restart 3: Verify exact final 2 managed + 2 unmanaged areas
    await sim.restartServer();
    const finalManaged = readPersistedState(sim).areas.map((a) => a.displayName).sort();
    assert.deepStrictEqual(finalManaged, ["C1_A_Renamed", "C1_D"]);
    assert.strictEqual(sim.getAllTickingAreas().length, 4); // 2 managed + 2 unmanaged
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
