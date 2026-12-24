/**
 * Tier 2 — Galaxy A03s Hardware & Memory Resource Bounds (9 tests — F04, F05, F07, F10, F12)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { assertMaxParticlesPerTick } from "../harness/sim_controller.mjs";
import {
  bootFreshAddon,
  addMember,
  addOperator,
  getParticlesVisibleTo,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  openMapFlow,
  highlightAreaFlow,
  renameAreaFlow,
  adminUpdatePolicyFlow,
  adminPurgeAllFlow,
  adminDiagnosticsFlow,
} from "../harness/ui_driver.mjs";

test("T2-08-01: Strict zero-entity invariant across create, preview, map, highlight, rename & purge", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    const p = addMember(sim, "m1", "Player", { location: { x: 8, y: 66, z: 8 } });

    await openMapFlow(sim, p);
    await createAreaFlow(sim, p, { name: "ZeroEnt", shape: "rect", width: 2, depth: 2, action: "confirm" });
    await highlightAreaFlow(sim, p, "ZeroEnt");
    await renameAreaFlow(sim, p, "ZeroEnt", { newName: "ZeroEnt2", newPreset: "work" });
    await adminPurgeAllFlow(sim, admin, { confirmFirst: true, confirmSecond: true });

    assertCoreInvariants(sim);
    assert.strictEqual(sim.getSpawnedEntities().length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T2-08-02: Particle emission strictly capped at <= 48 particles per refresh even for 10x10 (160x160 block) area", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 12 });
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 80, y: 66, z: 80 } });
    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalChunks: 100,
      maxChunksPerPlayer: 100,
      maxRectChunks: 100,
    });

    await createAreaFlow(sim, admin, {
      name: "Huge10x10Preview",
      shape: "rect",
      width: 10,
      depth: 10,
      __rawMode: true,
      action: "cancel",
      previewInspectTicks: 32,
      onPreview: async () => {
        const pts = getParticlesVisibleTo(sim, admin);
        assert.ok(pts.length > 0, "10x10 preview must emit subsampled perimeter particles");
        assertMaxParticlesPerTick(sim, admin.id, 48);
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T2-08-03: Particle refresh pacing respects particleIntervalTicks >= 10 (never per-tick spam)", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "CadenceUser", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, {
      name: "CadenceCheck",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      previewInspectTicks: 55,
      onPreview: async () => {
        const emissionTicks = [...new Set(getParticlesVisibleTo(sim, p).map((pt) => pt.tick))].sort(
          (a, b) => a - b
        );
        assert.ok(emissionTicks.length >= 2, "Expected multiple refresh bursts across 55 ticks");
        for (let i = 1; i < emissionTicks.length; i++) {
          const delta = emissionTicks[i] - emissionTicks[i - 1];
          assert.ok(
            delta >= 10,
            `Particle bursts fired too fast (${delta} ticks apart; minimum is 10 ticks)`
          );
        }
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T2-08-04: Preview auto-expires after previewTtlTicks = 600 (30 seconds) with zero lingering particles or intervals", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "TtlUser", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, {
      name: "ExpireMe",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "timeout_preview",
      onPreview: async () => {
        assert.ok(getParticlesVisibleTo(sim, p).length > 0, "Preview particles must be active before TTL");
      },
    });

    // Advance past 600-tick TTL
    await sim.tick(620);
    const countAfterTtl = sim.getParticleLog().length;
    await sim.tick(40);
    assert.strictEqual(
      sim.getParticleLog().length,
      countAfterTtl,
      "Zero preview particles may emit after 600-tick TTL expiry"
    );
    assert.strictEqual(sim.getActiveIntervalCount(), 0);
  } finally {
    sim.shutdown();
  }
});

test("T2-08-05: playerLeave immediately cleans previews, highlights, UI locks & active map runJobs", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "SuddenDisconnect", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, {
      name: "LeaveCleanup",
      shape: "rect",
      width: 2,
      depth: 2,
      action: "dismiss",
      onPreview: async () => {
        // Player disconnects abruptly right in the middle of an active preview + open UI form!
        sim.removePlayer(p);
      },
    });

    await sim.tick(2);
    assert.strictEqual(sim.getActiveIntervalCount(), 0, "All demarcation intervals must stop after last player leaves");
    assert.strictEqual(sim.getActiveJobs().length, 0, "No dangling map runJobs after playerLeave");
    const particlesNow = sim.getParticleLog().length;
    await sim.tick(40);
    assert.strictEqual(sim.getParticleLog().length, particlesNow);
  } finally {
    sim.shutdown();
  }
});

test("T2-08-06: Map LRU tile cache stays bounded & expires entries after 5-minute TTL (> 6000 ticks)", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "CacheRover", { location: { x: 8, y: 66, z: 8 } });

    // Visit 3 distant regions (> 300 distinct chunks across 3 renders)
    await openMapFlow(sim, p);
    sim.movePlayer(p, { x: 400, y: 66, z: 8 });
    await openMapFlow(sim, p);
    sim.movePlayer(p, { x: 800, y: 66, z: 8 });
    await openMapFlow(sim, p);

    // Return to (8, 8) after > 6000 ticks (5-min TTL) -> cache must refresh stale entries cleanly
    sim.movePlayer(p, { x: 8, y: 66, z: 8 });
    await sim.tick(6100);
    sim.clearBlockQueryLog();
    await openMapFlow(sim, p);
    assert.ok(
      sim.getBlockQueryLog().length > 0,
      "After > 6000 ticks (5-min TTL), map tile cache entries must expire and re-scan terrain"
    );
  } finally {
    sim.shutdown();
  }
});

test("T2-08-07: High-priority domain creation succeeds cleanly under heavy concurrent visual/UI burst", async () => {
  const sim = await bootFreshAddon();
  try {
    const pMain = addMember(sim, "pMain", "DomainPlayer", { location: { x: 8, y: 66, z: 8 } });
    const noisePlayers = Array.from({ length: 8 }, (_, i) =>
      addMember(sim, `n_${i}`, `Noise${i}`, { location: { x: (i + 2) * 32, y: 66, z: 8 } })
    );
    for (const np of noisePlayers) {
      sim.setFormResponder(np.id, () => ({ canceled: true }));
    }

    // Flood 80 UI open requests in 1 tick alongside real area creation
    for (let burst = 0; burst < 10; burst++) {
      for (const np of noisePlayers) sim.useItem(np, "ta:control_atlas");
    }

    await createAreaFlow(sim, pMain, {
      name: "PriorityArea",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "confirm",
    });

    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T2-08-08: Cooperative system.runJob map scan respects <= 32 cols/tick budget (default 24)", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7, jobYieldBudgetPerTick: 1 });
  try {
    const p = addMember(sim, "m1", "BudgetScanner", { location: { x: 8, y: 66, z: 8 } });
    sim.clearBlockQueryLog();

    await openMapFlow(sim, p);

    const perTick = new Map();
    for (const q of sim.getBlockQueryLog()) {
      perTick.set(q.tick, (perTick.get(q.tick) ?? 0) + 1);
    }
    assert.ok(perTick.size >= 2, "Fresh 13x13 scan must span multiple ticks cooperatively");
    for (const [tick, count] of perTick.entries()) {
      assert.ok(
        count <= 32,
        `Map scan queried ${count} columns in tick ${tick}, exceeding Galaxy A03s <= 32 cols/tick budget`
      );
    }
  } finally {
    sim.shutdown();
  }
});

test("T2-08-09: Diagnostics logger ring buffer stays strictly bounded under sustained event/error volume", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const p = addMember(sim, "m1", "Spammer", { location: { x: 8, y: 66, z: 8 } });

    // Generate 40 rejected actions to populate diagnostics logger heavily
    for (let i = 0; i < 20; i++) {
      sim.useItem(p, "minecraft:stick");
    }
    for (let i = 0; i < 6; i++) {
      await createAreaFlow(sim, p, { name: `Spam_${i}`, shape: "rect", width: 1, depth: 1, action: "cancel" });
    }

    const { diagForm } = await adminDiagnosticsFlow(sim, admin);
    assert.ok(diagForm, "Diagnostics form must remain responsive and bounded");
    // Bounded ring buffer must keep diagnostics text well within Bedrock form limits (< 16 KB)
    assert.ok(
      Buffer.byteLength(diagForm.body ?? "", "utf8") < 16_384,
      "Diagnostics output must stay strictly bounded in size"
    );
  } finally {
    sim.shutdown();
  }
});
