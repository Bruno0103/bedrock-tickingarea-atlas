import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerUnitLoader } from "../harness/loader.mjs";
import {
  world,
  system,
  tickAsync,
  resetMockWorld,
  createMockPlayer,
  setChunkUnloaded,
  setTerrainResolver,
} from "../harness/mock_mc_server.mjs";

registerUnitLoader();

const { createStateStore } = await import("../../packs/BP/scripts/modules/core/state_store.js");
const { normalizeRectBounds } = await import("../../packs/BP/scripts/modules/core/geometry.js");
const { createBlockPalette } = await import("../../packs/BP/scripts/modules/visual/block_palette.js");
const { createMapRenderer } = await import("../../packs/BP/scripts/modules/visual/map_renderer.js");

function stripFmt(s) {
  return String(s).replace(/§[0-9a-gk-oruv]/gi, "");
}

describe("visual/map_renderer", () => {
  beforeEach(() => {
    resetMockWorld();
  });

  it("renders a uniform 13x13 Unicode block grid with active own, other, preview, and player cells", async () => {
    const store = createStateStore({ world });
    store.hydrate();
    store.upsertArea({
      id: "own1",
      cmdName: "ta_own1",
      displayName: "Own Farm",
      ownerId: "p1",
      ownerName: "Steve",
      dimensionId: "minecraft:overworld",
      shape: "rect",
      bounds: normalizeRectBounds({ x: 32, z: 0 }, { x: 47, z: 15 }),
      preset: "afk_farm",
      preload: false,
      createdAt: 1,
    });
    store.upsertArea({
      id: "oth1",
      cmdName: "ta_oth1",
      displayName: "Other Farm",
      ownerId: "p2",
      ownerName: "Alex",
      dimensionId: "minecraft:overworld",
      shape: "rect",
      bounds: normalizeRectBounds({ x: -32, z: 0 }, { x: -17, z: 15 }),
      preset: "redstone",
      preload: false,
      createdAt: 2,
    });

    setTerrainResolver((dimId, x, z) => (x >= 0 ? "minecraft:grass_block" : "minecraft:water"));
    setChunkUnloaded("minecraft:overworld", 4, 4, true);

    const player = createMockPlayer({ id: "p1", name: "Steve", location: { x: 8, y: 64, z: 8 } });
    const renderer = createMapRenderer({
      world,
      system,
      stateStore: store,
      blockPalette: createBlockPalette(),
    });

    const previewBounds = normalizeRectBounds({ x: 0, z: 32 }, { x: 15, z: 47 });
    const renderPromise = renderer.requestMapRender(player, {
      centerCx: 0,
      centerCz: 0,
      dimensionId: "minecraft:overworld",
      gridSize: 13,
      previewBounds,
      language: "pt_BR",
    });
    await tickAsync(12);
    const map = await renderPromise;

    assert.strictEqual(map.gridLines.length, 13);
    for (const line of map.gridLines) {
      assert.match(stripFmt(line), /^[█▓▒░]{13}$/);
    }
    assert.ok(map.bodyText.includes("§f█")); // player
    assert.ok(map.bodyText.includes("§a▓")); // own area
    assert.ok(map.bodyText.includes("§c▒")); // other area
    assert.ok(map.bodyText.includes("§b▓")); // preview
    assert.ok(map.bodyText.includes("§8░")); // unloaded
    assert.strictEqual(map.unloadedChunks, 1);

    // Second render hits LRU cache for all 168 loaded chunks
    const render2Promise = renderer.requestMapRender(player, {
      centerCx: 0,
      centerCz: 0,
      dimensionId: "minecraft:overworld",
      gridSize: 13,
    });
    await tickAsync(12);
    const map2 = await render2Promise;
    assert.strictEqual(map2.cachedChunks, 168);
    assert.strictEqual(map2.scannedChunks, 0);
    assert.strictEqual(renderer.getCacheStats().entries, 168);

    // Bounded invalidation
    renderer.invalidateCache("minecraft:overworld");
    assert.strictEqual(renderer.getCacheStats().entries, 0);
  });

  it("enforces bounded LRU cache eviction ceiling", async () => {
    const store = createStateStore({ world });
    store.updatePolicy({ mapTileCacheMaxEntries: 32 });
    const player = createMockPlayer({ id: "p1", name: "Steve", location: { x: 0, y: 64, z: 0 } });
    const renderer = createMapRenderer({ world, system, stateStore: store });

    const p = renderer.requestMapRender(player, {
      centerCx: 0,
      centerCz: 0,
      dimensionId: "minecraft:overworld",
      gridSize: 13,
    });
    await tickAsync(12);
    await p;
    assert.ok(renderer.getCacheStats().entries <= 32);
  });
});
