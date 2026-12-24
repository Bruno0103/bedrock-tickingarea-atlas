/**
 * Tier 3 — Pairwise Interaction: Preview + Map + Highlight + Overlap Lifecycle (4 tests)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  readPersistedState,
  getParticlesVisibleTo,
  extractParticleRgb,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  openMapFlow,
  createAreaFlow,
  highlightAreaFlow,
  renameAreaFlow,
  removeAreaFlow,
  findButton,
  submitAction,
  waitForForm,
  dismissForm,
  assertValidMapGrid,
} from "../harness/ui_driver.mjs";

test("T3-01: Map pan/center + preview adjust (1x1 -> 2x2) + cancel then confirm full lifecycle", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const p = addMember(sim, "m1", "Planner", { location: { x: 8, y: 66, z: 8 } });

    // Open map and exercise panning if pan buttons exist
    const { mapForm } = await openMapFlow(sim, p, { closeAfter: false });
    assertValidMapGrid(mapForm, { size: 13 });
    if (findButton(mapForm, "pan_north")) {
      await submitAction(sim, p, mapForm, "pan_north");
      const panned = await waitForForm(sim, p, { maxTicks: 60 });
      assertValidMapGrid(panned, { size: 13 });
      if (findButton(panned, "pan_center")) {
        await submitAction(sim, p, panned, "pan_center");
        const recentered = await waitForForm(sim, p, { maxTicks: 60 });
        assertValidMapGrid(recentered, { size: 13 });
        await dismissForm(sim, p);
      } else {
        await dismissForm(sim, p);
      }
    } else {
      await dismissForm(sim, p);
    }

    // Preview 1x1 -> Cancel (0 engine areas)
    await createAreaFlow(sim, p, { name: "Draft1", shape: "rect", width: 1, depth: 1, action: "cancel" });
    assert.strictEqual(sim.getAllTickingAreas().length, 0);

    // Preview 1x1 -> Adjust to 2x2 -> Confirm (exact 4 chunks persisted)
    await createAreaFlow(sim, p, {
      name: "Final2x2",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "afk_farm",
      action: "adjust_then_confirm",
      adjustIntent: { width: 2, depth: 2 },
    });

    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 4);
    assert.strictEqual(readPersistedState(sim).areas.length, 1);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T3-02: Preview TTL expiry (600 ticks) + playerLeave mid-preview + rejoin clean creation", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Reconnecter", { location: { x: 8, y: 66, z: 8 } });

    // Phase 1: Start preview and let 600-tick TTL expire naturally
    await createAreaFlow(sim, p, { name: "Timeout1", shape: "rect", width: 1, depth: 1, action: "timeout_preview" });
    await sim.tick(620);
    assert.strictEqual(sim.getActiveIntervalCount(), 0);

    // Phase 2: Start 2nd preview then disconnect abruptly mid-preview
    await createAreaFlow(sim, p, {
      name: "Disconnect2",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "dismiss",
      onPreview: async () => {
        await sim.tick(50);
        sim.removePlayer(p);
      },
    });
    assert.strictEqual(sim.getActiveIntervalCount(), 0);
    assert.strictEqual(sim.getAllTickingAreas().length, 0);

    // Phase 3: Rejoin and create cleanly with zero stale lock or ghost preview
    const rejoined = addMember(sim, "m1", "Reconnecter", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, rejoined, { name: "CleanRejoinArea", shape: "rect", width: 1, depth: 1, action: "confirm" });
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(readPersistedState(sim).areas[0].displayName, "CleanRejoinArea");
  } finally {
    sim.shutdown();
  }
});

test("T3-03: Concurrent re-highlight by Player A + preview by Player B preserve strict per-player particle isolation", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 32, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "AliceZone", shape: "rect", width: 1, depth: 1, action: "confirm" });
    sim.clearParticleLog();

    // Alice starts re-highlighting her existing area
    await highlightAreaFlow(sim, pA, "AliceZone");
    const aliceHighlightColor = extractParticleRgb(getParticlesVisibleTo(sim, pA)[0]);

    // While Alice's highlight is active, Bob enters preview and then cancels
    await createAreaFlow(sim, pB, {
      name: "BobPreview",
      shape: "rect",
      width: 1,
      depth: 1,
      action: "cancel",
      onPreview: async () => {
        const pAParticles = getParticlesVisibleTo(sim, pA);
        const pBParticles = getParticlesVisibleTo(sim, pB);
        assert.ok(pAParticles.length > 0, "Alice must keep seeing her highlight");
        assert.ok(pBParticles.length > 0, "Bob must see his private preview");
        const bobPreviewColor = extractParticleRgb(pBParticles[0]);
        assert.ok(aliceHighlightColor && bobPreviewColor);
      },
    });

    // After Bob cancels his preview, Alice's highlight must STILL continue ticking!
    const aliceCountBefore = getParticlesVisibleTo(sim, pA).length;
    const bobCountBefore = getParticlesVisibleTo(sim, pB).length;
    await sim.tick(25);
    assert.ok(
      getParticlesVisibleTo(sim, pA).length > aliceCountBefore,
      "Cancelling Bob's preview must NOT terminate Alice's highlight"
    );
    assert.strictEqual(
      getParticlesVisibleTo(sim, pB).length,
      bobCountBefore,
      "Bob must receive 0 particles after cancelling his preview"
    );
  } finally {
    sim.shutdown();
  }
});

test("T3-04: Overlapping areas + duplicate display name + rename + remove leaves sibling intact", async () => {
  const sim = await bootFreshAddon();
  try {
    const pA = addMember(sim, "pA", "Alice", { location: { x: 8, y: 66, z: 8 } });
    const pB = addMember(sim, "pB", "Bob", { location: { x: 24, y: 66, z: 8 } });

    await createAreaFlow(sim, pA, { name: "Farm", shape: "rect", width: 2, depth: 2, action: "confirm" });
    await createAreaFlow(sim, pB, { name: "Farm", shape: "rect", width: 2, depth: 2, action: "confirm" });

    assert.strictEqual(sim.getAllTickingAreas().length, 2);
    const [a1, a2] = sim.getAllTickingAreas();
    assert.notStrictEqual(a1.name, a2.name);

    await renameAreaFlow(sim, pA, "Farm", { newName: "Farm v2", newPreset: "work" });
    await removeAreaFlow(sim, pA, "Farm v2", { confirm: true });

    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    const remaining = readPersistedState(sim).areas;
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].ownerId, pB.id);
    assert.strictEqual(remaining[0].displayName, "Farm");
  } finally {
    sim.shutdown();
  }
});
