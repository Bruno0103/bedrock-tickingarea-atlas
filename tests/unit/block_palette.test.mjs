import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  GLYPH_SOLID,
  GLYPH_LIGHT,
  NETHER_MAX_SCAN_Y,
  classifyBlock,
  getScanHeightRange,
  sampleColumnBlock,
  getBlockCell,
} from "../../packs/BP/scripts/modules/visual/block_palette.js";

describe("visual/block_palette", () => {
  it("classifies 26.70 Deep Freeze blocks and classic terrain blocks deterministically", () => {
    assert.strictEqual(classifyBlock("minecraft:packed_ice_bricks").kind, "ice");
    assert.strictEqual(classifyBlock("minecraft:snow_bricks").kind, "snow");
    assert.strictEqual(classifyBlock("minecraft:brittle_ice").kind, "ice");
    assert.strictEqual(classifyBlock("minecraft:polished_calcite").kind, "snow");
    assert.strictEqual(classifyBlock("minecraft:chiseled_soulshale").kind, "soul");
    assert.strictEqual(classifyBlock("minecraft:grass_block").kind, "grass");
    assert.strictEqual(classifyBlock("minecraft:water", { y: 40 }).kind, "water_deep");
    assert.strictEqual(classifyBlock("minecraft:water", { y: 62 }).kind, "water");
    assert.strictEqual(classifyBlock("minecraft:lava").kind, "lava");
    assert.strictEqual(classifyBlock("custom:unknown_future_frost_block").kind, "ice");
    assert.strictEqual(classifyBlock("custom:completely_new_block").kind, "stone");
  });

  it("avoids the Nether bedrock roof (Y=127) and marks End air as void", () => {
    const netherRange = getScanHeightRange("minecraft:nether", { min: 0, max: 128 });
    assert.strictEqual(netherRange.isNetherCeilingAvoided, true);
    assert.ok(netherRange.maxY <= NETHER_MAX_SCAN_Y);

    const endAir = classifyBlock("minecraft:air", { dimensionId: "minecraft:the_end" });
    assert.strictEqual(endAir.kind, "void");
    assert.strictEqual(endAir.glyph, GLYPH_LIGHT);
  });

  it("guards unloaded chunks and handles missing APIs cleanly", () => {
    const unloadedDim = {
      heightRange: { min: -64, max: 320 },
      isChunkLoaded: () => false,
      getTopmostBlock: () => {
        throw new Error("should not be called when unloaded");
      },
    };
    const sample = sampleColumnBlock(unloadedDim, "minecraft:overworld", 8, 8);
    assert.strictEqual(sample.unloaded, true);
    const cell = getBlockCell(sample.typeId, { unloaded: sample.unloaded });
    assert.strictEqual(cell.kind, "unloaded");
    assert.strictEqual(cell.glyph, GLYPH_LIGHT);

    const loadedDim = {
      heightRange: { min: -64, max: 320 },
      isChunkLoaded: () => true,
      getTopmostBlock: () => ({ typeId: "minecraft:grass_block", location: { y: 64 } }),
    };
    const ok = sampleColumnBlock(loadedDim, "minecraft:overworld", 8, 8);
    assert.strictEqual(ok.unloaded, false);
    assert.strictEqual(getBlockCell(ok.typeId).glyph, GLYPH_SOLID);
  });
});
