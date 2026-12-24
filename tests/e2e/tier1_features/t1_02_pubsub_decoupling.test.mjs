/**
 * Tier 1 — Asynchronous Pub/Sub Decoupling & Runtime Hygiene (6 tests — F04, F07, F18)
 * Verified strictly via opaque-box observable BDS channels (tick boundaries, error isolation,
 * zero idle overhead, cleanup on disconnect, burst coalescing).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { EngineError } from "../harness/sim_controller.mjs";
import { bootFreshAddon, addMember, addOperator, assertCoreInvariants } from "../harness/e2e_helpers.mjs";
import {
  openAtlasWithItem,
  dismissForm,
  createAreaFlow,
  adminDiagnosticsFlow,
  waitForForm,
} from "../harness/ui_driver.mjs";

test("T1-02-01: Asynchronous Pub/Sub delivery never opens UI synchronously inside itemUse event", async () => {
  const sim = await bootFreshAddon();
  try {
    const player = addMember(sim, "m1", "AsyncUser");
    sim.setFormResponder(player.id, () => ({ defer: true }));
    const formsBefore = sim.getFormHistory().length;

    // Trigger itemUse without advancing the tick clock
    sim.useItem(player, "ta:control_atlas");
    assert.strictEqual(
      sim.getFormHistory().length,
      formsBefore,
      "Expected 0 forms opened synchronously during itemUse (must flow asynchronously through Pub/Sub)"
    );

    // Advance ticks -> async Pub/Sub flushes and presents the form
    const menu = await waitForForm(sim, player, { maxTicks: 10 });
    assert.strictEqual(menu.kind, "action");
    assert.ok(sim.getFormHistory().length > formsBefore);
    await dismissForm(sim, player);
  } finally {
    sim.shutdown();
  }
});

test("T1-02-02: Per-subscriber / per-player error isolation preserves sibling delivery in same tick", async () => {
  const sim = await bootFreshAddon();
  try {
    const failingPlayer = addMember(sim, "p_fail", "FailUser");
    const healthyPlayer = addMember(sim, "p_ok", "HealthyUser");

    sim.setFormResponder(failingPlayer.id, () => ({ defer: true }));
    sim.setFormResponder(healthyPlayer.id, () => ({ defer: true }));
    // Inject a runtime form.show() rejection for failingPlayer
    sim.injectFormErrorOnce(failingPlayer.id, new EngineError("Simulated UI fault"));

    // Fire both in the exact same tick
    sim.useItem(failingPlayer, "ta:control_atlas");
    sim.useItem(healthyPlayer, "ta:control_atlas");

    const healthyMenu = await waitForForm(sim, healthyPlayer, { maxTicks: 10 });
    assert.strictEqual(healthyMenu.kind, "action");
    assert.strictEqual(healthyMenu.playerId, healthyPlayer.id);
    await dismissForm(sim, healthyPlayer);

    // Failing player must also recover cleanly on subsequent use
    const recoveredMenu = await openAtlasWithItem(sim, failingPlayer);
    assert.strictEqual(recoveredMenu.kind, "action");
    await dismissForm(sim, failingPlayer);
  } finally {
    sim.shutdown();
  }
});

test("T1-02-03: Zero idle tick overhead across 200 idle ticks when Pub/Sub queue and sessions are empty", async () => {
  const sim = await bootFreshAddon();
  try {
    // Let all startup work completely drain
    await sim.tick(10);
    const cmdsBefore = sim.getCommandLog().length;
    const queriesBefore = sim.getBlockQueryLog().length;
    const particlesBefore = sim.getParticleLog().length;
    sim.markIdleBaseline();

    await sim.tick(200);

    assert.strictEqual(sim.getCommandLog().length, cmdsBefore);
    assert.strictEqual(sim.getBlockQueryLog().length, queriesBefore);
    assert.strictEqual(sim.getParticleLog().length, particlesBefore);
    assert.strictEqual(sim.getActiveJobs().length, 0);
    assert.strictEqual(
      sim.getIdleTickWorkCount(),
      0,
      "Expected 0 idle tick callback executions over 200 idle ticks"
    );
  } finally {
    sim.shutdown();
  }
});

test("T1-02-04: Disconnecting player unsubscribes/cleans transient sessions preventing stale delivery", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p_dc", "Leaver", { location: { x: 8, y: 66, z: 8 } });
    // Start a preview then abruptly disconnect player before confirm
    await createAreaFlow(sim, p, {
      name: "TempPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "redstone",
      action: "dismiss",
      onPreview: async () => {
        sim.removePlayer(p);
      },
    });

    const particlesAtLeave = sim.getParticleLog().length;
    await sim.tick(40);
    assert.strictEqual(
      sim.getParticleLog().length,
      particlesAtLeave,
      "Disconnected player must receive 0 stale particles after playerLeave"
    );
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
  } finally {
    sim.shutdown();
  }
});

test("T1-02-05: Admin Diagnostics exposes live Pub/Sub & system health metrics cleanly", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Admin");
    const member = addMember(sim, "m1", "Player1");
    await createAreaFlow(sim, member, {
      name: "DiagFarm",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "afk_farm",
      action: "confirm",
    });

    const { diagForm } = await adminDiagnosticsFlow(sim, admin);
    assert.ok(diagForm, "Diagnostics form must open for Admin");
    const body = `${diagForm.plainTitle}\n${diagForm.plainBody ?? ""}`;
    assert.ok(body.length > 20, "Diagnostics view must contain substantive metrics/telemetry");
    assert.match(body, /\d+/, "Diagnostics view must report numeric runtime metrics");
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-02-06: Rapid same-tick event burst coalesces/bounds cleanly without crashing or leaking", async () => {
  const sim = await bootFreshAddon();
  try {
    const players = Array.from({ length: 6 }, (_, i) =>
      addMember(sim, `burst_${i}`, `BurstUser${i}`, { location: { x: i * 16 + 8, y: 66, z: 8 } })
    );
    for (const p of players) {
      sim.setFormResponder(p.id, () => ({ defer: true }));
    }

    // Fire 3 rapid itemUse triggers per player (18 events in 1 single tick)
    for (let round = 0; round < 3; round++) {
      for (const p of players) {
        sim.useItem(p, "ta:control_atlas");
      }
    }

    await sim.tick(8);
    // Every player should have exactly 1 pending menu open cleanly (no double-open corruption)
    for (const p of players) {
      const pending = sim.getPendingForm(p.id);
      assert.ok(pending, `Expected player ${p.name} to have a cleanly opened menu`);
      assert.strictEqual(pending.kind, "action");
      await dismissForm(sim, p);
    }
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
