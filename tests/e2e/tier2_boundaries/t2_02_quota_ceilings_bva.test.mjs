/**
 * Tier 2 — Galaxy A03s Quota Ceilings & Engine Hard Caps BVA (9 tests — F06, F08, F09, F14)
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
import { createAreaFlow, adminUpdatePolicyFlow } from "../harness/ui_driver.mjs";

test("T2-02-01: maxGlobalAreas = 6 default — 6th area succeeds, 7th area rejected", async () => {
  const sim = await bootFreshAddon();
  try {
    const players = [
      addMember(sim, "p1", "P1", { location: { x: 8, y: 66, z: 8 } }),
      addMember(sim, "p2", "P2", { location: { x: 80, y: 66, z: 8 } }),
      addMember(sim, "p3", "P3", { location: { x: 160, y: 66, z: 8 } }),
      addMember(sim, "p4", "P4", { location: { x: 240, y: 66, z: 8 } }),
    ];

    for (let i = 0; i < 3; i++) {
      await createAreaFlow(sim, players[i], { name: `G_${i}_1`, shape: "rect", width: 1, depth: 1, action: "confirm" });
      sim.movePlayer(players[i], { x: i * 80 + 40, y: 66, z: 40 });
      await createAreaFlow(sim, players[i], { name: `G_${i}_2`, shape: "rect", width: 1, depth: 1, action: "confirm" });
    }
    assert.strictEqual(sim.getAllTickingAreas().length, 6);

    // 7th area by 4th player MUST be rejected!
    await createAreaFlow(sim, players[3], { name: "G_7th_Blocked", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 6);
    assert.strictEqual(readPersistedState(sim).areas.length, 6);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-02: Engine hard ceiling 10 areas — 10th succeeds when policy raised, 11th rejected cleanly with 0 orphans", async () => {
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
      await createAreaFlow(sim, admin, { name: `Cap10_${i}`, shape: "rect", width: 1, depth: 1, action: "confirm" });
    }
    assert.strictEqual(sim.getAllTickingAreas().length, 10);
    assert.strictEqual(readPersistedState(sim).areas.length, 10);

    // 11th must fail cleanly without creating any orphan DP record
    sim.movePlayer(admin, { x: 400, y: 66, z: 8 });
    await createAreaFlow(sim, admin, { name: "Cap11_Fail", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 10);
    assert.strictEqual(readPersistedState(sim).areas.length, 10);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-03: maxGlobalChunks = 32 — exact 32 chunks succeeds, 33rd chunk rejected", async () => {
  const sim = await bootFreshAddon();
  try {
    const p1 = addMember(sim, "p1", "P1", { location: { x: 8, y: 66, z: 8 } });
    const p2 = addMember(sim, "p2", "P2", { location: { x: 100, y: 66, z: 8 } });
    const p3 = addMember(sim, "p3", "P3", { location: { x: 200, y: 66, z: 8 } });
    const p4 = addMember(sim, "p4", "P4", { location: { x: 300, y: 66, z: 8 } });

    // 9 + 9 + 9 + 1 = 28 chunks, then + 4 = 32 chunks exact!
    await createAreaFlow(sim, p1, { name: "C9_1", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 9
    await createAreaFlow(sim, p2, { name: "C9_2", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 18
    await createAreaFlow(sim, p3, { name: "C9_3", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 27
    sim.movePlayer(p3, { x: 200, y: 66, z: 80 });
    await createAreaFlow(sim, p3, { name: "C1_4", shape: "rect", width: 1, depth: 1, action: "confirm" }); // 28
    await createAreaFlow(sim, p4, { name: "C4_Exact32", shape: "rect", width: 2, depth: 2, action: "confirm" }); // 32

    const totalChunks = sim.getAllTickingAreas().reduce((acc, a) => acc + a.chunkCount, 0);
    assert.strictEqual(totalChunks, 32);

    // Adding 1 more chunk (= 33) MUST be rejected!
    sim.movePlayer(p4, { x: 300, y: 66, z: 80 });
    await createAreaFlow(sim, p4, { name: "C33_Blocked", shape: "rect", width: 1, depth: 1, action: "confirm" });
    const afterChunks = sim.getAllTickingAreas().reduce((acc, a) => acc + a.chunkCount, 0);
    assert.strictEqual(afterChunks, 32);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-04: Single-area engine hard cap 100 chunks — 10x10 succeeds when admin raises limits, 10x11 rejected", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalChunks: 100,
      maxChunksPerPlayer: 100,
      maxRectChunks: 100,
    });

    // 10x11 = 110 > 100 -> rejected cleanly
    await createAreaFlow(sim, admin, {
      name: "TooBig110",
      shape: "rect",
      width: 10,
      depth: 11,
      __rawMode: true,
      action: "confirm",
    });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);

    // 10x10 = 100 exact -> succeeds!
    await createAreaFlow(sim, admin, {
      name: "Exact100",
      shape: "rect",
      width: 10,
      depth: 10,
      __rawMode: true,
      action: "confirm",
    });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 100);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-05: maxAreasPerPlayer = 2 — 2nd area succeeds, 3rd rejected while sibling player still succeeds", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 100, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "A1", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(pA, { x: 40, y: 66, z: 8 });
    await createAreaFlow(sim, pA, { name: "A2", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.movePlayer(pA, { x: 72, y: 66, z: 8 });
    await createAreaFlow(sim, pA, { name: "A3_Rejected", shape: "rect", width: 1, depth: 1, action: "confirm" });

    assert.strictEqual(sim.getAllTickingAreas().length, 2);

    // Player B can still create normally
    await createAreaFlow(sim, pB, { name: "B1_Allowed", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 3);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-06: maxChunksPerPlayer = 12 — 9 + 3 = 12 succeeds, 9 + 4 = 13 rejected", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "Big9", shape: "rect", width: 3, depth: 3, action: "confirm" }); // 9 chunks
    sim.movePlayer(pA, { x: 80, y: 66, z: 8 });

    // 9 + 4 = 13 > 12 -> rejected!
    await createAreaFlow(sim, pA, { name: "Push13", shape: "rect", width: 2, depth: 2, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    // 9 + 3 = 12 exact -> succeeds!
    await createAreaFlow(sim, pA, { name: "Exact12", shape: "rect", width: 1, depth: 3, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);
    const sum = sim.getAllTickingAreas().reduce((acc, a) => acc + a.chunkCount, 0);
    assert.strictEqual(sum, 12);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-07: maxCircleRadius default=1 (r=1 pass, r=2 reject) & engine ceiling=4 (r=4 pass, r=5 reject)", async () => {
  const sim = await bootFreshAddon();
  try {
    const member = addMember(sim, "m1", "Member", { location: { x: 8, y: 66, z: 8 } });
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 200, y: 66, z: 200 } });

    // Under default policy, r=2 (25 chunks) MUST be rejected
    await createAreaFlow(sim, member, { name: "CircleR2Fail", shape: "circle", radius: 2, __rawMode: true, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);

    // r=1 (9 chunks) succeeds
    await createAreaFlow(sim, member, { name: "CircleR1Pass", shape: "circle", radius: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 9);

    // Admin raises policy to engine max r=4, maxGlobalChunks=100, maxChunksPerPlayer=100
    await adminUpdatePolicyFlow(sim, admin, {
      maxCircleRadius: 4,
      maxGlobalChunks: 100,
      maxChunksPerPlayer: 100,
    });

    // r=5 (121 chunks > engine cap) MUST be rejected
    await createAreaFlow(sim, admin, { name: "CircleR5Fail", shape: "circle", radius: 5, __rawMode: true, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);

    // r=4 (81 chunks) succeeds!
    await createAreaFlow(sim, admin, { name: "CircleR4Pass", shape: "circle", radius: 4, __rawMode: true, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 2);
    assert.ok(sim.getAllTickingAreas().some((a) => a.chunkCount === 81));
  } finally {
    sim.shutdown();
  }
});

test("T2-02-08: maxRectChunks = 9 default — 3x3 (9) succeeds, 3x4 (12) rejected even within per-player 12 cap", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "RectLimit", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, { name: "Rect12Fail", shape: "rect", width: 3, depth: 4, __rawMode: true, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);

    await createAreaFlow(sim, p, { name: "Rect9Pass", shape: "rect", width: 3, depth: 3, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 9);
  } finally {
    sim.shutdown();
  }
});

test("T2-02-09: Member preload=true denied while allowPlayerPreload=false; Admin preload=true succeeds", async () => {
  const sim = await bootFreshAddon();
  try {
    const member = addMember(sim, "m1", "Member", { location: { x: 8, y: 66, z: 8 } });
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 80, y: 66, z: 8 } });

    await createAreaFlow(sim, member, {
      name: "MemberPreloadAttempt",
      shape: "rect",
      width: 1,
      depth: 1,
      preload: true,
      action: "confirm",
    });
    // Either rejected completely OR forced preload=false; NEVER preload=true for non-admin!
    for (const a of sim.getAllTickingAreas()) {
      assert.strictEqual(a.preload, false, "Non-admin must NEVER create a preload=true tickingarea by default");
    }

    await createAreaFlow(sim, admin, {
      name: "AdminPreloadOk",
      shape: "rect",
      width: 1,
      depth: 1,
      preload: true,
      action: "confirm",
    });
    const preloaded = sim.getAllTickingAreas().find((a) => a.preload === true);
    assert.ok(preloaded, "Admin must be allowed to create a preload=true tickingarea");
  } finally {
    sim.shutdown();
  }
});
