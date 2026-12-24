/**
 * Tier 1 — Lightweight Pre-Confirmation World Demarcation (6 tests — F10)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { assertMaxParticlesPerTick } from "../harness/sim_controller.mjs";
import {
  bootFreshAddon,
  addMember,
  getParticlesVisibleTo,
  extractParticleRgb,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import { createAreaFlow, highlightAreaFlow } from "../harness/ui_driver.mjs";

test("T1-05-01: Preview spawns per-player ta:border_marker particles via player.spawnParticle invisible to other players", async () => {
  const sim = await bootFreshAddon();
  try {
    const playerA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const playerB = addMember(sim, "pB", "Bob", { location: { x: 10, y: 66, z: 10 } });

    await createAreaFlow(sim, playerA, {
      name: "PreviewOnlyA",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "cancel",
      onPreview: async () => {
        const pA = getParticlesVisibleTo(sim, playerA);
        const pB = getParticlesVisibleTo(sim, playerB);
        assert.ok(pA.length > 0, "Previewing player A must see perimeter particles");
        assert.strictEqual(pB.length, 0, "Nearby player B must NOT see player A's private preview particles");
        for (const p of pA) {
          assert.strictEqual(p.scope, "player");
          assert.strictEqual(p.effectName, "ta:border_marker");
          assert.notStrictEqual(p.effectName, "minecraft:redstone_wire_dust_particle");
          const rgb = extractParticleRgb(p);
          assert.ok(rgb, "Expected MolangVariableMap RGB color on ta:border_marker");
          assert.ok(rgb.red >= 0 && rgb.red <= 1 && rgb.green >= 0 && rgb.green <= 1 && rgb.blue >= 0 && rgb.blue <= 1);
        }
        assertMaxParticlesPerTick(sim, playerA.id, 48);
      },
    });
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-05-02: Graceful fallback to minecraft:colored_flame_particle / dimension.spawnParticle when primary unavailable", async () => {
  const sim = await bootFreshAddon({ enablePlayerSpawnParticle: false });
  try {
    sim.setFailCustomParticleEffect("ta:border_marker");
    const player = addMember(sim, "p1", "FallbackUser", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, player, {
      name: "FallbackPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        const particles = sim.getParticleLog();
        assert.ok(particles.length > 0, "Fallback particle path must still emit demarcation markers");
        assert.ok(
          particles.every((p) => p.scope === "dimension"),
          "When player.spawnParticle is unavailable, demarcation must fall back to dimension.spawnParticle"
        );
        assert.ok(
          particles.every((p) => p.effectName === "minecraft:colored_flame_particle"),
          "When ta:border_marker fails, demarcation must fall back to minecraft:colored_flame_particle"
        );
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T1-05-03: Distinct Molang RGB colors between candidate preview and existing area highlight", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "ColorCheck", { location: { x: 8, y: 66, z: 8 } });
    let previewRgb = null;

    await createAreaFlow(sim, p, {
      name: "ColoredArea",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "work",
      action: "confirm",
      onPreview: async () => {
        const previewParticles = getParticlesVisibleTo(sim, p);
        assert.ok(previewParticles.length > 0);
        previewRgb = extractParticleRgb(previewParticles[0]);
      },
    });

    sim.clearParticleLog();
    await highlightAreaFlow(sim, p, "ColoredArea");
    const highlightParticles = getParticlesVisibleTo(sim, p);
    assert.ok(highlightParticles.length > 0, "Highlight must emit particles");
    const highlightRgb = extractParticleRgb(highlightParticles[0]);

    assert.ok(previewRgb && highlightRgb, "Both preview and highlight must provide Molang RGB");
    const sameColor =
      Math.abs(previewRgb.red - highlightRgb.red) < 0.01 &&
      Math.abs(previewRgb.green - highlightRgb.green) < 0.01 &&
      Math.abs(previewRgb.blue - highlightRgb.blue) < 0.01;
    assert.strictEqual(
      sameColor,
      false,
      `Preview RGB ${JSON.stringify(previewRgb)} and Highlight RGB ${JSON.stringify(highlightRgb)} must be visually distinct`
    );
  } finally {
    sim.shutdown();
  }
});

test("T1-05-04: Non-conflicting setActionBar preview banner shown with ZERO setTitle hijacking", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "HudSafe", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, {
      name: "BannerFarm",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "cancel",
      onPreview: async () => {
        assert.ok(
          p.actionBarLog.length > 0,
          "Expected non-conflicting setActionBar preview status banner during preview"
        );
        assert.strictEqual(p.titleLog.length, 0, "Addon must NEVER hijack setTitle()");
        assert.strictEqual(p.subtitleLog.length, 0, "Addon must NEVER hijack updateSubtitle()");
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T1-05-05: Confirming or cancelling preview immediately stops all further particle emissions", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "StopCheck", { location: { x: 8, y: 66, z: 8 } });

    // Case A: Cancel stops particles
    await createAreaFlow(sim, p, {
      name: "CancelMe",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
    });
    const afterCancelCount = sim.getParticleLog().length;
    assert.ok(afterCancelCount > 0, "Preview must have emitted particles prior to Cancel");
    await sim.tick(50);
    assert.strictEqual(
      sim.getParticleLog().length,
      afterCancelCount,
      "Zero particles may be emitted after Cancel"
    );

    // Case B: Confirm stops particles
    sim.clearParticleLog();
    await createAreaFlow(sim, p, {
      name: "ConfirmMe",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "confirm",
    });
    const afterConfirmCount = sim.getParticleLog().length;
    assert.ok(afterConfirmCount > 0, "Preview must have emitted particles prior to Confirm");
    await sim.tick(50);
    assert.strictEqual(
      sim.getParticleLog().length,
      afterConfirmCount,
      "Zero particles may be emitted after Confirm"
    );
  } finally {
    sim.shutdown();
  }
});

test("T1-05-06: Zero idle tick intervals remain active when no preview or highlight sessions exist", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "IdleIntervalUser", { location: { x: 8, y: 66, z: 8 } });
    await sim.tick(5);
    assert.strictEqual(sim.getActiveIntervalCount(), 0, "Expected 0 active intervals before any preview");

    await createAreaFlow(sim, p, {
      name: "ShortPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
    });
    await sim.tick(5);
    assert.strictEqual(
      sim.getActiveIntervalCount(),
      0,
      "Demarcation interval must be cleared once active session count returns to 0"
    );

    sim.markIdleBaseline();
    await sim.tick(100);
    assert.strictEqual(sim.getIdleTickWorkCount(), 0);
  } finally {
    sim.shutdown();
  }
});
