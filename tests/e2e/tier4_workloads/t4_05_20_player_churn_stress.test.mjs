/**
 * Tier 4 — Workload W5: 20-Player Churn Stress Test (Galaxy A03s Memory & Leak Invariants)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { assertMaxParticlesPerTick } from "../harness/sim_controller.mjs";
import {
  bootFreshAddon,
  addMember,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  openMapFlow,
  openAtlasWithItem,
  openAtlasWithCommand,
  dismissForm,
  assertValidMapGrid,
} from "../harness/ui_driver.mjs";

test("W5: 20-player join/map/preview/UserBusy/abrupt-disconnect churn preserves <=48 particles/refresh, 0 entities & 0 leaks", async () => {
  const sim = await bootFreshAddon({ allowCheats: false, simulationDistanceChunks: 7 });
  try {
    const allPlayerIds = [];

    // 4 waves of 5 distinct players = 20 distinct players total
    for (let wave = 0; wave < 4; wave++) {
      const wavePlayers = [];
      for (let i = 0; i < 5; i++) {
        const idx = wave * 5 + i;
        const pid = `churn_${idx}`;
        allPlayerIds.push(pid);
        const p = addMember(sim, pid, `ChurnPlayer${idx}`, {
          location: { x: (idx % 10) * 64 + 8, y: 66, z: wave * 64 + 8 },
        });
        wavePlayers.push({ p, idx });
      }

      // 1. Player 0 in wave opens 13x13 map via survival item & verifies mobile-safe grid
      const { mapForm } = await openMapFlow(sim, wavePlayers[0].p, { via: "item" });
      assertValidMapGrid(mapForm, { size: 13 });

      // 2. Player 1 in wave hits UserBusy race via /ta:atlas command and recovers cleanly
      sim.setPlayerBusyOnce(wavePlayers[1].p.id, 1);
      const cmdMenu = await openAtlasWithCommand(sim, wavePlayers[1].p);
      assert.strictEqual(cmdMenu.kind, "action");
      await dismissForm(sim, wavePlayers[1].p);

      // 3. Player 2 starts a preview then abruptly disconnects mid-preview (playerLeave cleanup!)
      await createAreaFlow(sim, wavePlayers[2].p, {
        name: `Wave${wave}_Drop`,
        shape: "rect",
        width: 2,
        depth: 2,
        preset: "afk_farm",
        action: "dismiss",
        previewInspectTicks: 12,
        onPreview: async () => {
          sim.removePlayer(wavePlayers[2].p);
        },
      });

      // 4. Player 3 opens menu and leaves abruptly while UI form is still pending
      const pendingMenu = await openAtlasWithItem(sim, wavePlayers[3].p);
      assert.strictEqual(pendingMenu.kind, "action");
      sim.removePlayer(wavePlayers[3].p);
      await sim.tick(2);

      // 5. Player 4 previews and cancels cleanly (plus wave 0 creates 1 real area to verify normal ops under churn)
      await createAreaFlow(sim, wavePlayers[4].p, {
        name: `Wave${wave}_Base`,
        shape: "rect",
        width: 1,
        depth: 1,
        preset: "redstone",
        action: wave === 0 ? "confirm" : "cancel",
      });

      // Disconnect remaining players in wave
      for (const { p } of wavePlayers) {
        if (p.isValid) sim.removePlayer(p);
      }
      await sim.tick(4);
    }

    // Rejoin one previously disconnected player to verify zero stuck UI lock or stale session
    const rejoiner = addMember(sim, "churn_2", "ChurnPlayer2", { location: { x: 128, y: 66, z: 8 } });
    const rejoinMenu = await openAtlasWithItem(sim, rejoiner);
    assert.strictEqual(rejoinMenu.kind, "action", "Rejoined player must open UI cleanly with zero stale uiLock");
    await dismissForm(sim, rejoiner);
    sim.removePlayer(rejoiner);

    // Let cleanup settle and assert ZERO leaks across all 20 players
    await sim.tick(10);
    assert.strictEqual(sim.getActiveIntervalCount(), 0, "Zero active intervals after all 20 players disconnect");
    assert.strictEqual(sim.getActiveJobs().length, 0, "Zero dangling map runJobs after all 20 players disconnect");

    const particlesAtRest = sim.getParticleLog().length;
    sim.markIdleBaseline();
    await sim.tick(40);
    assert.strictEqual(sim.getParticleLog().length, particlesAtRest, "Zero lingering particles after disconnect");
    assert.strictEqual(sim.getIdleTickWorkCount(), 0, "Zero idle tick work when all players disconnected");

    // Verify per-player <= 48 particle burst cap across every single player in the stress run
    for (const pid of allPlayerIds) {
      assertMaxParticlesPerTick(sim, pid, 48);
    }
    assert.strictEqual(sim.getAllTickingAreas().length, 1, "Only the single confirmed area from wave 0 should exist");
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
