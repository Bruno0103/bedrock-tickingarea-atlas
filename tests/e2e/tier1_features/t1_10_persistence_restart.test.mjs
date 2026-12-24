/**
 * Tier 1 — Sharded DynamicProperty Persistence & Simulated BDS Restart (6 tests — F05, F08)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { world } from "@minecraft/server";
import {
  bootFreshAddon,
  addMember,
  addOperator,
  readPersistedState,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  listMyAreasFlow,
  removeAreaFlow,
  adminUpdatePolicyFlow,
  normalizeText,
} from "../harness/ui_driver.mjs";

test("T1-10-01: Persisted areas survive full BDS restart (JS heap wiped, LevelDB preserved)", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "RestartFarm1", shape: "rect", width: 2, depth: 2, preset: "afk_farm", action: "confirm" });
    sim.movePlayer(p, { x: 64, y: 66, z: 8 });
    await createAreaFlow(sim, p, { name: "RestartFarm2", shape: "rect", width: 1, depth: 1, preset: "redstone", action: "confirm" });

    assert.strictEqual(sim.getAllTickingAreas().length, 2);

    // Full BDS restart!
    await sim.restartServer();

    assert.strictEqual(sim.getAllTickingAreas().length, 2);
    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 2);
    const names = areas.map((a) => a.displayName).sort();
    assert.deepStrictEqual(names, ["RestartFarm1", "RestartFarm2"]);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-10-02: Sharded DynamicProperty key layout uses ta:v1:meta, ta:v1:policy & per-area ta:v1:area:<id>", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "m2", "Bob", { location: { x: 80, y: 66, z: 80 } });

    await createAreaFlow(sim, p1, { name: "Shard1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(p1, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, p1, { name: "Shard2", shape: "rect", width: 1, depth: 1, action: "confirm" });
    await createAreaFlow(sim, p2, { name: "Shard3", shape: "rect", width: 1, depth: 1, action: "confirm" });

    const state = readPersistedState(sim);
    assert.ok(state.rawKeys.includes("ta:v1:meta"), "Must persist ta:v1:meta");
    assert.strictEqual(state.meta.schemaVersion, 1);
    assert.strictEqual(state.meta.areaIds.length, 3);

    const areaKeys = state.rawKeys.filter((k) => k.startsWith("ta:v1:area:"));
    assert.strictEqual(areaKeys.length, 3, "Must store one sharded ta:v1:area:<id> key per area");
    for (const id of state.meta.areaIds) {
      assert.ok(areaKeys.includes(`ta:v1:area:${id}`), `Missing shard key ta:v1:area:${id}`);
    }
  } finally {
    sim.shutdown();
  }
});

test("T1-10-03: Custom Admin policy overrides survive BDS restart and remain enforced", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalChunks: 24,
      allowPlayerCreation: false,
    });

    await sim.restartServer();

    const { policy } = readPersistedState(sim);
    assert.strictEqual(policy.maxGlobalChunks, 24);
    assert.strictEqual(policy.allowPlayerCreation, false);

    // Rejoined Member must still be blocked from creating an area after restart
    const member = addMember(sim, "m1", "PostRestartMember", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, member, { name: "ShouldBlock", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T1-10-04: Ephemeral previews, highlights & UI locks do NOT persist across BDS restart", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, {
      name: "EphemeralPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "dismiss",
      onPreview: async () => {
        // Trigger restart right in the middle of an active preview!
        await sim.restartServer();
      },
    });

    // After restart: zero ghost particle intervals, zero persisted preview keys
    const snap = sim.getDynamicPropertySnapshot();
    for (const key of Object.keys(snap)) {
      assert.doesNotMatch(key, /preview|highlight|lock|cache/i, `Ephemeral key "${key}" leaked into DynamicProperties`);
    }
    assert.strictEqual(sim.getActiveIntervalCount(), 0);
    const particlesBefore = sim.getParticleLog().length;
    await sim.tick(30);
    assert.strictEqual(sim.getParticleLog().length, particlesBefore);
  } finally {
    sim.shutdown();
  }
});

test("T1-10-05: Post-restart Player UI lists persisted areas & removes them cleanly", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, { name: "SurviveThenRemove", shape: "rect", width: 1, depth: 1, action: "confirm" });

    await sim.restartServer();

    const rejoined = addMember(sim, "m1", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const { listForm } = await listMyAreasFlow(sim, rejoined);
    assert.ok(
      normalizeText(listForm.buttons.map((b) => b.plainText).join(" ")).includes("survivethenremove"),
      "Persisted area must appear in My Areas after BDS restart"
    );

    await removeAreaFlow(sim, rejoined, "SurviveThenRemove", { confirm: true });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T1-10-06: Total DynamicProperty footprint stays tiny (< 8 KB total, < 1 KB/key) at full 6-area A03s cap", async () => {
  const sim = await bootFreshAddon();
  try {
    const players = [
      addMember(sim, "p1", "P1", { location: { x: 8, y: 66, z: 8 } }),
      addMember(sim, "p2", "P2", { location: { x: 80, y: 66, z: 8 } }),
      addMember(sim, "p3", "P3", { location: { x: 160, y: 66, z: 8 } }),
    ];

    for (let i = 0; i < players.length; i++) {
      await createAreaFlow(sim, players[i], { name: `Farm_${i}_A`, shape: "rect", width: 1, depth: 1, action: "confirm" });
      sim.movePlayer(players[i], { x: i * 80 + 40, y: 66, z: 40 });
      await createAreaFlow(sim, players[i], { name: `Farm_${i}_B`, shape: "rect", width: 1, depth: 1, action: "confirm" });
    }

    assert.strictEqual(sim.getAllTickingAreas().length, 6);
    const totalBytes = world.getDynamicPropertyTotalByteCount();
    assert.ok(totalBytes < 8_192, `Expected total DP bytes < 8192 for 6 areas, got ${totalBytes}`);

    const snap = sim.getDynamicPropertySnapshot();
    for (const [k, v] of Object.entries(snap)) {
      if (typeof v === "string") {
        const len = Buffer.byteLength(v, "utf8");
        assert.ok(len < 1_024, `Individual DP key "${k}" is ${len} bytes (expected < 1024)`);
      }
    }
  } finally {
    sim.shutdown();
  }
});
