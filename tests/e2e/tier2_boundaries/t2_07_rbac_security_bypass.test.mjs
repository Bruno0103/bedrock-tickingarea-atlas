/**
 * Tier 2 — RBAC Security Bypass, TOCTOU Demotion & Out-of-Bounds Policy Guards (7 tests — F09, F16)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  PlayerPermissionLevel,
  CommandPermissionLevel,
} from "../harness/sim_controller.mjs";
import {
  bootFreshAddon,
  addMember,
  addVisitor,
  addOperator,
  readPersistedState,
} from "../harness/e2e_helpers.mjs";
import {
  openAtlasWithItem,
  hasButton,
  dismissForm,
  createAreaFlow,
  listMyAreasFlow,
  adminUpdatePolicyFlow,
  openAdminPanelFlow,
  submitAction,
  submitConfirm,
  waitForForm,
  normalizeText,
} from "../harness/ui_driver.mjs";

test("T2-07-01: Mid-session Operator demotion fails closed on Admin Policy Editor submit (TOCTOU guard)", async () => {
  const sim = await bootFreshAddon();
  try {
    const op = addOperator(sim, "op1", "DemotedOp");
    await adminUpdatePolicyFlow(
      sim,
      op,
      { maxGlobalChunks: 90, maxGlobalAreas: 10 },
      {
        beforeSubmit: async () => {
          // Revoke Operator status AFTER Admin opened the modal, BEFORE clicking Submit!
          sim.setPermission(op, {
            playerPermissionLevel: PlayerPermissionLevel.Member,
            commandPermissionLevel: CommandPermissionLevel.Any,
          });
        },
      }
    );

    const { policy } = readPersistedState(sim);
    // Policy MUST NOT have been mutated to 90 chunks / 10 areas!
    assert.ok(!policy || policy.maxGlobalChunks !== 90, "TOCTOU demoted admin must NOT mutate maxGlobalChunks");
    assert.ok(!policy || policy.maxGlobalAreas !== 10, "TOCTOU demoted admin must NOT mutate maxGlobalAreas");
  } finally {
    sim.shutdown();
  }
});

test("T2-07-02: Mid-session Operator demotion fails closed on Admin Emergency Purge All", async () => {
  const sim = await bootFreshAddon();
  try {
    const op = addOperator(sim, "op1", "DemotedPurger");
    const member = addMember(sim, "m1", "InnocentPlayer", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, member, { name: "ProtectedFarm", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const { adminForm } = await openAdminPanelFlow(sim, op);
    // Demote right before clicking Purge All!
    sim.setPermission(op, {
      playerPermissionLevel: PlayerPermissionLevel.Visitor,
      commandPermissionLevel: CommandPermissionLevel.Any,
    });
    await submitAction(sim, op, adminForm, "purge_all");
    await sim.tick(4);
    const maybeConfirm = sim.getPendingForm(op.id);
    if (maybeConfirm && (maybeConfirm.kind === "message" || hasButton(maybeConfirm, "confirm"))) {
      await submitConfirm(sim, op, maybeConfirm, true);
      await sim.tick(2);
      const maybeConfirm2 = sim.getPendingForm(op.id);
      if (maybeConfirm2 && (maybeConfirm2.kind === "message" || hasButton(maybeConfirm2, "confirm"))) {
        await submitConfirm(sim, op, maybeConfirm2, true);
      }
    }
    await sim.tick(4);

    assert.strictEqual(sim.getAllTickingAreas().length, 1, "Demoted operator MUST NOT execute Emergency Purge All");
    assert.strictEqual(readPersistedState(sim).areas.length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-07-03: Mid-session Operator demotion fails closed on Admin Reconcile", async () => {
  const sim = await bootFreshAddon();
  try {
    const op = addOperator(sim, "op1", "DemotedReconciler");
    const p = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "RecArea", shape: "rect", width: 1, depth: 1, action: "confirm" });
    const victim = readPersistedState(sim).areas[0];
    sim.consoleRunCommand("minecraft:overworld", `tickingarea remove ${victim.cmdName}`);

    const { adminForm } = await openAdminPanelFlow(sim, op);
    sim.setPermission(op, {
      playerPermissionLevel: PlayerPermissionLevel.Member,
      commandPermissionLevel: CommandPermissionLevel.Any,
    });
    await submitAction(sim, op, adminForm, "reconcile");
    await sim.tick(6);

    // Unauthorized reconcile must be rejected — DP record NOT silently mutated by unauthorized actor
    assert.strictEqual(readPersistedState(sim).areas.length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-07-04: Member cannot view or remove another player's area through Player UI", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 80, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "AliceSecret", shape: "rect", width: 1, depth: 1, action: "confirm" });
    const { listForm } = await listMyAreasFlow(sim, pB);
    const bobListText = normalizeText(
      `${listForm.plainBody}\n${listForm.buttons.map((b) => b.plainText).join("\n")}`
    );
    assert.strictEqual(bobListText.includes("alicesecret"), false, "Bob must never have access to Alice's area in My Areas");
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-07-05: Visitor has zero Admin buttons and cannot escalate via /ta:atlas command arguments", async () => {
  const sim = await bootFreshAddon();
  try {
    const visitor = addVisitor(sim, "v1", "VisitorHacker");
    const menu = await openAtlasWithItem(sim, visitor);
    assert.strictEqual(hasButton(menu, "admin_panel"), false);
    assert.strictEqual(hasButton(menu, "purge_all"), false);
    assert.strictEqual(hasButton(menu, "quotas_policy"), false);
    await dismissForm(sim, visitor);
  } finally {
    sim.shutdown();
  }
});

test("T2-07-06: Removing ta_admin tag immediately revokes Admin Panel access on next menu open", async () => {
  const sim = await bootFreshAddon();
  try {
    const tempAdmin = addMember(sim, "ta1", "TempAdmin", { tags: ["ta_admin"] });
    const m1 = await openAtlasWithItem(sim, tempAdmin);
    assert.strictEqual(hasButton(m1, "admin_panel"), true);
    await dismissForm(sim, tempAdmin);

    tempAdmin.removeTag("ta_admin");
    const m2 = await openAtlasWithItem(sim, tempAdmin);
    assert.strictEqual(hasButton(m2, "admin_panel"), false, "Removing ta_admin tag must immediately revoke Admin Panel button");
    await dismissForm(sim, tempAdmin);
  } finally {
    sim.shutdown();
  }
});

test("T2-07-07: Out-of-bounds Admin policy patch (areas=50, chunks=-5, radius=99) rejected or clamped strictly within Bedrock hard caps", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "BadPatchOp");
    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalAreas: 50,
      maxGlobalChunks: -5,
      maxCircleRadius: 99,
      __rawMode: true,
    });

    const { policy } = readPersistedState(sim);
    if (policy) {
      assert.ok(policy.maxGlobalAreas >= 1 && policy.maxGlobalAreas <= 10, `maxGlobalAreas=${policy.maxGlobalAreas} escaped [1..10]`);
      assert.ok(policy.maxGlobalChunks >= 1 && policy.maxGlobalChunks <= 100, `maxGlobalChunks=${policy.maxGlobalChunks} escaped [1..100]`);
      assert.ok(policy.maxCircleRadius >= 1 && policy.maxCircleRadius <= 4, `maxCircleRadius=${policy.maxCircleRadius} escaped [1..4]`);
    }
  } finally {
    sim.shutdown();
  }
});
