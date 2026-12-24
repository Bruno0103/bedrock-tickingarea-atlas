/**
 * Tier 1 — White Overlay Wireframe Lines, Toggle Controls, Hide-Menu Preview & Selection Shift (F10)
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
import {
  createAreaFlow,
  highlightAreaFlow,
  openMainMenu,
  submitAction,
  submitModal,
  submitConfirm,
  waitForForm,
  dismissForm,
} from "../harness/ui_driver.mjs";

const WHITE_LINE_IDS = new Set([
  "ta:border_line",
  "ta:border_line_flat",
  "ta:border_line_vertical",
]);

test("T1-05-01: Preview emits pure-white overlay wireframe lines on dimension visible to ALL players", async () => {
  const sim = await bootFreshAddon();
  try {
    const playerA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const playerB = addMember(sim, "pB", "Bob", { location: { x: 10, y: 66, z: 10 } });

    await createAreaFlow(sim, playerA, {
      name: "PreviewAllA",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "cancel",
      onPreview: async () => {
        const pA = getParticlesVisibleTo(sim, playerA);
        const pB = getParticlesVisibleTo(sim, playerB);
        assert.ok(pA.length > 0, "Previewing player A must see white overlay lines");
        assert.strictEqual(pB.length, pA.length, "All players in dimension must see the white overlay lines");
        assert.ok(pA.some((p) => p.effectName === "ta:border_line"));
        assert.ok(pA.some((p) => p.effectName === "ta:border_line_flat"));
        assert.ok(pA.some((p) => p.effectName === "ta:border_line_vertical"));
        for (const p of pA) {
          assert.strictEqual(p.scope, "dimension");
          assert.ok(WHITE_LINE_IDS.has(p.effectName));
          const rgb = extractParticleRgb(p);
          assert.ok(rgb, "Expected white MolangVariableMap RGB color on line particles");
          assert.strictEqual(rgb.red, 1.0);
          assert.strictEqual(rgb.green, 1.0);
          assert.strictEqual(rgb.blue, 1.0);
        }
        assertMaxParticlesPerTick(sim, playerA.id, 48);
      },
    });
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-05-02: Graceful fallback to white minecraft:colored_flame_particle only for failing custom line particle", async () => {
  const sim = await bootFreshAddon({ enablePlayerSpawnParticle: false });
  try {
    sim.setFailCustomParticleEffect("ta:border_line");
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
          "Dimension scope must be used so all players remain able to see the demarcation"
        );
        // Apenas o efeito quebrado (ta:border_line) cai para o fallback branco;
        // ta:border_line_vertical e ta:border_line_flat válidos continuam sendo emitidos.
        assert.ok(
          particles.every((p) => p.effectName !== "ta:border_line"),
          "O efeito quebrado ta:border_line não deve ser emitido com sucesso no log"
        );
        const fallbacks = particles.filter((p) => p.effectName === "minecraft:colored_flame_particle");
        assert.ok(
          fallbacks.length > 0,
          "Quando ta:border_line falha, o fallback minecraft:colored_flame_particle deve ser emitido"
        );
        for (const p of fallbacks) {
          assert.deepStrictEqual(
            extractParticleRgb(p),
            { red: 1.0, green: 1.0, blue: 1.0 },
            "Toda partícula fallback deve receber cor branca via setColorRGB"
          );
        }
      },
    });
  } finally {
    sim.shutdown();
  }
});

test("T1-05-03: Both preview and toggled active areas render pure-white overlay lines toggleable from Main Menu", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "p1", "ColorCheck", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "p2", "Observer", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, {
      name: "WhiteLineArea",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "work",
      action: "confirm",
    });

    // Enable ALL area lines from Main Menu
    sim.clearParticleLog();
    const menu1 = await openMainMenu(sim, pA);
    await submitAction(sim, pA, menu1, "lines_toggle");
    await sim.tick(12);
    assert.ok(getParticlesVisibleTo(sim, pA).length > 0, "Global toggle ON must display white lines to player A");
    assert.ok(getParticlesVisibleTo(sim, pB).length > 0, "Global toggle ON must display white lines to ALL players");
    const rgb = extractParticleRgb(getParticlesVisibleTo(sim, pA)[0]);
    assert.deepStrictEqual(rgb, { red: 1.0, green: 1.0, blue: 1.0 });

    // Disable ALL area lines from Main Menu
    const menu2 = await waitForForm(sim, pA);
    await submitAction(sim, pA, menu2, "lines_toggle");
    await dismissForm(sim, pA);
    const countAfterOff = sim.getParticleLog().length;
    await sim.tick(30);
    assert.strictEqual(sim.getParticleLog().length, countAfterOff, "Global toggle OFF must stop white lines immediately");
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

test("T1-05-05: Confirming or cancelling preview immediately stops all further line emissions", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "StopCheck", { location: { x: 8, y: 66, z: 8 } });

    // Case A: Cancel stops lines
    await createAreaFlow(sim, p, {
      name: "CancelMe",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
    });
    const afterCancelCount = sim.getParticleLog().length;
    assert.ok(afterCancelCount > 0, "Preview must have emitted white lines prior to Cancel");
    await sim.tick(50);
    assert.strictEqual(
      sim.getParticleLog().length,
      afterCancelCount,
      "Zero line particles may be emitted after Cancel"
    );

    // Case B: Confirm stops preview lines
    sim.clearParticleLog();
    await createAreaFlow(sim, p, {
      name: "ConfirmMe",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "confirm",
    });
    const afterConfirmCount = sim.getParticleLog().length;
    assert.ok(afterConfirmCount > 0, "Preview must have emitted white lines prior to Confirm");
    await sim.tick(50);
    assert.strictEqual(
      sim.getParticleLog().length,
      afterConfirmCount,
      "Zero preview line particles may be emitted after Confirm"
    );
  } finally {
    sim.shutdown();
  }
});

test("T1-05-06: Zero idle tick intervals remain active when no preview or toggled areas exist", async () => {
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

test("T1-05-07: Player can hide menu to inspect white lines, shift selection, and confirm shifted bounds", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "p1", "Inspector", { location: { x: 8, y: 66, z: 8 } }); // chunk (0, 0)

    const mainMenu = await openMainMenu(sim, p);
    await submitAction(sim, p, mainMenu, "create_area");
    const modal = await waitForForm(sim, p);
    await submitModal(sim, p, modal, {
      displayName: "ShiftedFarm",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "afk_farm",
    });
    const preview1 = await waitForForm(sim, p, { maxTicks: 60 });

    // Hide menu to inspect white lines BEFORE confirming!
    await submitAction(sim, p, preview1, "hide_menu");
    assert.strictEqual(sim.getPendingForm(p.id), null, "Menu must be closed during inspection");
    assert.strictEqual(sim.getAllTickingAreas().length, 0, "No /tickingarea may exist yet while inspecting");

    const countAtHide = sim.getParticleLog().length;
    await sim.tick(30);
    assert.ok(sim.getParticleLog().length > countAtHide, "White overlay lines must stay visible while menu is hidden");

    // Reopen Atlas -> resumes directly at Preview screen
    const resumedPreview = await openMainMenu(sim, p);
    assert.ok(resumedPreview.plainTitle.toLowerCase().includes("shiftedfarm"), "Reopening Atlas must resume active Preview");

    // Open Shift Selection -> move East (+1 cx) and South (+1 cz)
    await submitAction(sim, p, resumedPreview, "shift_selection");
    const shiftMenu = await waitForForm(sim, p);
    await submitAction(sim, p, shiftMenu, "pan_east");
    const shiftMenu2 = await waitForForm(sim, p);
    await submitAction(sim, p, shiftMenu2, "pan_south");
    const shiftMenu3 = await waitForForm(sim, p);
    await submitAction(sim, p, shiftMenu3, "back");

    const shiftedPreview = await waitForForm(sim, p, { maxTicks: 60 });
    assert.ok(shiftedPreview.plainBody.includes("ΔX=1"), "Preview must display updated X chunk offset");
    assert.ok(shiftedPreview.plainBody.includes("ΔZ=1"), "Preview must display updated Z chunk offset");

    // Confirm creation -> area must be created at shifted chunk (1, 1) = blocks [16..31, 16..31]
    await submitConfirm(sim, p, shiftedPreview, true);
    await sim.tick(6);
    const areas = sim.getAllTickingAreas();
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].minCx, 1);
    assert.strictEqual(areas[0].minCz, 1);
    assert.strictEqual(areas[0].maxCx, 1);
    assert.strictEqual(areas[0].maxCz, 1);
  } finally {
    sim.shutdown();
  }
});
