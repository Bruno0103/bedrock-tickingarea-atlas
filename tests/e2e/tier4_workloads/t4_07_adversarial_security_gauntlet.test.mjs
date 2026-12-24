/**
 * Tier 4 — Workload W7: Adversarial Player Security Gauntlet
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
  getAddonCommands,
  assertCoreInvariants,
  assertValidCmdName,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  listMyAreasFlow,
  openAtlasWithItem,
  openAdminPanelFlow,
  adminUpdatePolicyFlow,
  submitAction,
  submitConfirm,
  dismissForm,
  hasButton,
  normalizeText,
} from "../harness/ui_driver.mjs";

test("W7: Adversarial security gauntlet (injections, OOB coords, quota spam, cross-player theft, TOCTOU demotion) fails closed while preserving legitimate areas", async () => {
  const sim = await bootFreshAddon({ allowCheats: false });
  try {
    // Two legitimate players with production areas that MUST remain 100% intact
    const legit1 = addMember(sim, "legit1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const legit2 = addMember(sim, "legit2", "Bob", { location: { x: 96, y: 66, z: 8 } });

    await createAreaFlow(sim, legit1, { name: "AliceLegitFarm", shape: "rect", width: 2, depth: 2, preset: "afk_farm", action: "confirm" });
    await createAreaFlow(sim, legit2, { name: "BobLegitRedstone", shape: "rect", width: 1, depth: 1, preset: "redstone", action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);

    // Two adversarial users: Member attacker & Visitor attacker
    const attacker = addMember(sim, "atk1", "Mallory", { location: { x: 200, y: 66, z: 8 } });
    const visitor = addVisitor(sim, "atk2", "EveVisitor", { location: { x: 300, y: 66, z: 8 } });

    // Attack 1: Visitor has zero admin buttons & cannot escalate
    const visitorMenu = await openAtlasWithItem(sim, visitor);
    assert.strictEqual(hasButton(visitorMenu, "admin_panel"), false);
    assert.strictEqual(hasButton(visitorMenu, "purge_all"), false);
    assert.strictEqual(hasButton(visitorMenu, "quotas_policy"), false);
    await dismissForm(sim, visitor);

    // Attack 2: Cross-player area discovery/theft attempt
    const { listForm: malloryList } = await listMyAreasFlow(sim, attacker);
    const malloryText = normalizeText(
      `${malloryList.plainBody}\n${malloryList.buttons.map((b) => b.plainText).join("\n")}`
    );
    assert.strictEqual(malloryText.includes("alicelegitfarm"), false);
    assert.strictEqual(malloryText.includes("boblegitredstone"), false);

    // Attack 3: Command injection payloads & 300-char UTF-8/emoji name + preload escalation
    await createAreaFlow(sim, attacker, {
      name: 'x"; tickingarea remove_all\n/op Mallory',
      shape: "rect",
      width: 1,
      depth: 1,
      preload: true,
      __rawMode: true,
      action: "confirm",
    });
    await createAreaFlow(sim, attacker, {
      name: "Z".repeat(220) + "💀🔥".repeat(40),
      shape: "rect",
      width: 1,
      depth: 1,
      __rawMode: true,
      action: "confirm",
    });

    // Attack 4: Out-of-bounds coordinates (±30,000,050) & malformed geometry (r=99, NaN, -1, 0x0)
    sim.movePlayer(attacker, { x: 30_000_050, y: 66, z: 0 });
    await createAreaFlow(sim, attacker, { name: "OOBCoord", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(attacker, { x: 200, y: 66, z: 8 });
    for (const bad of [
      { shape: "circle", radius: 99 },
      { shape: "circle", radius: -1 },
      { shape: "circle", radius: Number.NaN },
      { shape: "rect", width: 0, depth: 0 },
    ]) {
      await createAreaFlow(sim, attacker, { name: "BadGeom", ...bad, __rawMode: true, action: "confirm" });
    }

    // Attack 5: Rapid double-open UI lock race
    sim.setFormResponder(attacker.id, () => ({ defer: true }));
    sim.useItem(attacker, "ta:control_atlas");
    sim.useItem(attacker, "ta:control_atlas");
    await sim.tick(4);
    await dismissForm(sim, attacker);

    // Attack 6: Rogue Operator demoted mid-flow (TOCTOU) on Policy Editor & Emergency Purge All
    const rogueOp = addOperator(sim, "rogue_op", "RogueOp", { location: { x: 400, y: 66, z: 8 } });
    await adminUpdatePolicyFlow(
      sim,
      rogueOp,
      { maxGlobalAreas: 50, maxGlobalChunks: 999, maxCircleRadius: 99, __rawMode: true },
      {
        beforeSubmit: async () => {
          sim.setPermission(rogueOp, {
            playerPermissionLevel: PlayerPermissionLevel.Member,
            commandPermissionLevel: CommandPermissionLevel.Any,
          });
        },
      }
    );

    // Re-promote briefly to open panel, then demote right before Emergency Purge All
    sim.setPermission(rogueOp, {
      playerPermissionLevel: PlayerPermissionLevel.Operator,
      commandPermissionLevel: CommandPermissionLevel.Admin,
    });
    const { adminForm } = await openAdminPanelFlow(sim, rogueOp);
    sim.setPermission(rogueOp, {
      playerPermissionLevel: PlayerPermissionLevel.Visitor,
      commandPermissionLevel: CommandPermissionLevel.Any,
    });
    await submitAction(sim, rogueOp, adminForm, "purge_all");
    await sim.tick(4);
    const maybeC1 = sim.getPendingForm(rogueOp.id);
    if (maybeC1 && (maybeC1.kind === "message" || hasButton(maybeC1, "confirm"))) {
      await submitConfirm(sim, rogueOp, maybeC1, true);
      await sim.tick(2);
      const maybeC2 = sim.getPendingForm(rogueOp.id);
      if (maybeC2 && (maybeC2.kind === "message" || hasButton(maybeC2, "confirm"))) {
        await submitConfirm(sim, rogueOp, maybeC2, true);
      }
    }
    await sim.tick(4);

    // Final Security Verification:
    // 1. Both legitimate players' areas are 100% untouched in engine and Dynamic Properties!
    const persisted = readPersistedState(sim);
    const legitNames = persisted.areas.map((a) => a.displayName);
    assert.strictEqual(legitNames.includes("AliceLegitFarm"), true, "Alice's area must survive security gauntlet");
    assert.strictEqual(legitNames.includes("BobLegitRedstone"), true, "Bob's area must survive security gauntlet");

    // 2. Policy was NEVER mutated (or clamped-and-applied) by demoted/OOB TOCTOU patch — defaults must remain intact
    if (persisted.policy) {
      assert.strictEqual(
        persisted.policy.maxGlobalAreas,
        6,
        `TOCTOU demoted policy patch must NOT mutate maxGlobalAreas (expected default 6, got ${persisted.policy.maxGlobalAreas})`
      );
      assert.strictEqual(
        persisted.policy.maxGlobalChunks,
        32,
        `TOCTOU demoted policy patch must NOT mutate maxGlobalChunks (expected default 32, got ${persisted.policy.maxGlobalChunks})`
      );
      assert.strictEqual(
        persisted.policy.maxCircleRadius,
        1,
        `TOCTOU demoted policy patch must NOT mutate maxCircleRadius (expected default 1, got ${persisted.policy.maxCircleRadius})`
      );
    }

    // 3. Every active engine area has valid sanitized cmdName and NO non-admin preload=true
    for (const area of sim.getAllTickingAreas()) {
      assertValidCmdName(area.name);
      assert.strictEqual(area.preload, false, `Non-admin area "${area.name}" must never have preload=true`);
    }

    // 4. Zero injection tokens, zero remove_all, zero /op, zero leading '/' in command log
    for (const cmd of getAddonCommands(sim)) {
      assert.doesNotMatch(cmd.command, /[;\n\r"]/, `Unsafe token leaked into command: "${cmd.command}"`);
      assert.doesNotMatch(cmd.command, /remove_all|\/op/i, `Unauthorized command executed: "${cmd.command}"`);
    }
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
