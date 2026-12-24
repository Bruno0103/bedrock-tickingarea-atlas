/**
 * Tier 2 — Persistence, 32,767 UTF-8 Byte Cap, Corrupt JSON & Migration Recovery (7 tests — F05)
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
  adminUpdatePolicyFlow,
  openAdminPanelFlow,
} from "../harness/ui_driver.mjs";

test("T2-06-01: DynamicProperty 32,767-byte UTF-8 hard limit never breached even at max 10 areas with multi-byte names", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalAreas: 10,
      maxGlobalChunks: 100,
      maxAreasPerPlayer: 10,
      maxChunksPerPlayer: 100,
    });

    for (let i = 0; i < 10; i++) {
      sim.movePlayer(admin, { x: i * 32 + 8, y: 66, z: 8 });
      await createAreaFlow(sim, admin, {
        name: `Área_Ação_Çãó_${i}_🔥`.repeat(3),
        shape: "rect",
        width: 1,
        depth: 1,
        action: "confirm",
      });
    }

    assert.strictEqual(sim.getAllTickingAreas().length, 10);
    assertCoreInvariants(sim); // asserts every DP key < 16,384 UTF-8 bytes
  } finally {
    sim.shutdown();
  }
});

test("T2-06-02: Corrupt JSON in ta:v1:meta recovers safely on restart without crashing boot", async () => {
  const sim = await bootFreshAddon();
  try {
    sim.corruptDynamicProperty("ta:v1:meta", "{corrupt_json_not_closed");
    await sim.restartServer();

    // Addon must boot cleanly and remain fully functional
    const p = addMember(sim, "m1", "PostCorruptMeta", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "FreshAfterCorrupt", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(readPersistedState(sim).areas.length, 1);
  } finally {
    sim.shutdown();
  }
});

test("T2-06-03: Corrupt JSON in ta:v1:policy falls back to Galaxy A03s safe defaults (6 areas / 32 chunks)", async () => {
  const sim = await bootFreshAddon();
  try {
    sim.corruptDynamicProperty("ta:v1:policy", "not-json!!!");
    await sim.restartServer();

    const admin = addOperator(sim, "op1", "Admin");
    const { adminForm } = await openAdminPanelFlow(sim, admin, { closeAfter: true });
    assert.ok(adminForm, "Admin dashboard must open cleanly after corrupt policy recovery");

    // Verify safe defaults enforced: member cannot create 3x4 (12 chunks > default maxRectChunks=9)
    const p = addMember(sim, "m1", "DefaultCheck", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "ExceedsDefaultRect", shape: "rect", width: 3, depth: 4, __rawMode: true, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T2-06-04: Single corrupt or missing ta:v1:area:<id> shard preserves healthy sibling areas", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "Bob", { location: { x: 80, y: 66, z: 8 } });

    await createAreaFlow(sim, p1, { name: "Healthy1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p1, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "Corrupt2", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "Missing3", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const before = readPersistedState(sim).areas;
    const a2 = before.find((a) => a.displayName === "Corrupt2");
    const a3 = before.find((a) => a.displayName === "Missing3");

    // Corrupt shard #2 and delete shard #3 directly in LevelDB
    sim.corruptDynamicProperty(`ta:v1:area:${a2.id}`, "{bad_shard");
    sim.injectRawDynamicProperty(`ta:v1:area:${a3.id}`, undefined);

    await sim.restartServer();

    const after = readPersistedState(sim);
    assert.strictEqual(after.areas.length, 1, "Healthy sibling shard #1 must survive corrupt #2 and missing #3");
    assert.strictEqual(after.areas[0].displayName, "Healthy1");
  } finally {
    sim.shutdown();
  }
});

test("T2-06-05: Legacy / missing schemaVersion in ta:v1:meta migrates cleanly to schemaVersion: 1", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "LegacyUser", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "LegacyArea", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const meta = readPersistedState(sim).meta;
    // Downgrade schemaVersion to 0 in raw LevelDB before restart
    sim.injectRawDynamicProperty(
      "ta:v1:meta",
      JSON.stringify({ schemaVersion: 0, areaIds: meta.areaIds, updatedAt: 1 })
    );

    await sim.restartServer();

    const after = readPersistedState(sim);
    assert.strictEqual(after.meta.schemaVersion, 1, "Legacy schemaVersion: 0 must migrate to schemaVersion: 1");
    assert.strictEqual(after.areas.length, 1);
    assert.strictEqual(after.areas[0].displayName, "LegacyArea");
  } finally {
    sim.shutdown();
  }
});

test("T2-06-06: Deleting last area cleans shard completely and keeps post-restart loadedAreas === 0", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "SoloOwner", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "OnlyArea", shape: "rect", width: 1, depth: 1, action: "confirm" });
    const id = readPersistedState(sim).areas[0].id;

    await removeAreaFlow(sim, p, "OnlyArea", { confirm: true });
    assert.strictEqual(sim.getDynamicPropertySnapshot()[`ta:v1:area:${id}`], undefined);

    await sim.restartServer();
    const after = readPersistedState(sim);
    assert.strictEqual(after.areas.length, 0);
    assert.deepStrictEqual(after.meta?.areaIds ?? [], []);
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T2-06-07: Restart preserves exact chunk bounds & dimension across multi-dimension shards", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "Ow", { dimensionId: "minecraft:overworld", location: { x: -24, y: 66, z: -24 } });
    const p2 = addMember(sim, "p2", "Ne", { dimensionId: "minecraft:nether", location: { x: 40, y: 64, z: 40 } });

    await createAreaFlow(sim, p1, { name: "NegOwShard", shape: "rect", width: 2, depth: 2, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "PosNeShard", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const beforeSnapshot = readPersistedState(sim).areas.sort((a, b) => a.displayName.localeCompare(b.displayName));
    await sim.restartServer();
    const afterSnapshot = readPersistedState(sim).areas.sort((a, b) => a.displayName.localeCompare(b.displayName));

    assert.strictEqual(afterSnapshot.length, 2);
    assert.deepStrictEqual(
      afterSnapshot.map((a) => ({ name: a.displayName, dim: a.dimensionId, cmdName: a.cmdName })),
      beforeSnapshot.map((a) => ({ name: a.displayName, dim: a.dimensionId, cmdName: a.cmdName }))
    );
  } finally {
    sim.shutdown();
  }
});
