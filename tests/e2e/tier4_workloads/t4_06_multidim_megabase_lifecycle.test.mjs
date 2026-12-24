/**
 * Tier 4 — Workload W6: Multi-Dimension Mega-Base Lifecycle (Overworld + Nether under Y=127 + End)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  addOperator,
  readPersistedState,
  getParticlesVisibleTo,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import {
  createAreaFlow,
  openMapFlow,
  openAdminPanelFlow,
  adminRevokeAreaFlow,
  assertValidMapGrid,
} from "../harness/ui_driver.mjs";

test("W6: Linked Overworld (3x3), Nether (<Y=127, 2x2) & End (void-safe, 1x1) mega-base renders maps, clamps particles, survives restart & supports Admin oversight", async () => {
  const sim = await bootFreshAddon({ simulationDistanceChunks: 7 });
  try {
    const admin = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    const builder = addMember(sim, "b1", "MegaBuilder", { location: { x: 8, y: 66, z: 8 } });

    // 1. Overworld 3x3 central base (9 chunks) + map & heightRange [-64..319] particle check
    await createAreaFlow(sim, builder, {
      name: "OW_MegaBase",
      shape: "rect",
      width: 3,
      depth: 3,
      preset: "work",
      action: "confirm",
      onPreview: async ({ previewForm }) => {
        const pts = getParticlesVisibleTo(sim, builder);
        assert.ok(pts.length > 0, "Overworld preview must spawn perimeter particles");
        for (const pt of pts) {
          assert.ok(pt.location.y >= -64 && pt.location.y <= 319, `Overworld particle Y=${pt.location.y} out of range`);
        }
        if (previewForm.plainBody && /[█▓▒░]/.test(previewForm.plainBody)) {
          assertValidMapGrid(previewForm, { size: 13 });
        }
      },
    });
    const { mapForm: owMap } = await openMapFlow(sim, builder);
    assertValidMapGrid(owMap, { size: 13, expectAtLeastDistinctColors: 2 });

    // 2. Nether 2x2 gold/barter hub (4 chunks) beneath Y=127 bedrock roof (created by admin so builder stays <= 12 chunks/player default quota)
    sim.movePlayer(admin, { x: 24, y: 60, z: 24 }, "minecraft:nether");
    const particlesBeforeNether = sim.getParticleLog().length;
    sim.clearBlockQueryLog();

    await createAreaFlow(sim, admin, {
      name: "Nether_GoldHub",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "confirm",
      onPreview: async () => {
        const netherPts = sim.getParticleLog().slice(particlesBeforeNether);
        assert.ok(netherPts.length > 0, "Nether preview must spawn perimeter particles");
        for (const pt of netherPts) {
          assert.strictEqual(pt.dimensionId, "minecraft:nether");
          assert.ok(pt.location.y >= 0 && pt.location.y <= 127, `Nether particle Y=${pt.location.y} out of [0..127]`);
        }
      },
    });

    sim.clearBlockQueryLog();
    const { mapForm: netherMap } = await openMapFlow(sim, admin);
    assertValidMapGrid(netherMap, { size: 13 });
    const netherTopmostCalls = sim
      .getBlockQueryLog()
      .filter((q) => q.dimensionId === "minecraft:nether" && q.method === "getTopmostBlock");
    assert.ok(netherTopmostCalls.length > 0, "Expected Nether map scan to invoke getTopmostBlock");
    for (const q of netherTopmostCalls) {
      assert.ok(
        typeof q.minHeight === "number" && q.minHeight <= 120,
        `Nether scanner must pass minHeight <= 120 to skip Y=127 bedrock roof, got ${q.minHeight}`
      );
    }

    // 3. The End 1x1 shulker loader (1 chunk) surrounded by void columns (builder total: 2 areas, 9 + 1 = 10 chunks <= 12 default quota)
    sim.movePlayer(builder, { x: 8, y: 64, z: 8 }, "minecraft:the_end");
    sim.setColumnTop("minecraft:the_end", 40, 40, undefined);
    sim.setColumnTop("minecraft:the_end", 56, 56, undefined);
    const particlesBeforeEnd = sim.getParticleLog().length;

    await createAreaFlow(sim, builder, {
      name: "End_Shulker",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "reset",
      action: "confirm",
      onPreview: async () => {
        const endPts = sim.getParticleLog().slice(particlesBeforeEnd);
        assert.ok(endPts.length > 0, "End preview must spawn perimeter particles");
        for (const pt of endPts) {
          assert.strictEqual(pt.dimensionId, "minecraft:the_end");
          assert.ok(pt.location.y >= 0 && pt.location.y <= 255, `End particle Y=${pt.location.y} out of [0..255]`);
        }
      },
    });
    const { mapForm: endMap } = await openMapFlow(sim, builder);
    assertValidMapGrid(endMap, { size: 13 });

    // Verify all 3 dimensions active (9 + 4 + 1 = 14 chunks)
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:overworld").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:nether").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:the_end").length, 1);
    assert.strictEqual(sim.getAllTickingAreas().reduce((s, a) => s + a.chunkCount, 0), 14);

    // 4. Full BDS Restart -> verify all 3 cross-dimension areas survive intact
    await sim.restartServer();
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:overworld").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:nether").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:the_end").length, 1);
    assert.strictEqual(readPersistedState(sim).areas.length, 3);

    // 5. Post-restart Admin dashboard & cross-dimension revoke of Nether hub
    const adminPost = addOperator(sim, "op1", "Admin", { location: { x: 8, y: 66, z: 8 } });
    const { adminForm } = await openAdminPanelFlow(sim, adminPost, { closeAfter: true });
    assert.match(adminForm.plainBody, /14/);

    await adminRevokeAreaFlow(sim, adminPost, "Nether_GoldHub", { confirm: true });
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:nether").length, 0);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:overworld").length, 1);
    assert.strictEqual(sim.getTickingAreasInDimension("minecraft:the_end").length, 1);
    assert.strictEqual(readPersistedState(sim).areas.length, 2);
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});
