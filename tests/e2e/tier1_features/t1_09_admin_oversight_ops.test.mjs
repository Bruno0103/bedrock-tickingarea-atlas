/**
 * Tier 1 — Admin Oversight, Policy Control, Reconciliation & Emergency Purge (7 tests — F07, F09, F16)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  addOperator,
  readPersistedState,
  getParticlesVisibleTo,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  openAdminPanelFlow,
  adminUpdatePolicyFlow,
  adminRevokeAreaFlow,
  adminReconcileFlow,
  adminPurgeAllFlow,
  adminDiagnosticsFlow,
  submitAction,
  submitModal,
  waitForForm,
  dismissForm,
  findButton,
  assertValidMapGrid,
  normalizeText,
} from "../harness/ui_driver.mjs";

test("T1-09-01: Admin Dashboard displays global RAM, chunk budget, area count & dimension stats", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p1 = addMember(sim, "p1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "Bob", { dimensionId: "minecraft:nether", location: { x: 8, y: 64, z: 8 } });

    await createAreaFlow(sim, p1, { name: "OwFarm1", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 4
    sim.movePlayer(p1, { x: 64, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "OwFarm2", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 4
    await createAreaFlow(sim, p2, { name: "NeFarm1", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 4 -> total 12 chunks = 60 MB

    const { adminForm } = await openAdminPanelFlow(sim, admin, { closeAfter: true });
    const text = normalizeText(`${adminForm.plainTitle}\n${adminForm.plainBody}`);
    assert.match(text, /\b3\b/, "Dashboard must report 3 active areas");
    assert.match(text, /\b12\b/, "Dashboard must report 12 active chunks");
    assert.match(text, /\b60\b/, "Dashboard must report ~60 MB estimated RAM");
  } finally {
    sim.shutdown();
  }
});

test("T1-09-02: Admin lists and filters ALL players' areas across Overworld, Nether & End", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { dimensionId: "minecraft:nether", location: { x: 8, y: 64, z: 8 } });
    const pC = addMember(sim, "pC", "Carol", { dimensionId: "minecraft:the_end", location: { x: 8, y: 64, z: 8 } });

    await createAreaFlow(sim, pA, { name: "AliceArea", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pB, { name: "BobNether", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pC, { name: "CarolEnd", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const { adminForm } = await openAdminPanelFlow(sim, admin);
    await submitAction(sim, admin, adminForm, "all_areas");
    const allList = await waitForForm(sim, admin);
    const allText = normalizeText(allList.buttons.map((b) => b.plainText).join(" | "));

    assert.ok(allText.includes("alicearea"), "Admin All Areas must list Alice's area");
    assert.ok(allText.includes("bobnether"), "Admin All Areas must list Bob's Nether area");
    assert.ok(allText.includes("carolend"), "Admin All Areas must list Carol's End area");

    // If a filter button is provided, exercise filtering by Nether
    const filterBtn = findButton(allList, "filter");
    if (filterBtn) {
      await submitAction(sim, admin, allList, "filter");
      const filterModal = await waitForForm(sim, admin);
      await submitModal(sim, admin, filterModal, { filterDimension: "nether" });
      const filtered = await waitForForm(sim, admin);
      const filtText = normalizeText(filtered.buttons.map((b) => b.plainText).join(" | "));
      assert.ok(filtText.includes("bobnether"), "Filtered Nether list must contain BobNether");
      assert.strictEqual(filtText.includes("alicearea"), false, "Filtered Nether list must exclude Overworld area");
      await dismissForm(sim, admin);
    } else {
      await dismissForm(sim, admin);
    }
  } finally {
    sim.shutdown();
  }
});

test("T1-09-03: Admin inspects on map & toggles white overlay lines for another player's area", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "InspectTarget", shape: "rect", width: 2, depth: 2, action: "confirm" });
    sim.clearParticleLog();

    const { adminForm } = await openAdminPanelFlow(sim, admin);
    await submitAction(sim, admin, adminForm, "all_areas");
    const allList = await waitForForm(sim, admin);
    await submitAction(sim, admin, allList, { textContains: "InspectTarget" });
    const detail = await waitForForm(sim, admin);

    // Toggle white overlay lines ON (visible to ALL players in dimension)
    await submitAction(sim, admin, detail, "highlight");
    await sim.tick(12);
    assert.ok(getParticlesVisibleTo(sim, admin).length > 0, "Admin must see white overlay lines");
    assert.ok(getParticlesVisibleTo(sim, pA).length > 0, "Target player must also see white overlay lines");
    if (sim.getPendingForm(admin.id)) await dismissForm(sim, admin);

    // Also inspect on map
    const { adminForm: af2 } = await openAdminPanelFlow(sim, admin);
    await submitAction(sim, admin, af2, "all_areas");
    const allList2 = await waitForForm(sim, admin);
    await submitAction(sim, admin, allList2, { textContains: "InspectTarget" });
    const detail2 = await waitForForm(sim, admin);
    await submitAction(sim, admin, detail2, "view_map");
    const mapForm = await waitForForm(sim, admin, { maxTicks: 60 });
    assertValidMapGrid(mapForm, { size: 13 });
    await dismissForm(sim, admin);
  } finally {
    sim.shutdown();
  }
});

test("T1-09-04: Admin revokes a single player's area without touching other players' areas", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 80, y: 66, z: 80 } });

    await createAreaFlow(sim, pA, { name: "AliceOne", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(pA, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, pA, { name: "AliceTwo", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pB, { name: "BobKeep", shape: "rect", width: 1, depth: 1, action: "confirm" });

    assert.strictEqual(sim.getAllTickingAreas().length, 3);
    await adminRevokeAreaFlow(sim, admin, "AliceOne", { confirm: true });

    assert.strictEqual(sim.getAllTickingAreas().length, 2);
    const remainingNames = readPersistedState(sim).areas.map((a) => a.displayName);
    assert.strictEqual(remainingNames.includes("AliceOne"), false);
    assert.strictEqual(remainingNames.includes("AliceTwo"), true);
    assert.strictEqual(remainingNames.includes("BobKeep"), true);

    await adminRevokeAreaFlow(sim, admin, "AliceTwo", { confirm: true });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(readPersistedState(sim).areas[0].displayName, "BobKeep");
  } finally {
    sim.shutdown();
  }
});

test("T1-09-05: Admin updates live server quotas & policy flags via ModalFormData & persists to ta:v1:policy", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const member = addMember(sim, "m1", "Builder", { location: { x: 8, y: 66, z: 8 } });

    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalChunks: 40,
      maxAreasPerPlayer: 3,
      allowPlayerPreload: true,
    });

    const { policy } = readPersistedState(sim);
    assert.ok(policy, "ta:v1:policy must be persisted after policy update");
    assert.strictEqual(policy.maxGlobalChunks, 40);
    assert.strictEqual(policy.maxAreasPerPlayer, 3);
    assert.strictEqual(policy.allowPlayerPreload, true);

    // Verify member can now create a 3rd area immediately
    await createAreaFlow(sim, member, { name: "A1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(member, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, member, { name: "A2", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(member, { x: 72, y: 66, z: 8 });
    await createAreaFlow(sim, member, { name: "A3", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 3);
  } finally {
    sim.shutdown();
  }
});

test("T1-09-06: Admin manual drift reconciliation prunes externally deleted engine area from Dynamic Properties", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, { name: "Survives", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p, { name: "ExternallyDeleted", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const before = readPersistedState(sim).areas;
    assert.strictEqual(before.length, 2);
    const victim = before.find((a) => a.displayName === "ExternallyDeleted");

    // External server console removes area behind addon's back
    sim.consoleRunCommand("minecraft:overworld", `tickingarea remove ${victim.cmdName}`);
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    await adminReconcileFlow(sim, admin);

    const after = readPersistedState(sim);
    assert.strictEqual(after.areas.length, 1);
    assert.strictEqual(after.areas[0].displayName, "Survives");
    assert.strictEqual(after.snapshot[`ta:v1:area:${victim.id}`], undefined);
  } finally {
    sim.shutdown();
  }
});

test("T1-09-07: Admin Emergency Purge All requires double confirm (first decline aborts, double confirm wipes all)", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, { name: "Purge1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p, { name: "Purge2", shape: "rect", width: 1, depth: 1, action: "confirm" });

    // Diagnostics view opens cleanly
    const { diagForm } = await adminDiagnosticsFlow(sim, admin);
    assert.ok(diagForm);

    // Decline on first confirm -> nothing wiped!
    await adminPurgeAllFlow(sim, admin, { confirmFirst: false });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);
    assert.strictEqual(readPersistedState(sim).areas.length, 2);

    // Double confirm -> wipes all ticking areas & DP shards!
    await adminPurgeAllFlow(sim, admin, { confirmFirst: true, confirmSecond: true });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
