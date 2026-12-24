/**
 * @module visual/block_palette
 * Bedrock 26.70 block-to-color mapping (Overworld, Nether, End + Deep Freeze 26.70 blocks)
 * rendered with uniform-width Unicode Block Elements and Bedrock `§` formatting codes.
 * Zero JSON UI overrides, zero custom font glyphs, zero external imports.
 */

export const GLYPH_SOLID = "█";
export const GLYPH_DARK = "▓";
export const GLYPH_MEDIUM = "▒";
export const GLYPH_LIGHT = "░";

/**
 * Default Nether ceiling scan offset to sample cavern floors/lava under the bedrock roof (Y=127).
 */
export const NETHER_MAX_SCAN_Y = 120;

/**
 * Canonical `§` color + glyph definitions for terrain classes.
 */
export const TERRAIN_CLASSES = Object.freeze({
  water_deep: Object.freeze({ color: "§1", glyph: GLYPH_SOLID }),
  water: Object.freeze({ color: "§9", glyph: GLYPH_SOLID }),
  lava: Object.freeze({ color: "§6", glyph: GLYPH_SOLID }),
  ice: Object.freeze({ color: "§b", glyph: GLYPH_SOLID }),
  snow: Object.freeze({ color: "§f", glyph: GLYPH_SOLID }),
  grass: Object.freeze({ color: "§a", glyph: GLYPH_SOLID }),
  foliage: Object.freeze({ color: "§2", glyph: GLYPH_SOLID }),
  sand: Object.freeze({ color: "§e", glyph: GLYPH_SOLID }),
  terracotta: Object.freeze({ color: "§c", glyph: GLYPH_SOLID }),
  nether_rock: Object.freeze({ color: "§4", glyph: GLYPH_SOLID }),
  nether_crimson: Object.freeze({ color: "§4", glyph: GLYPH_DARK }),
  nether_warped: Object.freeze({ color: "§3", glyph: GLYPH_DARK }),
  soul: Object.freeze({ color: "§8", glyph: GLYPH_DARK }),
  end_stone: Object.freeze({ color: "§e", glyph: GLYPH_MEDIUM }),
  stone: Object.freeze({ color: "§7", glyph: GLYPH_SOLID }),
  deepslate: Object.freeze({ color: "§8", glyph: GLYPH_SOLID }),
  wood: Object.freeze({ color: "§6", glyph: GLYPH_DARK }),
  ore_rich: Object.freeze({ color: "§b", glyph: GLYPH_DARK }),
  unloaded: Object.freeze({ color: "§8", glyph: GLYPH_LIGHT }),
  void: Object.freeze({ color: "§0", glyph: GLYPH_LIGHT }),
});

/**
 * Exact block ID lookup (lowercase, namespace optional on lookup).
 * Informed by Bedrock 26.70 Deep Freeze & Wilderness Bound additions.
 */
const EXACT_BLOCK_CLASS = new Map([
  // Deep Freeze 26.70 blocks
  ["minecraft:packed_ice_bricks", "ice"],
  ["minecraft:snow_bricks", "snow"],
  ["minecraft:brittle_ice", "ice"],
  ["minecraft:icicle", "ice"],
  ["minecraft:ice_crystal", "ice"],
  ["minecraft:calcite", "snow"],
  ["minecraft:polished_calcite", "snow"],
  ["minecraft:calcite_pillar", "snow"],
  ["minecraft:polished_calcite_bricks", "snow"],
  ["minecraft:chiseled_soulshale", "soul"],
  ["minecraft:soulshale", "soul"],
  // Water & ice
  ["minecraft:water", "water"],
  ["minecraft:flowing_water", "water"],
  ["minecraft:bubble_column", "water"],
  ["minecraft:ice", "ice"],
  ["minecraft:packed_ice", "ice"],
  ["minecraft:blue_ice", "ice"],
  ["minecraft:frosted_ice", "ice"],
  // Lava & fire
  ["minecraft:lava", "lava"],
  ["minecraft:flowing_lava", "lava"],
  ["minecraft:magma", "lava"],
  // Snow & cloud
  ["minecraft:snow", "snow"],
  ["minecraft:snow_layer", "snow"],
  ["minecraft:powder_snow", "snow"],
  ["minecraft:quartz_block", "snow"],
  // Grass & plants
  ["minecraft:grass_block", "grass"],
  ["minecraft:grass", "grass"],
  ["minecraft:moss_block", "grass"],
  ["minecraft:moss_carpet", "grass"],
  ["minecraft:pale_moss_block", "stone"],
  ["minecraft:mycelium", "soul"],
  ["minecraft:podzol", "wood"],
  ["minecraft:dirt", "wood"],
  ["minecraft:coarse_dirt", "wood"],
  ["minecraft:rooted_dirt", "wood"],
  ["minecraft:farmland", "wood"],
  ["minecraft:mud", "deepslate"],
  // Sand & desert
  ["minecraft:sand", "sand"],
  ["minecraft:sandstone", "sand"],
  ["minecraft:red_sand", "terracotta"],
  ["minecraft:red_sandstone", "terracotta"],
  // Nether
  ["minecraft:netherrack", "nether_rock"],
  ["minecraft:nether_brick", "nether_rock"],
  ["minecraft:nether_bricks", "nether_rock"],
  ["minecraft:red_nether_brick", "nether_rock"],
  ["minecraft:crimson_nylium", "nether_crimson"],
  ["minecraft:nether_wart_block", "nether_crimson"],
  ["minecraft:warped_nylium", "nether_warped"],
  ["minecraft:warped_wart_block", "nether_warped"],
  ["minecraft:soul_sand", "soul"],
  ["minecraft:soul_soil", "soul"],
  ["minecraft:basalt", "deepslate"],
  ["minecraft:polished_basalt", "deepslate"],
  ["minecraft:blackstone", "deepslate"],
  ["minecraft:glowstone", "sand"],
  // End
  ["minecraft:end_stone", "end_stone"],
  ["minecraft:end_bricks", "end_stone"],
  ["minecraft:end_stone_bricks", "end_stone"],
  ["minecraft:purpur_block", "terracotta"],
  ["minecraft:obsidian", "deepslate"],
  ["minecraft:crying_obsidian", "deepslate"],
  // Stone & terrain
  ["minecraft:stone", "stone"],
  ["minecraft:cobblestone", "stone"],
  ["minecraft:granite", "terracotta"],
  ["minecraft:diorite", "snow"],
  ["minecraft:andesite", "stone"],
  ["minecraft:gravel", "stone"],
  ["minecraft:clay", "stone"],
  ["minecraft:tuff", "deepslate"],
  ["minecraft:deepslate", "deepslate"],
  ["minecraft:cobbled_deepslate", "deepslate"],
  ["minecraft:bedrock", "deepslate"],
]);

/**
 * Normalize a block identifier to lowercase `namespace:name`.
 * @param {string} typeId
 * @returns {string}
 */
export function normalizeBlockId(typeId) {
  if (typeof typeId !== "string" || typeId.length === 0) return "";
  const lower = typeId.trim().toLowerCase();
  return lower.includes(":") ? lower : `minecraft:${lower}`;
}

/**
 * Classify a Bedrock block ID into a terrain color + glyph cell.
 * Safe for unknown/modded/future 26.x blocks via suffix heuristics.
 * @param {string | null | undefined} typeId
 * @param {{ dimensionId?: string, y?: number }} [context]
 * @returns {Readonly<{ color: string, glyph: string, kind: string }>}
 */
export function classifyBlock(typeId, context = {}) {
  const id = normalizeBlockId(typeId);
  const dim = context?.dimensionId ?? "minecraft:overworld";

  if (!id || id === "minecraft:air" || id === "minecraft:cave_air" || id === "minecraft:void_air") {
    if (dim === "minecraft:the_end") {
      return Object.freeze({ ...TERRAIN_CLASSES.void, kind: "void" });
    }
    return Object.freeze({ ...TERRAIN_CLASSES.unloaded, kind: "air" });
  }

  const exact = EXACT_BLOCK_CLASS.get(id);
  if (exact) {
    if (exact === "water" && typeof context?.y === "number" && context.y < 54) {
      return Object.freeze({ ...TERRAIN_CLASSES.water_deep, kind: "water_deep" });
    }
    return Object.freeze({ ...TERRAIN_CLASSES[exact], kind: exact });
  }

  // Suffix / keyword heuristics for future 26.x/27.x and custom addon blocks
  if (id.includes("water")) {
    return Object.freeze({ ...TERRAIN_CLASSES.water, kind: "water" });
  }
  if (id.includes("lava") || id.includes("magma")) {
    return Object.freeze({ ...TERRAIN_CLASSES.lava, kind: "lava" });
  }
  if (id.includes("ice") || id.includes("frost")) {
    return Object.freeze({ ...TERRAIN_CLASSES.ice, kind: "ice" });
  }
  if (id.includes("snow") || id.includes("calcite") || id.includes("quartz")) {
    return Object.freeze({ ...TERRAIN_CLASSES.snow, kind: "snow" });
  }
  if (id.includes("leaves") || id.includes("leaf") || id.includes("vine") || id.includes("fern") || id.includes("kelp")) {
    return Object.freeze({ ...TERRAIN_CLASSES.foliage, kind: "foliage" });
  }
  if (id.includes("grass") || id.includes("moss") || id.includes("bamboo") || id.includes("cactus")) {
    return Object.freeze({ ...TERRAIN_CLASSES.grass, kind: "grass" });
  }
  if (id.includes("log") || id.includes("wood") || id.includes("planks") || id.includes("bark")) {
    return Object.freeze({ ...TERRAIN_CLASSES.wood, kind: "wood" });
  }
  if (id.includes("sand")) {
    return Object.freeze({ ...TERRAIN_CLASSES.sand, kind: "sand" });
  }
  if (id.includes("terracotta") || id.includes("mesa") || id.includes("clay") || id.includes("brick")) {
    return Object.freeze({ ...TERRAIN_CLASSES.terracotta, kind: "terracotta" });
  }
  if (id.includes("diamond") || id.includes("emerald") || id.includes("amethyst") || id.includes("prismarine")) {
    return Object.freeze({ ...TERRAIN_CLASSES.ore_rich, kind: "ore_rich" });
  }
  if (id.includes("warped")) {
    return Object.freeze({ ...TERRAIN_CLASSES.nether_warped, kind: "nether_warped" });
  }
  if (id.includes("crimson") || id.includes("nether")) {
    return Object.freeze({ ...TERRAIN_CLASSES.nether_crimson, kind: "nether_crimson" });
  }
  if (id.includes("soul")) {
    return Object.freeze({ ...TERRAIN_CLASSES.soul, kind: "soul" });
  }
  if (id.includes("end_stone") || id.includes("purpur")) {
    return Object.freeze({ ...TERRAIN_CLASSES.end_stone, kind: "end_stone" });
  }
  if (id.includes("deepslate") || id.includes("basalt") || id.includes("blackstone") || id.includes("obsidian")) {
    return Object.freeze({ ...TERRAIN_CLASSES.deepslate, kind: "deepslate" });
  }

  return Object.freeze({ ...TERRAIN_CLASSES.stone, kind: "stone" });
}

/**
 * Determine safe vertical sampling range for a dimension.
 * In the Nether, starts strictly below the Y=127 bedrock roof so the map shows
 * caverns, basalt deltas, and lava seas rather than a flat ceiling.
 * @param {string} dimensionId
 * @param {{ min?: number, max?: number } | null | undefined} [heightRange]
 * @returns {{ minY: number, maxY: number, isNetherCeilingAvoided: boolean }}
 */
export function getScanHeightRange(dimensionId, heightRange = null) {
  const hrMin = typeof heightRange?.min === "number" && Number.isFinite(heightRange.min) ? heightRange.min : null;
  const hrMax = typeof heightRange?.max === "number" && Number.isFinite(heightRange.max) ? heightRange.max : null;

  if (dimensionId === "minecraft:nether") {
    const minY = hrMin ?? 0;
    const rawMax = hrMax !== null ? hrMax - 1 : 127;
    return {
      minY,
      maxY: Math.min(rawMax, NETHER_MAX_SCAN_Y),
      isNetherCeilingAvoided: true,
    };
  }
  if (dimensionId === "minecraft:the_end") {
    return {
      minY: hrMin ?? 0,
      maxY: hrMax !== null ? Math.min(hrMax - 1, 255) : 255,
      isNetherCeilingAvoided: false,
    };
  }
  return {
    minY: hrMin ?? -64,
    maxY: hrMax !== null ? Math.min(hrMax - 1, 319) : 319,
    isNetherCeilingAvoided: false,
  };
}

/**
 * Sample the representative block typeId for a single chunk center column safely.
 * Guards against unloaded chunks, missing APIs, and Nether bedrock roof.
 * @param {any} dimension
 * @param {string} dimensionId
 * @param {number} blockX
 * @param {number} blockZ
 * @returns {{ typeId: string | null, y: number, unloaded: boolean }}
 */
export function sampleColumnBlock(dimension, dimensionId, blockX, blockZ) {
  if (!dimension) {
    return { typeId: null, y: 0, unloaded: true };
  }

  const { minY, maxY, isNetherCeilingAvoided } = getScanHeightRange(dimensionId, dimension.heightRange);

  // Explicit unloaded-chunk guard (prevents LocationInUnloadedChunkError spikes)
  if (typeof dimension.isChunkLoaded === "function") {
    try {
      const checkY = dimensionId === "minecraft:nether" ? 64 : 64;
      const clampedY = Math.max(minY, Math.min(maxY, checkY));
      if (!dimension.isChunkLoaded({ x: blockX, y: clampedY, z: blockZ })) {
        return { typeId: null, y: 0, unloaded: true };
      }
    } catch {
      return { typeId: null, y: 0, unloaded: true };
    }
  }

  try {
    if (isNetherCeilingAvoided && typeof dimension.getTopmostBlock === "function") {
      const top = dimension.getTopmostBlock({ x: blockX, z: blockZ }, maxY);
      if (top && typeof top.typeId === "string") {
        const y = typeof top.location?.y === "number" ? top.location.y : 64;
        return { typeId: top.typeId, y, unloaded: false };
      }
      return { typeId: "minecraft:netherrack", y: 32, unloaded: false };
    }

    if (isNetherCeilingAvoided && typeof dimension.getBlock === "function") {
      // Fallback when getTopmostBlock is unavailable: descend from below bedrock roof
      for (let y = maxY; y >= minY; y -= 4) {
        const blk = dimension.getBlock({ x: blockX, y, z: blockZ });
        const id = blk?.typeId;
        if (id && id !== "minecraft:air" && id !== "minecraft:cave_air" && id !== "minecraft:bedrock") {
          return { typeId: id, y, unloaded: false };
        }
      }
      return { typeId: "minecraft:netherrack", y: 32, unloaded: false };
    }

    if (typeof dimension.getTopmostBlock === "function") {
      const top = dimension.getTopmostBlock({ x: blockX, z: blockZ });
      if (top && typeof top.typeId === "string") {
        const y = typeof top.location?.y === "number" ? top.location.y : 64;
        return { typeId: top.typeId, y, unloaded: false };
      }
      // Air column (e.g., End void gap)
      return { typeId: "minecraft:air", y: minY, unloaded: false };
    }

    if (typeof dimension.getBlock === "function") {
      const sampleY = dimensionId === "minecraft:the_end" ? 60 : 64;
      const blk = dimension.getBlock({ x: blockX, y: Math.max(minY, Math.min(maxY, sampleY)), z: blockZ });
      if (blk && typeof blk.typeId === "string") {
        return { typeId: blk.typeId, y: sampleY, unloaded: false };
      }
    }

    return { typeId: null, y: 0, unloaded: true };
  } catch {
    return { typeId: null, y: 0, unloaded: true };
  }
}

/**
 * Resolve a Bedrock `§` formatting code + block element cell for a chunk.
 * @param {string | null | undefined} typeId
 * @param {{ dimensionId?: string, y?: number, unloaded?: boolean }} [context]
 * @returns {Readonly<{ color: string, glyph: string, kind: string }>}
 */
export function getBlockCell(typeId, context = {}) {
  if (context?.unloaded) {
    return Object.freeze({ ...TERRAIN_CLASSES.unloaded, kind: "unloaded" });
  }
  return classifyBlock(typeId, context);
}

/**
 * Create a frozen palette wrapper object for dependency injection.
 */
export function createBlockPalette() {
  return Object.freeze({
    GLYPH_SOLID,
    GLYPH_DARK,
    GLYPH_MEDIUM,
    GLYPH_LIGHT,
    NETHER_MAX_SCAN_Y,
    TERRAIN_CLASSES,
    normalizeBlockId,
    classifyBlock,
    getScanHeightRange,
    sampleColumnBlock,
    getBlockCell,
  });
}
