/**
 * Exhaustive Self-Verification Suite for the Independent BDS 1.26.70.3 E2E Simulator Harness.
 * Executed by `node tests/e2e/run_e2e.mjs --self-test` (Gate 1).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  world,
  system,
  PlayerPermissionLevel,
  CommandPermissionLevel,
  CustomCommandStatus,
  MolangVariableMap,
  ItemStack,
  CommandError,
  LocationInUnloadedChunkError,
  LocationOutOfWorldBoundariesError,
  ArgumentOutOfBoundsError,
  InvalidEntityError,
  EngineError,
  Dimension,
  Player,
} from "@minecraft/server";
import {
  ActionFormData,
  ModalFormData,
  MessageFormData,
  FormCancelationReason,
  uiManager,
} from "@minecraft/server-ui";

import { createSimulation, MAX_DYNAMIC_PROPERTY_UTF8_BYTES } from "./sim_controller.mjs";
import {
  findButton,
  hasButton,
  classifyModalControl,
  fillModalForm,
  respondConfirm,
  parseMapGrid,
  assertValidMapGrid,
  diffMapGrids,
  openAtlasWithItem,
  submitAction,
  submitModal,
  submitConfirm,
  waitForForm,
} from "./ui_driver.mjs";
import {
  stripJsComments,
  stripJsCommentsAndLiterals,
  maskJsComments,
  maskJsCommentsAndLiterals,
  parseLangFile,
  parsePngHeader,
  scanScriptsForForbiddenPatterns,
  readZipEntries,
} from "./static_audit.mjs";
import {
  readPersistedState,
  getParticlesVisibleTo,
  extractParticleRgb,
  assertCoreInvariants,
  assertValidCmdName,
} from "./e2e_helpers.mjs";

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ENTRY_URL = pathToFileURL(path.join(HARNESS_DIR, "_fixture_addon.mjs")).href;

test("SELF-01: @minecraft/server & @minecraft/server-ui resolve via loader hook with zero removed 1.x APIs", () => {
  const sim = createSimulation();
  assert.strictEqual(typeof world.getDimension, "function");
  assert.strictEqual(typeof system.runJob, "function");
  assert.strictEqual(Dimension.prototype.runCommandAsync, undefined);
  assert.strictEqual(Player.prototype.runCommandAsync, undefined);
  assert.strictEqual(Player.prototype.isOp, undefined);
  assert.strictEqual(world.beforeEvents.worldInitialize, undefined);
  assert.strictEqual(world.afterEvents.worldInitialize, undefined);
  assert.strictEqual(world.tickingAreaManager, undefined);
  sim.shutdown();
  assert.strictEqual(globalThis.__E2E_BDS_SIM__, null);
});

test("SELF-02: Transitive ?boot=N reload resets module state while restartServer() preserves LevelDB", async () => {
  const sim = createSimulation();
  await sim.bootAddon(FIXTURE_ENTRY_URL);

  assert.strictEqual(world.getDynamicProperty("fixture:boots"), 1);
  assert.strictEqual(world.getDynamicProperty("fixture:last_module_counter"), 1);

  const ow = world.getDimension("minecraft:overworld");
  ow.runCommand("tickingarea add 0 0 0 15 0 15 persist_me false");
  world.setDynamicProperty("fixture:custom_key", "survives_restart");

  const p1 = sim.addPlayer({ id: "p1", name: "Alice" });
  sim.invokeCustomCommand(p1, "ta:fixture_ping");
  await sim.tick(2);
  assert.strictEqual(p1.messages.at(-1)?.text, "fixture_pong:1");

  // Full BDS restart: wipes JS heap/modules/timers/players, preserves LevelDB
  await sim.restartServer(FIXTURE_ENTRY_URL);

  assert.strictEqual(sim.currentTick, 2); // 0 reset + 2 boot ticks
  assert.strictEqual(world.getDynamicProperty("fixture:boots"), 2);
  // Crucial proof: _fixture_dep.mjs was freshly re-instantiated (counter restarted at 1, NOT 2!)
  assert.strictEqual(world.getDynamicProperty("fixture:last_module_counter"), 1);
  assert.strictEqual(world.getDynamicProperty("fixture:custom_key"), "survives_restart");
  assert.strictEqual(sim.getAllTickingAreas().length, 1);
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "persist_me")?.chunkCount, 1);
  assert.strictEqual(p1.isValid, false);
  sim.shutdown();
  assert.strictEqual(globalThis.__E2E_BDS_SIM__, null);
});

test("SELF-03: Early-execution mode blocks world/DP/command APIs before worldLoad", () => {
  const sim = createSimulation();
  sim.executionMode = "early_execution";
  assert.throws(() => world.getDimension("minecraft:overworld"), EngineError);
  assert.throws(() => world.getDynamicProperty("k"), EngineError);
  assert.throws(() => world.setDynamicProperty("k", "v"), EngineError);
  assert.throws(() => world.getAllPlayers(), EngineError);
  sim.executionMode = "unrestricted";
  sim.shutdown();
});

test("SELF-04: Restricted-execution mode blocks mutations inside beforeEvents & CustomCommand, allows system.run escape", async () => {
  const sim = createSimulation();
  const p = sim.addPlayer({ id: "p1", name: "Bob" });
  let beforeErr = null;
  let escaped = false;

  world.beforeEvents.itemUse.subscribe((ev) => {
    try {
      ev.source.addTag("illegal_in_before");
    } catch (err) {
      beforeErr = err;
    }
    system.run(() => {
      ev.source.addTag("legal_after_run");
      escaped = true;
    });
  });

  sim.useItem(p, "ta:control_atlas");
  assert.ok(beforeErr instanceof EngineError);
  assert.strictEqual(p.hasTag("illegal_in_before"), false);
  assert.strictEqual(escaped, false);

  await sim.tick(1);
  assert.strictEqual(escaped, true);
  assert.strictEqual(p.hasTag("legal_after_run"), true);
  sim.shutdown();
});

test("SELF-05: /tickingarea rejects leading '/', control chars, and 'execute in ... tickingarea'", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");
  assert.throws(() => ow.runCommand("/tickingarea add 0 0 0 15 0 15 a1 false"), CommandError);
  assert.throws(() => ow.runCommand("tickingarea add 0 0 0 15 0 15 a1\nremove_all"), CommandError);
  assert.throws(
    () => ow.runCommand("execute in nether run tickingarea add 0 0 0 15 0 15 a1 false"),
    CommandError
  );
  sim.shutdown();
});

test("SELF-06: /tickingarea add rect chunk-aligns negative coordinates accurately with Math.floor", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");
  const r1 = ow.runCommand("tickingarea add -1 64 -1 -16 64 -16 neg_single false");
  assert.strictEqual(r1.successCount, 1);
  assert.strictEqual("message" in r1, false); // Authentic CommandResult has NO stdout string!

  const area = sim.getTickingArea("minecraft:overworld", "neg_single");
  assert.strictEqual(area.minCx, -1);
  assert.strictEqual(area.maxCx, -1);
  assert.strictEqual(area.minCz, -1);
  assert.strictEqual(area.maxCz, -1);
  assert.strictEqual(area.chunkCount, 1);
  assert.strictEqual(area.preload, false);

  ow.runCommand("tickingarea add -17 0 -17 0 0 0 cross_origin true");
  const cross = sim.getTickingArea("minecraft:overworld", "cross_origin");
  assert.strictEqual(cross.minCx, -2);
  assert.strictEqual(cross.maxCx, 0);
  assert.strictEqual(cross.chunkCount, 9);
  assert.strictEqual(cross.preload, true);
  sim.shutdown();
});

test("SELF-07: /tickingarea add circle enforces radius bounds (0..4 and configurable 1..4) & (2r+1)^2", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");

  ow.runCommand("tickingarea add circle 24 70 24 0 c0 false");
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "c0").chunkCount, 1);

  ow.runCommand("tickingarea add circle 24 70 24 1 c1 false");
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "c1").chunkCount, 9);

  ow.runCommand("tickingarea add circle 24 70 24 4 c4 false");
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "c4").chunkCount, 81);

  assert.throws(() => ow.runCommand("tickingarea add circle 0 0 0 5 c5 false"), CommandError);
  assert.throws(() => ow.runCommand("tickingarea add circle 0 0 0 -1 cn false"), CommandError);
  sim.shutdown();

  const simStrict = createSimulation({ circleRadiusMin: 1 });
  const ow2 = world.getDimension("minecraft:overworld");
  assert.throws(() => ow2.runCommand("tickingarea add circle 0 0 0 0 c0 false"), CommandError);
  simStrict.shutdown();
});

test("SELF-08: /tickingarea enforces max 10 global areas, max 100 chunks, duplicate names & invalid names", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");

  // 101 chunks (11x10 = 110) fails
  assert.throws(() => ow.runCommand("tickingarea add 0 0 0 160 0 144 too_big false"), CommandError);
  // Invalid name with unquoted spaces fails
  assert.throws(() => ow.runCommand("tickingarea add 0 0 0 15 0 15 bad name false"), CommandError);

  for (let i = 0; i < 10; i++) {
    const x = i * 16;
    ow.runCommand(`tickingarea add ${x} 0 0 ${x + 15} 0 15 area_${i} false`);
  }
  assert.strictEqual(sim.getAllTickingAreas().length, 10);

  // 11th throws CommandError
  assert.throws(() => ow.runCommand("tickingarea add 500 0 0 515 0 15 area_10 false"), CommandError);
  // Remove one then test duplicate name
  ow.runCommand("tickingarea remove area_9");
  assert.throws(() => ow.runCommand("tickingarea add 500 0 0 515 0 15 AREA_0 false"), CommandError);
  sim.shutdown();
});

test("SELF-09: /tickingarea preload query is NON-MUTATING while preload <name> <bool> mutates", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");
  ow.runCommand("tickingarea add 0 0 0 15 0 15 probe_me false");

  // Non-mutating query
  const q1 = ow.runCommand("tickingarea preload probe_me");
  assert.strictEqual(q1.successCount, 1);
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "probe_me").preload, false);

  // Mutating set true
  ow.runCommand("tickingarea preload probe_me true");
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "probe_me").preload, true);

  // Non-mutating query preserves true
  ow.runCommand("tickingarea preload probe_me");
  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "probe_me").preload, true);

  // Position overload & missing area error
  const qp = ow.runCommand("tickingarea preload 5 64 5");
  assert.strictEqual(qp.successCount, 1);
  assert.throws(() => ow.runCommand("tickingarea preload missing_area"), CommandError);
  sim.shutdown();
});

test("SELF-10: /tickingarea remove <name|pos>, remove_all (dimension-scoped) & list all-dimensions", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");
  const nether = world.getDimension("minecraft:nether");

  assert.throws(() => ow.runCommand("tickingarea list"), CommandError);

  ow.runCommand("tickingarea add 0 0 0 15 0 15 ow1 false");
  ow.runCommand("tickingarea add 32 0 0 47 0 15 ow2 false");
  nether.runCommand("tickingarea add 0 0 0 15 0 15 ne1 false");

  assert.strictEqual(ow.runCommand("tickingarea list").successCount, 2);
  assert.strictEqual(ow.runCommand("tickingarea list all-dimensions").successCount, 3);

  // remove by pos
  assert.strictEqual(ow.runCommand("tickingarea remove 35 64 5").successCount, 1);
  assert.strictEqual(ow.runCommand("tickingarea list").successCount, 1);

  // remove_all in Overworld MUST NOT touch Nether
  assert.strictEqual(ow.runCommand("tickingarea remove_all").successCount, 1);
  assert.strictEqual(sim.getTickingAreasInDimension("minecraft:overworld").length, 0);
  assert.strictEqual(sim.getTickingAreasInDimension("minecraft:nether").length, 1);
  sim.shutdown();
});

test("SELF-11: DynamicProperty enforces exact 32,767-byte UTF-8 boundary & atomic setDynamicProperties", () => {
  const sim = createSimulation();

  // Exact 32,767 ASCII bytes succeeds
  const maxAscii = "a".repeat(MAX_DYNAMIC_PROPERTY_UTF8_BYTES);
  world.setDynamicProperty("exact_ascii", maxAscii);
  assert.strictEqual(world.getDynamicProperty("exact_ascii").length, MAX_DYNAMIC_PROPERTY_UTF8_BYTES);

  // 32,768 ASCII bytes throws ArgumentOutOfBoundsError
  assert.throws(
    () => world.setDynamicProperty("over_ascii", "a".repeat(MAX_DYNAMIC_PROPERTY_UTF8_BYTES + 1)),
    ArgumentOutOfBoundsError
  );

  // Multi-byte UTF-8: "é" is 2 bytes; 16,384 * 2 = 32,768 bytes -> MUST throw!
  assert.throws(
    () => world.setDynamicProperty("over_utf8", "é".repeat(16_384)),
    ArgumentOutOfBoundsError
  );
  // 16,383 * 2 = 32,766 bytes -> succeeds!
  world.setDynamicProperty("ok_utf8", "é".repeat(16_383));
  assert.strictEqual(world.getDynamicProperty("ok_utf8").length, 16_383);

  // Atomic setDynamicProperties: if second key overflows, first key MUST NOT commit
  assert.throws(
    () =>
      world.setDynamicProperties({
        atomic_first: "should_not_commit",
        atomic_bad: "x".repeat(MAX_DYNAMIC_PROPERTY_UTF8_BYTES + 1),
      }),
    ArgumentOutOfBoundsError
  );
  assert.strictEqual(world.getDynamicProperty("atomic_first"), undefined);
  assert.ok(world.getDynamicPropertyTotalByteCount() > 60_000);
  sim.shutdown();
});

test("SELF-12: Dimension heightRanges, Nether Y=127 bedrock roof vs minHeight<=120 & unloaded chunk errors", () => {
  const sim = createSimulation();
  const ow = world.getDimension("minecraft:overworld");
  const nether = world.getDimension("minecraft:nether");
  const end = world.getDimension("minecraft:the_end");

  assert.deepStrictEqual(ow.heightRange, { min: -64, max: 320 });
  assert.deepStrictEqual(nether.heightRange, { min: 0, max: 128 });
  assert.deepStrictEqual(end.heightRange, { min: 0, max: 256 });

  sim.addPlayer({ id: "np", name: "NetherPlayer", dimensionId: "minecraft:nether", location: { x: 8, y: 64, z: 8 } });
  // Without minHeight -> hits bedrock ceiling at Y=127!
  const roof = nether.getTopmostBlock({ x: 8, z: 8 });
  assert.strictEqual(roof.typeId, "minecraft:bedrock");
  assert.strictEqual(roof.location.y, 127);

  // With minHeight=120 -> scans below ceiling and finds actual Nether terrain!
  const below = nether.getTopmostBlock({ x: 8, z: 8 }, 120);
  assert.notStrictEqual(below.typeId, "minecraft:bedrock");
  assert.ok(below.location.y < 120);

  // Nether Dimension.getBlock() returns air above Nether surface (Y=100), surface block at surface Y, and bedrock at Y=127
  assert.strictEqual(nether.getBlock({ x: 8, y: 100, z: 8 }).typeId, "minecraft:air");
  assert.strictEqual(nether.getBlock({ x: 8, y: 127, z: 8 }).typeId, "minecraft:bedrock");
  assert.strictEqual(nether.getBlock({ x: 8, y: below.location.y, z: 8 }).typeId, below.typeId);

  // Unloaded chunk throws LocationInUnloadedChunkError
  assert.strictEqual(ow.isChunkLoaded({ x: 5000, y: 64, z: 5000 }), false);
  assert.throws(() => ow.getTopmostBlock({ x: 5000, z: 5000 }), LocationInUnloadedChunkError);
  assert.throws(() => ow.getBlock({ x: 8, y: 320, z: 8 }), LocationOutOfWorldBoundariesError);

  // End void returns undefined safely when chunk is loaded
  sim.setChunkLoaded("minecraft:the_end", 10, 10, true);
  sim.setColumnTop("minecraft:the_end", 165, 165, undefined);
  assert.strictEqual(end.getTopmostBlock({ x: 165, z: 165 }), undefined);
  sim.shutdown();
});

test("SELF-13: Player.spawnParticle Molang RGB capture, Y-bounds, unloaded check & fallback toggle", () => {
  const sim = createSimulation();
  const p = sim.addPlayer({ id: "p1", name: "Alice", location: { x: 8, y: 64, z: 8 } });
  const m = new MolangVariableMap();
  m.setColorRGB("variable.color", { red: 0.2, green: 0.8, blue: 1.0 });

  p.spawnParticle("ta:border_marker", { x: 8, y: 66, z: 8 }, m);
  assert.strictEqual(sim.getParticleLog().length, 1);
  assert.strictEqual(sim.getParticleLog()[0].scope, "player");
  assert.strictEqual(sim.getParticleLog()[0].targetPlayerId, "p1");
  assert.deepStrictEqual(sim.getParticleLog()[0].molang["variable.color"], {
    kind: "colorRGB",
    red: 0.2,
    green: 0.8,
    blue: 1.0,
  });

  assert.throws(
    () => p.spawnParticle("ta:border_marker", { x: 8, y: 400, z: 8 }, m),
    LocationOutOfWorldBoundariesError
  );
  assert.throws(
    () => p.spawnParticle("ta:border_marker", { x: 9000, y: 64, z: 9000 }, m),
    LocationInUnloadedChunkError
  );
  sim.shutdown();

  // Toggle enablePlayerSpawnParticle: false -> property undefined for fallback testing
  const simNoPlayerParticle = createSimulation({ enablePlayerSpawnParticle: false });
  const p2 = simNoPlayerParticle.addPlayer({ id: "p2", name: "Fallback" });
  assert.strictEqual(p2.spawnParticle, undefined);
  simNoPlayerParticle.shutdown();
});

test("SELF-14: Player disconnect invalidates entity & Container.getItem returns defensive clone", () => {
  const sim = createSimulation();
  const p = sim.addPlayer({ id: "p1", name: "Alice" });
  const inv = p.getComponent("minecraft:inventory").container;
  inv.addItem(new ItemStack("ta:control_atlas", 1));
  const fetched = inv.getItem(0);
  assert.strictEqual(fetched.typeId, "ta:control_atlas");
  assert.strictEqual(fetched.maxAmount, 1);
  // Mutating returned clone must NOT mutate container state
  fetched.nameTag = "mutated_clone";
  assert.strictEqual(inv.getItem(0).nameTag, undefined);

  sim.removePlayer(p);
  assert.strictEqual(p.isValid, false);
  assert.throws(() => p.sendMessage("hi"), InvalidEntityError);
  sim.shutdown();
});

test("SELF-15: system.runJob deterministic yields, clearJob cancellation & watchdog termination", async () => {
  const sim = createSimulation({ jobYieldBudgetPerTick: 1, jobMaxTotalYields: 5 });
  let steps = 0;
  function* finiteJob() {
    for (let i = 0; i < 3; i++) {
      steps++;
      yield;
    }
  }
  system.runJob(finiteJob());
  await sim.tick(1);
  assert.strictEqual(steps, 1);
  await sim.tick(3);
  assert.strictEqual(steps, 3);
  assert.strictEqual(sim.getActiveJobs().length, 0);

  // Runaway job triggers watchdog
  let watchdogFired = false;
  system.beforeEvents.watchdogTerminate.subscribe(() => {
    watchdogFired = true;
  });
  function* runawayJob() {
    while (true) yield;
  }
  system.runJob(runawayJob());
  await sim.tick(10);
  assert.strictEqual(watchdogFired, true);
  assert.strictEqual(sim.jobStats.watchdogViolations.length, 1);
  assert.strictEqual(sim.getActiveJobs().length, 0);
  sim.shutdown();
});

test("SELF-16: ActionFormData enforces 256-button hard cap & button-only selection indexing", async () => {
  const sim = createSimulation();
  const p = sim.addPlayer({ id: "p1", name: "UIUser" });

  const big = new ActionFormData().title("Cap");
  for (let i = 0; i < 256; i++) big.button(`B${i}`);
  assert.throws(() => big.button("B257"), ArgumentOutOfBoundsError);

  const form = new ActionFormData()
    .title("Decorated")
    .header("H1")
    .label("L1")
    .button("First")
    .divider()
    .button("Second");

  sim.queueFormResponse(p.id, { selection: 1 });
  const res = await form.show(p);
  assert.strictEqual(res.canceled, false);
  assert.strictEqual(res.selection, 1);
  assert.strictEqual(sim.getFormHistory().at(-1).descriptor.buttons.length, 2);
  assert.strictEqual(sim.getFormHistory().at(-1).descriptor.elements.length, 5);
  sim.shutdown();
});

test("SELF-17: ModalFormData enforces strict 2.0.0 options-object signatures & undefined decorative slots", async () => {
  const sim = createSimulation();
  const p = sim.addPlayer({ id: "p1", name: "ModalUser" });

  const bad = new ModalFormData();
  // Legacy 1.x positional arguments MUST throw TypeError!
  assert.throws(() => bad.textField("Name", "Hint", "legacyDefault"), TypeError);
  assert.throws(() => bad.dropdown("Mode", ["A", "B"], 1), TypeError);
  assert.throws(() => bad.slider("Radius", 1, 4, 1, 2), TypeError);
  assert.throws(() => bad.toggle("Preload", true), TypeError);

  // Valid 2.0.0 signature with decorative elements
  const modal = new ModalFormData()
    .title("Config")
    .header("Section 1")
    .textField("Nome", "Farm", { defaultValue: "Iron" })
    .divider()
    .slider("Raio", 1, 4, { valueStep: 1, defaultValue: 2 })
    .label("Hint")
    .toggle("Preload", { defaultValue: false });

  sim.queueFormResponse(p.id, { inputs: ["GoldFarm", 3, true] });
  const res = await modal.show(p);
  assert.strictEqual(res.canceled, false);
  assert.deepStrictEqual(res.formValues, [
    undefined, // header
    "GoldFarm", // textField
    undefined, // divider
    3, // slider
    undefined, // label
    true, // toggle
  ]);
  sim.shutdown();
});

test("SELF-18: FormCancelationReason.UserBusy injection & uiManager.closeAllForms", async () => {
  const sim = createSimulation();
  const p = sim.addPlayer({ id: "p1", name: "BusyUser" });
  sim.setPlayerBusyOnce(p.id, 1);

  const f = new ActionFormData().title("T").button("OK");
  const r1 = await f.show(p);
  assert.strictEqual(r1.canceled, true);
  assert.strictEqual(r1.cancelationReason, FormCancelationReason.UserBusy);

  // Deferred form closed via uiManager.closeAllForms
  sim.queueFormResponse(p.id, { defer: true });
  const pendingPromise = f.show(p);
  assert.ok(sim.getPendingForm(p.id));
  uiManager.closeAllForms(p);
  const r2 = await pendingPromise;
  assert.strictEqual(r2.canceled, true);
  assert.strictEqual(r2.cancelationReason, FormCancelationReason.UserClosed);
  sim.shutdown();
});

test("SELF-19: Semantic UI Driver drives fixture addon end-to-end (item -> action -> modal -> confirm -> /tickingarea)", async () => {
  const sim = createSimulation();
  await sim.bootAddon(FIXTURE_ENTRY_URL);
  const p = sim.addPlayer({ id: "p1", name: "DriverUser", location: { x: 8, y: 64, z: 8 } });

  const mainMenu = await openAtlasWithItem(sim, p);
  assert.strictEqual(hasButton(mainMenu, "create_area"), true);
  assert.strictEqual(hasButton(mainMenu, "view_map"), true);
  assert.strictEqual(hasButton(mainMenu, "admin_panel"), false);

  // Validate 13x13 Unicode map grid in body
  const parsed = assertValidMapGrid(mainMenu, { size: 13 });
  assert.strictEqual(parsed.rows, 13);
  assert.strictEqual(parsed.cols, 13);

  // Click Create Area -> Modal -> Confirm
  await submitAction(sim, p, mainMenu, "create_area");
  const modal = await waitForForm(sim, p);
  const filled = await submitModal(sim, p, modal, { displayName: "MyFarm", radius: 2, preload: false });
  assert.strictEqual(filled.formValues[0], undefined); // header slot
  assert.strictEqual(filled.formValues[2], undefined); // divider slot

  const confirm = await waitForForm(sim, p);
  await submitConfirm(sim, p, confirm, true);

  assert.strictEqual(sim.getTickingArea("minecraft:overworld", "fixture_area")?.chunkCount, 1);
  assert.strictEqual(world.getDynamicProperty("fixture:last_area"), "MyFarm");
  assert.strictEqual(sim.getParticleLog().length, 1);
  sim.shutdown();
});

test("SELF-20: Map grid parser rejects non-uniform inline spaces and diffs cell changes accurately", () => {
  const goodBody =
    Array.from({ length: 13 }, (_, r) =>
      Array.from({ length: 13 }, (_, c) => (r === 6 && c === 6 ? "§e█" : "§2█")).join("")
    ).join("\n") + "\nLegenda: Jogador / Area / Overworld (0, 0)";
  const goodDesc = { kind: "action", plainTitle: "Map", title: "Map", body: goodBody, plainBody: goodBody, elements: [] };
  const g1 = assertValidMapGrid(goodDesc, { expectCenterDistinct: true, expectAtLeastDistinctColors: 2 });

  const afterBody =
    Array.from({ length: 13 }, (_, r) =>
      Array.from({ length: 13 }, (_, c) =>
        r >= 5 && r <= 7 && c >= 5 && c <= 7 ? "§b▓" : "§2█"
      ).join("")
    ).join("\n") + "\nLegenda: Jogador / Area / Overworld (0, 0)";
  const afterDesc = { ...goodDesc, body: afterBody, plainBody: afterBody };
  const g2 = assertValidMapGrid(afterDesc, { diffFrom: g1, minChangedCells: 9 });
  assert.strictEqual(diffMapGrids(g1, g2).changedCells.length, 9);

  // Corrupted grid with spaces inside rows must fail assertValidMapGrid!
  const badBody = "§2█ █ █ █ █ █ █ █ █ █ █ █ █\n".repeat(13) + "Legenda: Jogador Area";
  const badDesc = { ...goodDesc, body: badBody, plainBody: badBody };
  assert.throws(() => assertValidMapGrid(badDesc));

  // Verify respondConfirm works identically for ActionFormData & MessageFormData
  const msgDesc = {
    kind: "message",
    plainTitle: "Del",
    button1: { index: 0, text: "Confirmar", plainText: "Confirmar" },
    button2: { index: 1, text: "Cancelar", plainText: "Cancelar" },
  };
  assert.strictEqual(respondConfirm(msgDesc, true).selection, 0);
  assert.strictEqual(respondConfirm(msgDesc, false).selection, 1);

  const modalDesc = {
    kind: "modal",
    plainTitle: "Test",
    controls: [
      { slotIndex: 0, type: "header", decorative: true },
      { slotIndex: 1, type: "textField", decorative: false, plainLabel: "Area Name", defaultValue: "A" },
    ],
  };
  assert.deepStrictEqual(fillModalForm(modalDesc, { displayName: "B" }).formValues, [undefined, "B"]);
  assert.strictEqual(findButton(msgDesc, "confirm").index, 0);
});

test("SELF-21: static_audit.mjs parses .lang, PNG headers, JS comments/regexes, forbidden patterns & ZIP archives", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-static-audit-"));
  try {
    // 1. parseLangFile
    const langPath = path.join(tmpDir, "pt_BR.lang");
    fs.writeFileSync(langPath, "## Comment\npack.name=Atlas\nitem.ta:control_atlas.name=Atlas de Controle\n", "utf8");
    const lang = parseLangFile(langPath);
    assert.strictEqual(lang.get("pack.name"), "Atlas");
    assert.strictEqual(lang.get("item.ta:control_atlas.name"), "Atlas de Controle");
    assert.strictEqual(lang.size, 2);

    // 2. parsePngHeader (minimal valid 24-byte PNG signature + IHDR for 16x16)
    const pngPath = path.join(tmpDir, "icon.png");
    const pngBuf = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBuf, 0);
    pngBuf.writeUInt32BE(13, 8);
    pngBuf.write("IHDR", 12, "ascii");
    pngBuf.writeUInt32BE(16, 16);
    pngBuf.writeUInt32BE(16, 20);
    fs.writeFileSync(pngPath, pngBuf);
    const pngInfo = parsePngHeader(pngPath);
    assert.strictEqual(pngInfo.validPng, true);
    assert.strictEqual(pngInfo.width, 16);
    assert.strictEqual(pngInfo.height, 16);

    // 3. Regex-aware stripJsComments & scanScriptsForForbiddenPatterns
    const scriptsDir = path.join(tmpDir, "scripts");
    fs.mkdirSync(scriptsDir, { recursive: true });
    // Clean file with regex containing quotes + forbidden token ONLY inside a comment
    fs.writeFileSync(
      path.join(scriptsDir, "clean.js"),
      `// runCommandAsync & .isOp() in comment only\nconst re = /["'` + "`" + `]/g;\nexport const ok = "tickingarea add";\n`,
      "utf8"
    );
    // Dirty file with real forbidden APIs
    fs.writeFileSync(
      path.join(scriptsDir, "dirty.js"),
      `const x = player.isOp();\ndim.runCommand("/tickingarea add");\n`,
      "utf8"
    );
    const scan = scanScriptsForForbiddenPatterns(scriptsDir);
    assert.strictEqual(scan.filesScanned, 2);
    const patternsFound = scan.violations.map((v) => v.pattern).sort();
    assert.deepStrictEqual(patternsFound, ["leading_slash_runCommand", "player_isOp"]);

    // 4. Pure-Node readZipEntries (construct valid ZIP with stored + deflate entries)
    const buildTestZip = (files) => {
      const localParts = [];
      const centralParts = [];
      let offset = 0;
      for (const { name, content, deflate } of files) {
        const nameBuf = Buffer.from(name, "utf8");
        const rawBuf = Buffer.from(content, "utf8");
        const compBuf = deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
        const method = deflate ? 8 : 0;

        const lfh = Buffer.alloc(30 + nameBuf.length);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt32LE(compBuf.length, 18);
        lfh.writeUInt32LE(rawBuf.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(lfh, 30);

        const cdh = Buffer.alloc(46 + nameBuf.length);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(20, 4);
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt32LE(compBuf.length, 20);
        cdh.writeUInt32LE(rawBuf.length, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt32LE(offset, 42);
        nameBuf.copy(cdh, 46);

        localParts.push(lfh, compBuf);
        centralParts.push(cdh);
        offset += lfh.length + compBuf.length;
      }
      const cdBuf = Buffer.concat(centralParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(files.length, 8);
      eocd.writeUInt16LE(files.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, cdBuf, eocd]);
    };

    const zipPath = path.join(tmpDir, "test.mcaddon");
    fs.writeFileSync(
      zipPath,
      buildTestZip([
        { name: "BP/manifest.json", content: '{"format_version":2}', deflate: false },
        { name: "RP/manifest.json", content: '{"format_version":2,"ok":true}', deflate: true },
      ])
    );
    const entries = readZipEntries(zipPath);
    assert.strictEqual(entries.size, 2);
    assert.strictEqual(entries.get("BP/manifest.json").toString("utf8"), '{"format_version":2}');
    assert.strictEqual(entries.get("RP/manifest.json").toString("utf8"), '{"format_version":2,"ok":true}');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("SELF-22: stripJsCommentsAndLiterals handles tricky regexes & e2e_helpers validates persisted/particle state", () => {
  const sample = `
    // test("commented_out", () => {})
    const re = /[;\\n\\r"]/g;
    test("real_1", () => { assert.ok(x); });
    const s = "test('in_string')";
    test("real_2", () => { assert.strictEqual(a, b); });
  `;
  const stripped = stripJsCommentsAndLiterals(sample);
  const testCalls = [...stripped.matchAll(/(?<![.\w$])(?:test|it)\s*\(/g)];
  assert.strictEqual(testCalls.length, 2);
  assert.ok(!stripJsComments(sample).includes("commented_out"));

  const sim = createSimulation();
  try {
    const p1 = sim.addPlayer({ id: "p1", name: "P1", location: { x: 8, y: 66, z: 8 } });
    const p2 = sim.addPlayer({ id: "p2", name: "P2", location: { x: 8, y: 66, z: 8 } });
    world.setDynamicProperty("ta:v1:meta", JSON.stringify({ schemaVersion: 1, areaIds: ["a1"] }));
    world.setDynamicProperty("ta:v1:area:a1", JSON.stringify({ id: "a1", cmdName: "ta_a1", displayName: "A1" }));

    const persisted = readPersistedState(sim);
    assert.strictEqual(persisted.meta.schemaVersion, 1);
    assert.strictEqual(persisted.areas.length, 1);
    assertValidCmdName(persisted.areas[0].cmdName);
    assert.throws(() => assertValidCmdName("Bad Name!"));

    const molang = new MolangVariableMap();
    molang.setColorRGB("variable.color", { red: 0.1, green: 0.5, blue: 0.9 });
    p1.spawnParticle("ta:border_marker", { x: 8, y: 66, z: 8 }, molang);

    const p1Particles = getParticlesVisibleTo(sim, p1);
    const p2Particles = getParticlesVisibleTo(sim, p2);
    assert.strictEqual(p1Particles.length, 1);
    assert.strictEqual(p2Particles.length, 0);
    assert.deepStrictEqual(extractParticleRgb(p1Particles[0]), { red: 0.1, green: 0.5, blue: 0.9 });
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("SELF-23: ui_driver.mjs bilingual policy classification, emoji/bracket buttons & strict map validator regressions", () => {
  // 1. Bilingual modal control classification (pt_BR + en_US, ordering & word-order resilience)
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Allow Player Preload" }),
    "allowPlayerPreload"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Permitir preload de jogadores" }),
    "allowPlayerPreload"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Allow Starter Item for Players" }),
    "giveStarterItem"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Allow Player Creation" }),
    "allowPlayerCreation"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Preload permitido para jogadores" }),
    "allowPlayerPreload"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Jogadores podem usar preload" }),
    "allowPlayerPreload"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Permitir criação com item Atlas" }),
    "allowPlayerCreation"
  );
  assert.strictEqual(
    classifyModalControl({ type: "toggle", plainLabel: "Dar item inicial (Atlas)" }),
    "giveStarterItem"
  );
  assert.strictEqual(
    classifyModalControl({ type: "slider", plainLabel: "Máx. Áreas Globais" }),
    "maxGlobalAreas"
  );
  assert.strictEqual(
    classifyModalControl({ type: "slider", plainLabel: "Máx. Chunks Globais" }),
    "maxGlobalChunks"
  );
  assert.strictEqual(
    classifyModalControl({ type: "slider", plainLabel: "Máx. chunks por retângulo" }),
    "maxRectChunks"
  );
  assert.strictEqual(
    classifyModalControl({ type: "slider", plainLabel: "Max chunks per rect" }),
    "maxRectChunks"
  );

  // Verify fillModalForm does NOT cross-mutate allowPlayerPreload when setting allowPlayerCreation
  const policyModal = {
    kind: "modal",
    plainTitle: "Admin Policy",
    controls: [
      { slotIndex: 0, type: "slider", decorative: false, plainLabel: "Máx. Áreas Globais", defaultValue: 6 },
      { slotIndex: 1, type: "slider", decorative: false, plainLabel: "Máx. Chunks Globais", defaultValue: 32 },
      { slotIndex: 2, type: "slider", decorative: false, plainLabel: "Máx. chunks por retângulo", defaultValue: 9 },
      { slotIndex: 3, type: "toggle", decorative: false, plainLabel: "Allow Player Creation", defaultValue: true },
      { slotIndex: 4, type: "toggle", decorative: false, plainLabel: "Allow Player Preload", defaultValue: false },
      { slotIndex: 5, type: "toggle", decorative: false, plainLabel: "Allow Starter Item for Players", defaultValue: false },
    ],
  };
  const filled = fillModalForm(
    policyModal,
    {
      maxGlobalAreas: 8,
      maxGlobalChunks: 40,
      maxRectChunks: 12,
      allowPlayerCreation: false,
      allowPlayerPreload: true,
      giveStarterItem: true,
    },
    { strictMatchedKeys: true }
  );
  assert.deepStrictEqual(filled.formValues, [8, 40, 12, false, true, true]);

  // 2. Emoji/symbol/bracket-prefixed buttons & Portuguese purge_all match cleanly
  const makeMenu = (label) => ({
    kind: "action",
    plainTitle: "Atlas",
    buttons: [{ index: 0, text: label, plainText: label }],
  });
  for (const mapLabel of ["§e🗺️ Mapa", "§e🗺️ Mapa Interativo", "§e🗺️ Map", "§e[Atlas]"]) {
    assert.strictEqual(findButton(makeMenu(mapLabel), "view_map")?.index, 0, `Expected view_map match for ${mapLabel}`);
  }
  assert.strictEqual(findButton(makeMenu("§a➕ Criar (2/6)"), "create_area")?.index, 0);
  assert.strictEqual(findButton(makeMenu("§4⚠ Purgar Todas as Áreas"), "purge_all")?.index, 0);

  // 3. Missing-legend map with header "Player @ Overworld (0, 0)" MUST be rejected
  const validGrid = Array.from({ length: 13 }, (_, r) =>
    Array.from({ length: 13 }, (_, c) => (r === 6 && c === 6 ? "§e█" : "§2█")).join("")
  ).join("\n");
  const missingLegendDesc = {
    kind: "action",
    plainTitle: "Map",
    title: "Map",
    body: `Player @ Overworld (0, 0)\n${validGrid}`,
    plainBody: `Player @ Overworld (0, 0)\n${validGrid}`,
    elements: [],
  };
  assert.strictEqual(parseMapGrid(missingLegendDesc).hasLegend, false);
  assert.throws(() => assertValidMapGrid(missingLegendDesc));

  // 4. Valid 13x13 map with 5-item single-line legend or 5-biome terrain key MUST pass
  for (const legendLine of [
    "§f█ Você  §a▓ Sua  §c▒ Outro  §b▓ Prévia  §8░ N/C",
    "§e█ Jogador §a▓ Sua §6▒ Outro §d▓ Prévia §8░ Vazio",
    "§2█ Grass §9█ Water §e█ Sand §7█ Stone §8█ Void\nLegenda: Jogador / Area",
  ]) {
    const singleLineLegendDesc = {
      kind: "action",
      plainTitle: "Map Overworld (0, 0)",
      title: "Map Overworld (0, 0)",
      body: `Overworld (0, 0)\n${validGrid}\n${legendLine}`,
      plainBody: `Overworld (0, 0)\n${validGrid}\n${legendLine}`,
      elements: [],
    };
    const parsedLegend = parseMapGrid(singleLineLegendDesc);
    assert.strictEqual(parsedLegend.hasIllegalInlineSpaces, false, `False positive on legend: ${legendLine}`);
    assertValidMapGrid(singleLineLegendDesc, { size: 13 });
  }

  // 5. Corrupted rows adjacent to valid 13x13 grid MUST be rejected
  for (const badRow of [
    "§a██████X██████",
    "§a█████ ███████",
    "§2█ █ █ █ █ █ █ █ █ █ █ █ █",
    "§a███X█Y███",
  ]) {
    const corruptedDesc = {
      kind: "action",
      plainTitle: "Map",
      title: "Map",
      body: `${badRow}\n${validGrid}\nLegenda: Jogador / Area / Overworld (0, 0)`,
      plainBody: `${badRow}\n${validGrid}\nLegenda: Jogador / Area / Overworld (0, 0)`,
      elements: [],
    };
    assert.strictEqual(parseMapGrid(corruptedDesc).hasIllegalInlineSpaces, true, `Expected rejection for ${badRow}`);
    assert.throws(() => assertValidMapGrid(corruptedDesc));
  }
});

test("SELF-24: static_audit.mjs lexes comment-before-regex, control parens, postfix/member division & nested template ${...} without desync or evasion", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-lexer-reg-"));
  try {
    // 1. Block, line & control-statement comments immediately preceding regex literals with quotes MUST NOT desync
    const blockCommentRegex = `const re = /* benign */ /foo"bar/; // runCommandAsync\nconst ok = 1;\n`;
    const lineCommentRegex = `const re2 = // benign\n /foo"bar/; // player.isOp()\nconst ok2 = 2;\n`;
    const ifCommentRegex = `if (x) /* c */ /foo"bar/.test(s); // runCommandAsync\nconst ok3 = 3;\n`;
    assert.strictEqual(stripJsComments(blockCommentRegex).includes("runCommandAsync"), false);
    assert.strictEqual(stripJsComments(lineCommentRegex).includes("isOp"), false);
    assert.strictEqual(stripJsComments(ifCommentRegex).includes("runCommandAsync"), false);
    assert.match(stripJsCommentsAndLiterals(`if (x) /* c */ /test/.test(s);`), /\/r\/\.test/);

    fs.writeFileSync(
      path.join(tmpDir, "clean_regex.js"),
      blockCommentRegex + lineCommentRegex + ifCommentRegex,
      "utf8"
    );
    const scan = scanScriptsForForbiddenPatterns(tmpDir);
    assert.strictEqual(scan.filesScanned, 1);
    assert.deepStrictEqual(scan.violations, []);

    // 2. Control-statement regex, postfix ++/--, and member .return division MUST NOT allow Gate 3 skip evasion
    const controlCases = [
      `if (x) /* c */ /"/.test(s); test.skip("evaded", () => {}); const q = '"';\n`,
      `while (x) /"/.test(s); test.skip("evaded", () => {}); const q = '"';\n`,
      `const z = a++ / b; test.skip("evaded", () => {}); const y = 1 / 2;\n`,
      `const z = obj.return / 2; test.skip("evaded", () => {}); const y = 1 / 2;\n`,
      `const z = obj?.return / 2; test.skip("evaded", () => {}); const y = 1 / 2;\n`,
    ];
    for (const src of controlCases) {
      assert.match(stripJsCommentsAndLiterals(src), /(?<![.\w$])test\.skip\s*\(/, `Missed test.skip in: ${src}`);
      assert.strictEqual(maskJsComments(src).length, src.length);
      assert.strictEqual(maskJsCommentsAndLiterals(src).length, src.length);
    }

    // 3. Normal parenthesized/call division remains division (not regex)
    const divCase = `const d = (a + b) / 2; const e = foo(x) / 2; test.skip("e", () => {}); const f = 1 / 2;\n`;
    assert.match(stripJsCommentsAndLiterals(divCase), /(?<![.\w$])test\.skip\s*\(/);

    // 4. Unbalanced "{" inside template ${...} string MUST NOT swallow trailing comments
    const unbalancedBraceTpl = 'const s = `a ${"{"} b`; // runCommandAsync\n';
    assert.strictEqual(stripJsComments(unbalancedBraceTpl).includes("runCommandAsync"), false);

    // 5. Block comment inside template ${...} MUST be stripped
    const commentInTpl = "const s = `val=${/* runCommandAsync */ x}`;\n";
    assert.strictEqual(stripJsComments(commentInTpl).includes("runCommandAsync"), false);

    // 6. Executable code inside template ${...} MUST be preserved in stripJsCommentsAndLiterals (no Gate 3/5 evasion!)
    const evasionTpl = 'const x = `${test.skip("e", () => {})}`;\n';
    const strippedEvasion = stripJsCommentsAndLiterals(evasionTpl);
    assert.match(strippedEvasion, /(?<![.\w$])test\.skip\s*\(/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
