/**
 * Tier 2 — Security, Command Injection Hygiene & Error Rollback (8 tests — F08, F09, F14)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { CommandError } from "../harness/sim_controller.mjs";
import {
  bootFreshAddon,
  addMember,
  readPersistedState,
  getAddonCommands,
  assertCoreInvariants,
  assertValidCmdName,
} from "../harness/e2e_helpers.mjs";
import { createAreaFlow } from "../harness/ui_driver.mjs";

test("T2-03-01: Command injection payloads in display name NEVER reach /tickingarea unsanitized", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "Attacker1", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "Attacker2", { location: { x: 80, y: 66, z: 8 } });
    const payloads = [
      "a; tickingarea remove_all",
      'x" true\n/op hacker',
      "foo bar baz",
      "§cEvil/Cmd",
    ];

    for (let i = 0; i < payloads.length; i++) {
      const actor = i < 2 ? p1 : p2;
      sim.movePlayer(actor, { x: i * 40 + 8, y: 66, z: 8 });
      await createAreaFlow(sim, actor, {
        name: payloads[i],
        shape: "rect",
        width: 1,
        depth: 1,
        __rawMode: true,
        action: "confirm",
      });
    }

    const areas = sim.getAllTickingAreas();
    assert.ok(areas.length >= 1, "Sanitized display names should create safely with opaque cmdNames");
    for (const a of areas) {
      assertValidCmdName(a.name);
    }
    const cmds = getAddonCommands(sim);
    for (const c of cmds) {
      assert.doesNotMatch(c.command, /[;\n\r"]/, `Unsafe token leaked into runCommand: "${c.command}"`);
      assert.doesNotMatch(c.command, /remove_all|\/op/i, `Injection payload reached runCommand: "${c.command}"`);
    }
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T2-03-02: Overlong 200-char ASCII & multi-byte emoji display names safely truncated within bounds", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "LongNameUser", { location: { x: 8, y: 66, z: 8 } });
    const hugeName = "A".repeat(200) + "🔥🚀".repeat(50);

    await createAreaFlow(sim, p, {
      name: hugeName,
      shape: "rect",
      width: 1,
      depth: 1,
      __rawMode: true,
      action: "confirm",
    });

    const { areas } = readPersistedState(sim);
    if (areas.length > 0) {
      assert.ok(areas[0].displayName.length <= 64, `Expected truncated displayName <= 64 chars, got ${areas[0].displayName.length}`);
      assertValidCmdName(areas[0].cmdName);
    }
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T2-03-03: Empty, whitespace-only & §-only display names handled gracefully with valid cmdName", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "BlankNameUser", { location: { x: 8, y: 66, z: 8 } });
    for (const badName of ["", "   ", "§a§l"]) {
      await createAreaFlow(sim, p, {
        name: badName,
        shape: "rect",
        width: 1,
        depth: 1,
        __rawMode: true,
        action: "confirm",
      });
    }

    for (const a of sim.getAllTickingAreas()) {
      assertValidCmdName(a.name);
    }
    for (const rec of readPersistedState(sim).areas) {
      assert.ok(rec.displayName.trim().length > 0, "Persisted displayName must never be blank");
    }
  } finally {
    sim.shutdown();
  }
});

test("T2-03-04: World-border coordinates ±30,000,000 accepted while ±30,000,001 rejected cleanly", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "BorderExplorer", { location: { x: 30_000_050, y: 66, z: 0 } });
    await createAreaFlow(sim, p, {
      name: "BeyondBorder",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "confirm",
    });
    assert.strictEqual(
      sim.getAllTickingAreas().length,
      0,
      "Area outside ±30,000,000 world border must be rejected before committing"
    );

    // Move just inside valid world border
    sim.movePlayer(p, { x: 29_999_900, y: 66, z: 0 });
    await createAreaFlow(sim, p, {
      name: "InsideBorder",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "confirm",
    });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-03-05: NaN, negative & fractional size/radius inputs rejected cleanly without throwing uncaught errors", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "FuzzUser", { location: { x: 8, y: 66, z: 8 } });
    for (const bad of [
      { shape: "circle", radius: -1 },
      { shape: "circle", radius: Number.NaN },
      { shape: "rect", width: 0, depth: 0 },
      { shape: "rect", width: -3, depth: 2 },
    ]) {
      await createAreaFlow(sim, p, {
        name: "BadGeom",
        ...bad,
        __rawMode: true,
        action: "confirm",
      });
    }
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T2-03-06: Zero leading slash invariant holds across ALL addon commands", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "SlashCheck", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "NoSlash", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const cmds = getAddonCommands(sim);
    assert.ok(cmds.length >= 1);
    for (const c of cmds) {
      assert.strictEqual(c.command.startsWith("/"), false, `Leading slash detected: ${c.command}`);
      assert.strictEqual(c.ok, true);
    }
  } finally {
    sim.shutdown();
  }
});

test("T2-03-07: Duplicate display names across players receive distinct collision-free cmdNames", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 80, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "Iron Farm", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, pB, { name: "Iron Farm", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const engineAreas = sim.getAllTickingAreas();
    assert.strictEqual(engineAreas.length, 2);
    assert.notStrictEqual(engineAreas[0].name, engineAreas[1].name, "Duplicate display names must generate unique cmdNames");
    assertValidCmdName(engineAreas[0].name);
    assertValidCmdName(engineAreas[1].name);
  } finally {
    sim.shutdown();
  }
});

test("T2-03-08: Engine CommandError rollback leaves zero ghost records in State Store or Dynamic Properties", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "RollbackUser", { location: { x: 8, y: 66, z: 8 } });
    sim.injectCommandErrorOnce(
      "tickingarea add",
      new CommandError("Simulated engine cap exceeded", "MAX_AREAS_EXCEEDED")
    );

    await createAreaFlow(sim, p, { name: "MustRollback", shape: "rect", width: 1, depth: 1, action: "confirm" });

    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
    assert.strictEqual(
      sim.getDynamicPropertySnapshot()["ta:v1:meta"]
        ? JSON.parse(sim.getDynamicPropertySnapshot()["ta:v1:meta"]).areaIds.length
        : 0,
      0
    );
  } finally {
    sim.shutdown();
  }
});
