/**
 * Tier 1 — Exclusive /tickingarea Engine Adapter & Reconciler (7 tests — F06, F08)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  addOperator,
  getAddonCommands,
  readPersistedState,
  assertCoreInvariants,
  assertValidCmdName,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  removeAreaFlow,
  adminPurgeAllFlow,
  adminReconcileFlow,
} from "../harness/ui_driver.mjs";

test("T1-03-01: Rectangular area creation executes chunk-aligned /tickingarea add without leading slash", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Builder", { location: { x: 10, y: 66, z: 20 } });
    await createAreaFlow(sim, p, {
      name: "Rect2x2",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "confirm",
    });

    const areas = sim.getTickingAreasInDimension("minecraft:overworld");
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].chunkCount, 4);
    assert.strictEqual(areas[0].preload, false);
    assertValidCmdName(areas[0].name);

    const addCmds = getAddonCommands(sim).filter((c) => c.command.startsWith("tickingarea add "));
    assert.strictEqual(addCmds.length, 1);
    assert.strictEqual(addCmds[0].dimensionId, "minecraft:overworld");
    assert.strictEqual(addCmds[0].ok, true);
    assert.doesNotMatch(addCmds[0].command, /^\//);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-03-02: Circle selection radius=1 creates exact (2*1+1)^2 = 9-chunk ticking area", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "CircleBuilder", { location: { x: 24, y: 70, z: 24 } });
    await createAreaFlow(sim, p, {
      name: "CircleBase",
      shape: "circle",
      radius: 1,
      preset: "work",
      action: "confirm",
    });

    const areas = sim.getTickingAreasInDimension("minecraft:overworld");
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].chunkCount, 9);
    assert.strictEqual(areas[0].minCx, 0);
    assert.strictEqual(areas[0].maxCx, 2);
    assert.strictEqual(areas[0].minCz, 0);
    assert.strictEqual(areas[0].maxCz, 2);
    assertValidCmdName(areas[0].name);
  } finally {
    sim.shutdown();
  }
});

test("T1-03-03: Area removal executes /tickingarea remove <cmdName> directly on owning Nether dimension", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "NetherRunner", {
      dimensionId: "minecraft:nether",
      location: { x: 24, y: 64, z: 24 },
    });
    await createAreaFlow(sim, p, {
      name: "GoldFarm",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "afk_farm",
      action: "confirm",
    });

    const created = sim.getTickingAreasInDimension("minecraft:nether");
    assert.strictEqual(created.length, 1);
    const cmdName = created[0].name;

    await removeAreaFlow(sim, p, "GoldFarm", { confirm: true });

    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:nether").length, 0);
    const removeCmds = getAddonCommands(sim).filter((c) =>
      c.command.startsWith(`tickingarea remove ${cmdName}`)
    );
    assert.strictEqual(removeCmds.length, 1);
    assert.strictEqual(removeCmds[0].dimensionId, "minecraft:nether");
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-03-04: Emergency purge removes all managed areas across Overworld and Nether cleanly", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    const pOw = addMember(sim, "m1", "OwPlayer", { location: { x: 8, y: 66, z: 8 } });
    const pNe = addMember(sim, "m2", "NePlayer", {
      dimensionId: "minecraft:nether",
      location: { x: 8, y: 64, z: 8 },
    });

    await createAreaFlow(sim, pOw, { name: "OwFarm", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pNe, { name: "NeFarm", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);

    await adminPurgeAllFlow(sim, admin, { confirmFirst: true, confirmSecond: true });

    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-03-05: Drift reconciliation uses non-destructive tickingarea preload <cmdName> probe without mutating preload", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p = addMember(sim, "m1", "ProbeUser", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "KeepMe", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const before = sim.getTickingAreasInDimension("minecraft:overworld")[0];
    assert.strictEqual(before.preload, false);

    const tickBefore = sim.currentTick;
    await adminReconcileFlow(sim, admin);

    const probeCmds = getAddonCommands(sim, tickBefore).filter((c) =>
      c.command.startsWith(`tickingarea preload ${before.name}`)
    );
    assert.ok(probeCmds.length >= 1, "Reconcile must probe managed area with tickingarea preload <cmdName>");
    // Must omit boolean flag so preload state is NEVER mutated
    for (const c of probeCmds) {
      assert.strictEqual(c.command.trim(), `tickingarea preload ${before.name}`);
    }
    assert.strictEqual(sim.getTickingArea("minecraft:overworld", before.name)?.preload, false);
  } finally {
    sim.shutdown();
  }
});

test("T1-03-06: Global engine count reconciliation queries tickingarea list all-dimensions", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const pOw = addMember(sim, "m1", "P1", { location: { x: 8, y: 66, z: 8 } });
    const pEnd = addMember(sim, "m2", "P2", {
      dimensionId: "minecraft:the_end",
      location: { x: 8, y: 64, z: 8 },
    });

    await createAreaFlow(sim, pOw, { name: "Ow1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pEnd, { name: "End1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    // Add an unmanaged external area via server console
    sim.consoleRunCommand("minecraft:nether", "tickingarea add 0 0 0 15 0 15 ext_nether false");

    const tickBefore = sim.currentTick;
    await adminReconcileFlow(sim, admin);

    const listAllCmds = getAddonCommands(sim, tickBefore).filter((c) =>
      c.command.includes("tickingarea list all-dimensions")
    );
    assert.ok(listAllCmds.length >= 1, "Expected reconcile to run tickingarea list all-dimensions");
    assert.strictEqual(listAllCmds[0].successCount, 3);
    assert.strictEqual(readPersistedState(sim).areas.length, 2);
  } finally {
    sim.shutdown();
  }
});

test("T1-03-07: Exclusive /tickingarea invariant — zero fake entities and every command starts with tickingarea", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p = addMember(sim, "m1", "CleanUser", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, { name: "PureArea", shape: "rect", width: 2, depth: 2, action: "confirm" });
    await adminReconcileFlow(sim, admin);
    await removeAreaFlow(sim, p, "PureArea", { confirm: true });

    assertCoreInvariants(sim);
    const addonCmds = getAddonCommands(sim);
    assert.ok(addonCmds.length >= 2, "Expected /tickingarea add + remove commands");
    for (const entry of addonCmds) {
      assert.ok(
        entry.command.startsWith("tickingarea ") || /^(playsound|tellraw)\b/.test(entry.command),
        `Unexpected command executed by addon: "${entry.command}"`
      );
    }
  } finally {
    sim.shutdown();
  }
});
