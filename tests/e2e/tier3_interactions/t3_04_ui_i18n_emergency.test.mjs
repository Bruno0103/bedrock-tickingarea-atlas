/**
 * Tier 3 — Pairwise Interaction: i18n Parity + Dual Trigger/UserBusy + Emergency Purge + Backpressure (4 tests)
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
  removeAreaFlow,
  highlightAreaFlow,
  switchLocaleFlow,
  openAdminPanelFlow,
  adminPurgeAllFlow,
  adminRevokeAreaFlow,
} from "../harness/ui_driver.mjs";

test("T3-13: pt_BR vs en_US full creation & admin dashboard parity with consistent RAM estimation", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, admin, { name: "AreaPT", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 4 chunks = 20 MB

    const { adminForm: ptDash } = await openAdminPanelFlow(sim, admin, { closeAfter: true });
    assert.match(ptDash.plainBody, /20/);

    await switchLocaleFlow(sim, admin, "en_US");
    sim.movePlayer(admin, { x: 64, y: 66, z: 8 });
    await createAreaFlow(sim, admin, { name: "AreaEN", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 8 chunks = 40 MB

    const { adminForm: enDash } = await openAdminPanelFlow(sim, admin, { closeAfter: true });
    assert.match(enDash.plainBody, /40/);
    assert.strictEqual(sim.getAllTickingAreas().length, 2);
  } finally {
    sim.shutdown();
  }
});

test("T3-14: /ta:atlas command with UserBusy retry -> create -> ta:control_atlas item -> remove parity", async () => {
  const sim = await bootFreshAddon({ allowCheats: false });
  try {
    const p = addMember(sim, "m1", "DualEntryUser", { location: { x: 8, y: 66, z: 8 } });
    // Simulate player chat open causing UserBusy on first /ta:atlas form attempt
    sim.setPlayerBusyOnce(p.id, 1);

    await createAreaFlow(sim, p, {
      via: "command",
      name: "CmdCreatedFarm",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "afk_farm",
      action: "confirm",
    });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    // Remove the command-created area using the survival item entrypoint
    await removeAreaFlow(sim, p, "CmdCreatedFarm", { via: "item", confirm: true });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T3-15: Emergency Purge All while players have active previews & highlights stops highlights cleanly", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 80, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "ActiveA", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pB, { name: "ActiveB", shape: "rect", width: 1, depth: 1, action: "confirm" });

    // Start active highlight on ActiveA right before Admin executes Emergency Purge All
    await highlightAreaFlow(sim, pA, "ActiveA");
    await adminPurgeAllFlow(sim, admin, { confirmFirst: true, confirmSecond: true });

    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);

    // Active highlight targeting purged area must stop cleanly
    const countAfterPurge = sim.getParticleLog().length;
    await sim.tick(30);
    assert.strictEqual(sim.getParticleLog().length, countAfterPurge);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T3-16: Pub/Sub flood interleaved with player confirm & admin revoke completes both domain actions accurately", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 80, y: 66, z: 8 } });
    const flooders = Array.from({ length: 5 }, (_, i) =>
      addMember(sim, `fl_${i}`, `Flood${i}`, { location: { x: 200 + i * 32, y: 66, z: 8 } })
    );
    for (const f of flooders) sim.setFormResponder(f.id, () => ({ canceled: true }));

    await createAreaFlow(sim, pB, { name: "RevokeTarget", shape: "rect", width: 1, depth: 1, action: "confirm" });

    // Burst UI events concurrently with Alice creating & Admin revoking
    for (let r = 0; r < 12; r++) {
      for (const f of flooders) sim.useItem(f, "ta:control_atlas");
    }

    await createAreaFlow(sim, pA, { name: "UnderLoad", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await adminRevokeAreaFlow(sim, admin, "RevokeTarget", { confirm: true });

    const finalNames = readPersistedState(sim).areas.map((a) => a.displayName);
    assert.deepStrictEqual(finalNames, ["UnderLoad"]);
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
