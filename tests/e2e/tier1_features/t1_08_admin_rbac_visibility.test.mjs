/**
 * Tier 1 — Admin RBAC Visibility & Permission Detection (5 tests — F09, F16)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  PlayerPermissionLevel,
  CommandPermissionLevel,
} from "../harness/sim_controller.mjs";
import { bootFreshAddon, addMember, addVisitor, addOperator } from "../harness/e2e_helpers.mjs";
import {
  openAtlasWithItem,
  hasButton,
  submitAction,
  waitForForm,
  dismissForm,
} from "../harness/ui_driver.mjs";

test("T1-08-01: Operator (PlayerPermissionLevel.Operator) sees Admin Control Panel button & opens Dashboard", async () => {
  const sim = await bootFreshAddon();
  try {
    const op = addOperator(sim, "op1", "ServerOp");
    const menu = await openAtlasWithItem(sim, op);
    assert.strictEqual(hasButton(menu, "admin_panel"), true, "Operator must see Admin Panel button");

    await submitAction(sim, op, menu, "admin_panel");
    const dashboard = await waitForForm(sim, op);
    assert.strictEqual(dashboard.kind, "action");
    assert.strictEqual(hasButton(dashboard, "quotas_policy"), true);
    await dismissForm(sim, op);
  } finally {
    sim.shutdown();
  }
});

test("T1-08-02: CommandPermissionLevel.GameDirectors grants Admin Control Panel visibility", async () => {
  const sim = await bootFreshAddon();
  try {
    const director = sim.addPlayer({
      id: "gd1",
      name: "Director",
      playerPermissionLevel: PlayerPermissionLevel.Custom,
      commandPermissionLevel: CommandPermissionLevel.GameDirectors,
    });
    const menu = await openAtlasWithItem(sim, director);
    assert.strictEqual(hasButton(menu, "admin_panel"), true, "GameDirectors must see Admin Panel button");

    await submitAction(sim, director, menu, "admin_panel");
    const dashboard = await waitForForm(sim, director);
    assert.strictEqual(dashboard.kind, "action");
    await dismissForm(sim, director);
  } finally {
    sim.shutdown();
  }
});

test("T1-08-03: Member carrying configured admin tag (ta_admin) sees Admin Panel", async () => {
  const sim = await bootFreshAddon();
  try {
    const taggedAdmin = addMember(sim, "ta1", "TaggedAdmin", { tags: ["ta_admin"] });
    const menu = await openAtlasWithItem(sim, taggedAdmin);
    assert.strictEqual(hasButton(menu, "admin_panel"), true, "Player with ta_admin tag must see Admin Panel");
    await dismissForm(sim, taggedAdmin);
  } finally {
    sim.shutdown();
  }
});

test("T1-08-04: Standard Member (Member / Any / no admin tag) NEVER sees Admin Panel button", async () => {
  const sim = await bootFreshAddon();
  try {
    const member = addMember(sim, "m1", "RegularPlayer");
    const menu = await openAtlasWithItem(sim, member);
    assert.strictEqual(
      hasButton(menu, "admin_panel"),
      false,
      `Standard Member must NEVER see Admin Panel button. Buttons: ${JSON.stringify(menu.buttons.map((b) => b.plainText))}`
    );
    await dismissForm(sim, member);
  } finally {
    sim.shutdown();
  }
});

test("T1-08-05: Visitor (Visitor / Any) NEVER sees Admin Panel button and never relies on player.isOp", async () => {
  const sim = await bootFreshAddon();
  try {
    const visitor = addVisitor(sim, "v1", "GuestVisitor");
    assert.strictEqual(visitor.isOp, undefined, "Simulator must omit removed 1.x player.isOp");
    const menu = await openAtlasWithItem(sim, visitor);
    assert.strictEqual(hasButton(menu, "admin_panel"), false, "Visitor must NEVER see Admin Panel button");
    await dismissForm(sim, visitor);
  } finally {
    sim.shutdown();
  }
});
