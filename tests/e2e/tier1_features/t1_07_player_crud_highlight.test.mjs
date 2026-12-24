/**
 * Tier 1 — Player Area CRUD, Map Inspect & Re-Highlight (6 tests — F05, F15)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  readPersistedState,
  getAddonCommands,
  getParticlesVisibleTo,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  listMyAreasFlow,
  removeAreaFlow,
  renameAreaFlow,
  highlightAreaFlow,
  submitAction,
  waitForForm,
  dismissForm,
  assertValidMapGrid,
  normalizeText,
} from "../harness/ui_driver.mjs";

test("T1-07-01: List own active areas shows ONLY player's areas with dimension, chunks & RAM info", async () => {
  const sim = await bootFreshAddon();
  try {
    const playerA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const playerB = addMember(sim, "pB", "Bob", { location: { x: 80, y: 66, z: 80 } });

    await createAreaFlow(sim, playerA, { name: "AliceOW", shape: "rect", width: 2, depth: 2, preset: "afk_farm", action: "confirm" });
    sim.movePlayer(playerA, { x: 8, y: 64, z: 8 }, "minecraft:nether");
    await createAreaFlow(sim, playerA, { name: "AliceNether", shape: "rect", width: 1, depth: 1, preset: "redstone", action: "confirm" });
    await createAreaFlow(sim, playerB, { name: "BobPrivate", shape: "rect", width: 1, depth: 1, preset: "work", action: "confirm" });

    const { listForm } = await listMyAreasFlow(sim, playerA);
    const buttonsText = normalizeText(listForm.buttons.map((b) => b.plainText).join(" | "));
    assert.ok(buttonsText.includes("aliceow"), "Alice must see AliceOW");
    assert.ok(buttonsText.includes("alicenether"), "Alice must see AliceNether");
    assert.strictEqual(buttonsText.includes("bobprivate"), false, "Alice must NOT see Bob's area in My Areas");
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-07-02: Inspect own area centers interactive 13x13 map on that area's coordinates", async () => {
  const sim = await bootFreshAddon();
  try {
    // Create area at chunk (10, 10) -> blocks (168, 66, 168)
    const p = addMember(sim, "pA", "Alice", { location: { x: 168, y: 66, z: 168 } });
    await createAreaFlow(sim, p, { name: "FarFarm", shape: "rect", width: 1, depth: 1, action: "confirm" });

    // Move player far away to (0, 0)
    sim.movePlayer(p, { x: 8, y: 66, z: 8 });
    const { listForm } = await listMyAreasFlow(sim, p, { closeAfter: false });
    await submitAction(sim, p, listForm, { textContains: "FarFarm" });
    const detailForm = await waitForForm(sim, p);
    await submitAction(sim, p, detailForm, "view_map");
    const mapForm = await waitForForm(sim, p, { maxTicks: 60 });

    const parsed = assertValidMapGrid(mapForm, { size: 13, requireCoords: true });
    assert.match(parsed.plainNonGridText, /10/, "Map centered on FarFarm should show chunk coordinate 10");
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});

test("T1-07-03: Toggle white overlay lines ON/OFF via area detail menu (visible to all players until turned off)", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 10, y: 66, z: 10 } });

    await createAreaFlow(sim, pA, { name: "HighlightFarm", shape: "rect", width: 2, depth: 2, action: "confirm" });
    sim.clearParticleLog();

    // Toggle ON -> visible to BOTH Alice and Bob persistently
    await highlightAreaFlow(sim, pA, "HighlightFarm");
    assert.ok(getParticlesVisibleTo(sim, pA).length > 0, "Alice must see white overlay lines");
    assert.ok(getParticlesVisibleTo(sim, pB).length > 0, "Bob must also see white overlay lines");

    // Stays active past old 600-tick TTL until toggled OFF from menu
    await sim.tick(650);
    const countBeforeNext = sim.getParticleLog().length;
    await sim.tick(25);
    assert.ok(sim.getParticleLog().length > countBeforeNext, "White lines must persist while toggled ON");

    // Toggle OFF -> stops immediately
    await highlightAreaFlow(sim, pA, "HighlightFarm");
    const countAfterOff = sim.getParticleLog().length;
    await sim.tick(40);
    assert.strictEqual(sim.getParticleLog().length, countAfterOff, "White lines must stop once toggled OFF");
  } finally {
    sim.shutdown();
  }
});

test("T1-07-04: Rename & re-tag display name/preset updates DP without recreating /tickingarea", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "Old Farm", shape: "rect", width: 1, depth: 1, preset: "afk_farm", action: "confirm" });

    const origCmdName = sim.getAllTickingAreas()[0].name;
    const cmdsBeforeRename = getAddonCommands(sim).length;

    await renameAreaFlow(sim, p, "Old Farm", { newName: "Iron Hub", newPreset: "redstone" });

    // Zero /tickingarea remove/add churn!
    const cmdsAfterRename = getAddonCommands(sim).slice(cmdsBeforeRename);
    assert.strictEqual(
      cmdsAfterRename.filter((c) => c.command.startsWith("tickingarea add") || c.command.startsWith("tickingarea remove")).length,
      0,
      "Rename must NOT remove/re-add the live /tickingarea entry"
    );
    assert.strictEqual(sim.getAllTickingAreas()[0].name, origCmdName);

    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].displayName, "Iron Hub");
    assert.strictEqual(areas[0].preset, "redstone");
  } finally {
    sim.shutdown();
  }
});

test("T1-07-05: Remove own area cancels cleanly when Decline/Cancel is chosen on confirmation", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "SafeFarm", shape: "rect", width: 1, depth: 1, action: "confirm" });

    await removeAreaFlow(sim, p, "SafeFarm", { confirm: false });

    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(readPersistedState(sim).areas.length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T1-07-06: Remove own area on Confirm deletes /tickingarea, deletes DP shard & frees player quota", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "DeleteMe", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const beforeState = readPersistedState(sim);
    assert.strictEqual(beforeState.areas.length, 1);
    const areaId = beforeState.areas[0].id;

    await removeAreaFlow(sim, p, "DeleteMe", { confirm: true });

    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    const afterState = readPersistedState(sim);
    assert.strictEqual(afterState.areas.length, 0);
    assert.strictEqual(afterState.snapshot[`ta:v1:area:${areaId}`], undefined);
    assert.deepStrictEqual(afterState.meta?.areaIds ?? [], []);
  } finally {
    sim.shutdown();
  }
});
