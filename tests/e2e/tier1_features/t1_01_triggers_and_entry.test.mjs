/**
 * Tier 1 — Triggers & Entrypoints (6 tests — F13, F18)
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { CommandPermissionLevel } from "../harness/sim_controller.mjs";
import { bootFreshAddon, addMember, addOperator, assertCoreInvariants } from "../harness/e2e_helpers.mjs";
import {
  openAtlasWithItem,
  openAtlasWithCommand,
  hasButton,
  dismissForm,
  adminUpdatePolicyFlow,
} from "../harness/ui_driver.mjs";
import { BP_DIR, fileExists, readJson } from "../harness/static_audit.mjs";

test("T1-01-01: Survival trigger item ta:control_atlas opens main menu on itemUse", async () => {
  const sim = await bootFreshAddon();
  try {
    const member = addMember(sim, "m1", "Steve");
    const menu = await openAtlasWithItem(sim, member, "ta:control_atlas");

    assert.strictEqual(menu.kind, "action");
    assert.strictEqual(hasButton(menu, "create_area"), true);
    assert.strictEqual(hasButton(menu, "view_map"), true);
    assert.strictEqual(hasButton(menu, "my_areas"), true);
    assert.strictEqual(hasButton(menu, "admin_panel"), false);

    // Dismissing releases UI lock so player can immediately reopen
    await dismissForm(sim, member);
    const reopened = await openAtlasWithItem(sim, member, "ta:control_atlas");
    assert.strictEqual(reopened.kind, "action");
    await dismissForm(sim, member);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-01-02: Unrelated item use (minecraft:compass, minecraft:stick) is ignored", async () => {
  const sim = await bootFreshAddon();
  try {
    const member = addMember(sim, "m1", "Alex");
    const formsBefore = sim.getFormHistory().length;
    const cmdsBefore = sim.getCommandLog().length;

    sim.useItem(member, "minecraft:compass");
    sim.useItem(member, "minecraft:stick");
    await sim.tick(6);

    assert.strictEqual(sim.getFormHistory().length, formsBefore);
    assert.strictEqual(sim.getCommandLog().length, cmdsBefore);
    assert.strictEqual(sim.getPendingForm(member.id), null);
  } finally {
    sim.shutdown();
  }
});

test("T1-01-03: Custom command /ta:atlas registered at startup with cheatsRequired: false", async () => {
  const sim = await bootFreshAddon({ allowCheats: false });
  try {
    const registered = sim.getRegisteredCommands();
    const cmd = registered["ta:atlas"];
    assert.ok(cmd, `Expected "ta:atlas" to be registered at startup. Got: ${Object.keys(registered)}`);
    assert.strictEqual(cmd.cheatsRequired, false);
    assert.strictEqual(cmd.permissionLevel, CommandPermissionLevel.Any);
  } finally {
    sim.shutdown();
  }
});

test("T1-01-04: Executing /ta:atlas opens the same control UI as ta:control_atlas with allow-cheats=false", async () => {
  const sim = await bootFreshAddon({ allowCheats: false });
  try {
    const member = addMember(sim, "m1", "MemberCmd");
    const viaItem = await openAtlasWithItem(sim, member);
    const itemButtons = viaItem.buttons.map((b) => b.plainText);
    await dismissForm(sim, member);

    const viaCmd = await openAtlasWithCommand(sim, member, "ta:atlas");
    const cmdButtons = viaCmd.buttons.map((b) => b.plainText);
    await dismissForm(sim, member);

    assert.deepStrictEqual(cmdButtons, itemButtons);
    assert.strictEqual(hasButton(viaCmd, "create_area"), true);
    assert.strictEqual(hasButton(viaCmd, "view_map"), true);
    assert.strictEqual(hasButton(viaCmd, "my_areas"), true);
  } finally {
    sim.shutdown();
  }
});

test("T1-01-05: Optional first-join starter item grant gives ta:control_atlas once on initialSpawn", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    await adminUpdatePolicyFlow(sim, admin, { giveStarterItem: true });

    const newcomer = addMember(sim, "new1", "Newcomer", { initialSpawn: true });
    await sim.tick(4);

    const countAtlas = (player) => {
      const inv = player.getComponent("minecraft:inventory").container;
      let total = 0;
      for (let i = 0; i < inv.size; i++) {
        const it = inv.getItem(i);
        if (it && it.typeId === "ta:control_atlas") total += it.amount;
      }
      return total;
    };

    assert.strictEqual(countAtlas(newcomer), 1);

    // Respawn (initialSpawn: false) MUST NOT duplicate starter item
    sim.respawnPlayer(newcomer);
    await sim.tick(4);
    assert.strictEqual(countAtlas(newcomer), 1);

    // Disable giveStarterItem and verify next new player receives 0 items
    await adminUpdatePolicyFlow(sim, admin, { giveStarterItem: false });
    const later = addMember(sim, "new2", "LaterPlayer", { initialSpawn: true });
    await sim.tick(4);
    assert.strictEqual(countAtlas(later), 0);
  } finally {
    sim.shutdown();
  }
});

test("T1-01-06: Survival crafting recipe & item JSON schema valid for Bedrock 26.70", () => {
  const itemPath = path.join(BP_DIR, "items", "control_atlas.json");
  const recipePath = path.join(BP_DIR, "recipes", "control_atlas.json");

  assert.strictEqual(fileExists(itemPath), true, `Missing item JSON: ${itemPath}`);
  assert.strictEqual(fileExists(recipePath), true, `Missing recipe JSON: ${recipePath}`);

  const itemJson = readJson(itemPath);
  const mcItem = itemJson["minecraft:item"];
  assert.ok(mcItem, "Item JSON missing minecraft:item root");
  assert.strictEqual(mcItem.description?.identifier, "ta:control_atlas");
  assert.strictEqual(mcItem.components?.["minecraft:max_stack_size"], 1);
  assert.ok(mcItem.components?.["minecraft:icon"], "Item JSON missing minecraft:icon component");

  const recipeJson = readJson(recipePath);
  const shaped = recipeJson["minecraft:recipe_shaped"];
  assert.ok(shaped, "Recipe JSON must define minecraft:recipe_shaped");
  assert.strictEqual(shaped.result?.item, "ta:control_atlas");
  const ingredients = Object.values(shaped.key ?? {}).map((v) => v.item ?? v);
  assert.ok(
    ingredients.some((i) => String(i).includes("compass")),
    "Survival recipe must include compass"
  );
  assert.ok(
    ingredients.some((i) => String(i).includes("redstone")),
    "Survival recipe must include redstone"
  );
  assert.ok(
    ingredients.some((i) => String(i).includes("paper")),
    "Survival recipe must include paper"
  );
});
