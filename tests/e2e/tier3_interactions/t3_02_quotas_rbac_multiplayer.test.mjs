/**
 * Tier 3 — Pairwise Interaction: Multi-Player Quotas + Admin RBAC & Policy Changes (4 tests)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  addOperator,
  readPersistedState,
  getAddonCommands,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  removeAreaFlow,
  adminUpdatePolicyFlow,
  adminRevokeAreaFlow,
} from "../harness/ui_driver.mjs";

test("T3-05: Multi-player 32-chunk budget exhaustion + Admin revoke & quota raise unblocks 4th player", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p1 = addMember(sim, "p1", "P1", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "P2", { location: { x: 100, y: 66, z: 8 } });
    const p3 = addMember(sim, "p3", "P3", { location: { x: 200, y: 66, z: 8 } });
    const p4 = addMember(sim, "p4", "P4", { location: { x: 300, y: 66, z: 8 } });

    await createAreaFlow(sim, p1, { name: "P1_Big", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 9
    await createAreaFlow(sim, p2, { name: "P2_Big", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 18
    await createAreaFlow(sim, p3, { name: "P3_Big", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 27
    sim.movePlayer(p3, { x: 200, y: 66, z: 80 });
    await createAreaFlow(sim, p3, { name: "P3_Small", shape: "rect", width: 1, depth: 3, action: "confirm" }); // 30 (p3: 12/12)

    // P4 tries 2x2 (4 chunks -> 34 > 32) -> rejected
    await createAreaFlow(sim, p4, { name: "P4_Base", shape: "rect", width: 2, depth: 2, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 4);

    // Admin revokes P1_Big (frees 9 chunks) AND raises maxGlobalChunks to 40
    await adminRevokeAreaFlow(sim, admin, "P1_Big", { confirm: true });
    await adminUpdatePolicyFlow(sim, admin, { maxGlobalChunks: 40 });

    // P4 retries -> succeeds!
    await createAreaFlow(sim, p4, { name: "P4_Base", shape: "rect", width: 2, depth: 2, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 4);
    assert.ok(readPersistedState(sim).areas.some((a) => a.displayName === "P4_Base"));
  } finally {
    sim.shutdown();
  }
});

test("T3-06: Admin disables allowPlayerCreation mid-session — Member blocked while Admin still allowed", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 200, y: 66, z: 8 } });
    const member = addMember(sim, "m1", "Member", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, member, { name: "BeforeLock", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    await adminUpdatePolicyFlow(sim, admin, { allowPlayerCreation: false });

    sim.movePlayer(member, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, member, { name: "BlockedAfterLock", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    // Admin can still create even when allowPlayerCreation === false
    await createAreaFlow(sim, admin, { name: "AdminOverrideArea", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);
  } finally {
    sim.shutdown();
  }
});

test("T3-07: Admin toggles allowPlayerPreload=true -> Member preload=true propagates to /tickingarea add ... true", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const member = addMember(sim, "m1", "PreloadMember", { location: { x: 8, y: 66, z: 8 } });

    await adminUpdatePolicyFlow(sim, admin, { allowPlayerPreload: true });
    await createAreaFlow(sim, member, {
      name: "PreloadedFarm",
      shape: "rect",
      width: 1,
      depth: 1,
      preload: true,
      action: "confirm",
    });

    const areas = sim.getAllTickingAreas();
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].preload, true);
    assert.strictEqual(readPersistedState(sim).areas[0].preload, true);
    const addCmd = getAddonCommands(sim).find((c) => c.command.startsWith("tickingarea add "));
    assert.ok(addCmd.command.trim().endsWith(" true"), `Expected preload=true command, got "${addCmd.command}"`);
  } finally {
    sim.shutdown();
  }
});

test("T3-08: Admin lowers quotas below current usage — existing areas preserved, new blocked until freed", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p1 = addMember(sim, "p1", "P1", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "P2", { location: { x: 100, y: 66, z: 8 } });

    await createAreaFlow(sim, p1, { name: "KeepA", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 4
    sim.movePlayer(p1, { x: 48, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "KeepB", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 8
    await createAreaFlow(sim, p2, { name: "KeepC", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 12

    // Lower quotas below current 3 areas / 12 chunks
    await adminUpdatePolicyFlow(sim, admin, { maxGlobalAreas: 2, maxGlobalChunks: 8 });
    assert.strictEqual(sim.getAllTickingAreas().length, 3, "Lowering quotas must NOT delete existing active areas");

    // New creation is blocked while over lowered quota
    sim.movePlayer(p2, { x: 160, y: 66, z: 8 });
    await createAreaFlow(sim, p2, { name: "BlockedOver", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 3);

    // Free 2 areas -> down to 1 area (4 chunks); now a 2x2 (4 chunks = 8 total, 2 areas) succeeds!
    await removeAreaFlow(sim, p1, "KeepA", { confirm: true });
    await removeAreaFlow(sim, p1, "KeepB", { confirm: true });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    await createAreaFlow(sim, p2, { name: "NowFits", shape: "rect", width: 2, depth: 2, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);
  } finally {
    sim.shutdown();
  }
});
