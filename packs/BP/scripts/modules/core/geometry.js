/**
 * @module core/geometry
 * Pure deterministic chunk geometry and BDS RAM estimation helpers.
 * Zero Bedrock runtime imports; safe in both QuickJS and Node.js ESM.
 */

export const CHUNK_SIZE = 16;
export const DEFAULT_MB_PER_CHUNK = 5.0;
export const DEFAULT_MAX_PERIMETER_POINTS = 48;
export const MIN_CIRCLE_RADIUS = 0;
export const MAX_CIRCLE_RADIUS = 4;
export const MAX_LISTED_CHUNKS = 10000;

/**
 * Normalize -0 to 0.
 * @param {number} n
 * @returns {number}
 */
function normalizeZero(n) {
  return n === 0 ? 0 : n;
}

/**
 * Assert that a value is a finite number.
 * @param {unknown} value
 * @param {string} label
 */
function assertFiniteNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`);
  }
}

/**
 * Assert that a value is a finite integer.
 * @param {unknown} value
 * @param {string} label
 */
function assertFiniteInteger(value, label) {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new RangeError(`${label} must be a finite integer`);
  }
}

/**
 * Assert that a block coordinate object contains finite numeric x and z.
 * @param {unknown} point
 * @param {string} label
 */
function assertBlockXZ(point, label) {
  if (!point || typeof point !== "object") {
    throw new RangeError(`${label} must be an object with numeric x and z`);
  }
  assertFiniteNumber(point.x, `${label}.x`);
  assertFiniteNumber(point.z, `${label}.z`);
}

/**
 * Assert that a ChunkBounds object has valid ordered integer chunk coordinates.
 * @param {unknown} bounds
 * @param {string} [label="bounds"]
 */
function assertValidBounds(bounds, label = "bounds") {
  if (!bounds || typeof bounds !== "object") {
    throw new RangeError(`${label} must be an object`);
  }
  assertFiniteInteger(bounds.minCx, `${label}.minCx`);
  assertFiniteInteger(bounds.maxCx, `${label}.maxCx`);
  assertFiniteInteger(bounds.minCz, `${label}.minCz`);
  assertFiniteInteger(bounds.maxCz, `${label}.maxCz`);
  if (bounds.minCx > bounds.maxCx || bounds.minCz > bounds.maxCz) {
    throw new RangeError(`${label} min chunk coordinates cannot exceed max chunk coordinates`);
  }
}

/**
 * Construct a frozen ChunkBounds record from ordered chunk limits.
 * @param {number} minCx
 * @param {number} maxCx
 * @param {number} minCz
 * @param {number} maxCz
 * @returns {Readonly<{
 *   minCx: number,
 *   maxCx: number,
 *   minCz: number,
 *   maxCz: number,
 *   width: number,
 *   depth: number,
 *   chunkCount: number,
 *   minBlockX: number,
 *   maxBlockX: number,
 *   minBlockZ: number,
 *   maxBlockZ: number
 * }>}
 */
function buildChunkBounds(minCx, maxCx, minCz, maxCz) {
  const nMinCx = normalizeZero(minCx);
  const nMaxCx = normalizeZero(maxCx);
  const nMinCz = normalizeZero(minCz);
  const nMaxCz = normalizeZero(maxCz);
  const width = nMaxCx - nMinCx + 1;
  const depth = nMaxCz - nMinCz + 1;
  return Object.freeze({
    minCx: nMinCx,
    maxCx: nMaxCx,
    minCz: nMinCz,
    maxCz: nMaxCz,
    width,
    depth,
    chunkCount: width * depth,
    minBlockX: chunkToBlockMin(nMinCx),
    maxBlockX: chunkToBlockMax(nMaxCx),
    minBlockZ: chunkToBlockMin(nMinCz),
    maxBlockZ: chunkToBlockMax(nMaxCz),
  });
}

/**
 * Convert a block coordinate to its containing chunk coordinate using floor division.
 * Safe for negative and fractional coordinates (e.g., -1 -> -1, -16 -> -1, -17 -> -2).
 * @param {number} coord
 * @returns {number}
 */
export function blockToChunk(coord) {
  assertFiniteNumber(coord, "coord");
  return normalizeZero(Math.floor(coord / CHUNK_SIZE));
}

/**
 * Convert a chunk coordinate to its minimum inclusive block coordinate.
 * @param {number} chunkCoord
 * @returns {number}
 */
export function chunkToBlockMin(chunkCoord) {
  assertFiniteInteger(chunkCoord, "chunkCoord");
  return normalizeZero(chunkCoord * CHUNK_SIZE);
}

/**
 * Convert a chunk coordinate to its maximum inclusive block coordinate.
 * @param {number} chunkCoord
 * @returns {number}
 */
export function chunkToBlockMax(chunkCoord) {
  assertFiniteInteger(chunkCoord, "chunkCoord");
  return normalizeZero(chunkCoord * CHUNK_SIZE + (CHUNK_SIZE - 1));
}

/**
 * Normalize any two opposite block corners into chunk-aligned bounds.
 * Handles reversed corners and negative quadrants identically.
 * @param {{ x: number, z: number }} fromBlock
 * @param {{ x: number, z: number }} toBlock
 */
export function normalizeRectBounds(fromBlock, toBlock) {
  assertBlockXZ(fromBlock, "fromBlock");
  assertBlockXZ(toBlock, "toBlock");
  const cx1 = blockToChunk(fromBlock.x);
  const cx2 = blockToChunk(toBlock.x);
  const cz1 = blockToChunk(fromBlock.z);
  const cz2 = blockToChunk(toBlock.z);
  return buildChunkBounds(
    Math.min(cx1, cx2),
    Math.max(cx1, cx2),
    Math.min(cz1, cz2),
    Math.max(cz1, cz2)
  );
}

/**
 * Convert a Bedrock circle ticking area center and chunk radius (0..4) into ChunkBounds.
 * Bedrock's /tickingarea add circle loads a (2r + 1)^2 square of chunks around the center chunk.
 * @param {{ x: number, z: number }} centerBlock
 * @param {number} radiusChunks
 */
export function circleToChunkBounds(centerBlock, radiusChunks) {
  assertBlockXZ(centerBlock, "centerBlock");
  assertFiniteInteger(radiusChunks, "radiusChunks");
  if (radiusChunks < MIN_CIRCLE_RADIUS || radiusChunks > MAX_CIRCLE_RADIUS) {
    throw new RangeError(
      `radiusChunks must be an integer between ${MIN_CIRCLE_RADIUS} and ${MAX_CIRCLE_RADIUS}`
    );
  }
  const centerCx = blockToChunk(centerBlock.x);
  const centerCz = blockToChunk(centerBlock.z);
  return buildChunkBounds(
    centerCx - radiusChunks,
    centerCx + radiusChunks,
    centerCz - radiusChunks,
    centerCz + radiusChunks
  );
}

/**
 * List every covered chunk coordinate in deterministic row-major order (cz outer, cx inner).
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} bounds
 * @returns {Array<{ cx: number, cz: number }>}
 */
export function listCoveredChunks(bounds) {
  assertValidBounds(bounds);
  const width = bounds.maxCx - bounds.minCx + 1;
  const depth = bounds.maxCz - bounds.minCz + 1;
  if (width * depth > MAX_LISTED_CHUNKS) {
    throw new RangeError(`Chunk count (${width * depth}) exceeds safe listing limit (${MAX_LISTED_CHUNKS})`);
  }
  const chunks = [];
  for (let cz = bounds.minCz; cz <= bounds.maxCz; cz++) {
    for (let cx = bounds.minCx; cx <= bounds.maxCx; cx++) {
      chunks.push({ cx: normalizeZero(cx), cz: normalizeZero(cz) });
    }
  }
  return chunks;
}

/**
 * Determine whether two ChunkBounds overlap on at least one chunk.
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} a
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} b
 * @returns {boolean}
 */
export function boundsOverlap(a, b) {
  assertValidBounds(a, "a");
  assertValidBounds(b, "b");
  return (
    a.minCx <= b.maxCx &&
    a.maxCx >= b.minCx &&
    a.minCz <= b.maxCz &&
    a.maxCz >= b.minCz
  );
}

/**
 * Determine whether a chunk coordinate (cx, cz) lies within ChunkBounds (inclusive).
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} bounds
 * @param {number} cx
 * @param {number} cz
 * @returns {boolean}
 */
export function containsChunk(bounds, cx, cz) {
  assertValidBounds(bounds);
  assertFiniteInteger(cx, "cx");
  assertFiniteInteger(cz, "cz");
  return cx >= bounds.minCx && cx <= bounds.maxCx && cz >= bounds.minCz && cz <= bounds.maxCz;
}

/**
 * Generate bounded corner-first perimeter points along the inclusive outer block boundary.
 * Guarantees 1 <= result.length <= maxPoints and that every point lies inside bounds.
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} bounds
 * @param {number} y
 * @param {number} [maxPoints=48]
 * @returns {Array<{ x: number, y: number, z: number, isCorner: boolean }>}
 */
export function generatePerimeterPoints(bounds, y, maxPoints = DEFAULT_MAX_PERIMETER_POINTS) {
  assertValidBounds(bounds);
  assertFiniteNumber(y, "y");
  assertFiniteInteger(maxPoints, "maxPoints");
  if (maxPoints < 1) {
    throw new RangeError("maxPoints must be an integer >= 1");
  }

  const ny = normalizeZero(y);
  const x0 = chunkToBlockMin(bounds.minCx);
  const x1 = chunkToBlockMax(bounds.maxCx);
  const z0 = chunkToBlockMin(bounds.minCz);
  const z1 = chunkToBlockMax(bounds.maxCz);

  const corners = [
    { x: x0, y: ny, z: z0, isCorner: true },
    { x: x1, y: ny, z: z0, isCorner: true },
    { x: x1, y: ny, z: z1, isCorner: true },
    { x: x0, y: ny, z: z1, isCorner: true },
  ];

  if (maxPoints <= 4) {
    return corners.slice(0, maxPoints);
  }

  const points = corners.slice();
  const seen = new Set();
  for (const c of corners) {
    seen.add(`${c.x},${c.z}`);
  }

  const edgeBudget = maxPoints - 4;
  const spanX = x1 - x0;
  const spanZ = z1 - z0;
  const minStep = 4;

  const naturalX = Math.max(0, Math.floor(spanX / minStep) - 1);
  const naturalZ = Math.max(0, Math.floor(spanZ / minStep) - 1);

  let perX;
  let perZ;
  if (2 * (naturalX + naturalZ) <= edgeBudget) {
    perX = naturalX;
    perZ = naturalZ;
  } else {
    const totalSpan = spanX + spanZ;
    perX = Math.min(naturalX, Math.floor((edgeBudget * spanX) / (2 * totalSpan)));
    perZ = Math.min(naturalZ, Math.floor((edgeBudget * spanZ) / (2 * totalSpan)));
    let remaining = edgeBudget - 2 * (perX + perZ);
    while (remaining >= 2 && (perX < naturalX || perZ < naturalZ)) {
      if (perX < naturalX && (spanX >= spanZ || perZ >= naturalZ)) {
        perX++;
        remaining -= 2;
      } else if (perZ < naturalZ) {
        perZ++;
        remaining -= 2;
      } else {
        break;
      }
    }
  }

  const addPoint = (x, z) => {
    if (points.length >= maxPoints) return;
    const rx = normalizeZero(Math.min(x1, Math.max(x0, Math.round(x))));
    const rz = normalizeZero(Math.min(z1, Math.max(z0, Math.round(z))));
    const key = `${rx},${rz}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push({ x: rx, y: ny, z: rz, isCorner: false });
  };

  for (let i = 1; i <= perX; i++) {
    const x = x0 + (spanX * i) / (perX + 1);
    addPoint(x, z0);
    addPoint(x, z1);
  }

  for (let i = 1; i <= perZ; i++) {
    const z = z0 + (spanZ * i) / (perZ + 1);
    addPoint(x1, z);
    addPoint(x0, z);
  }

  return points.slice(0, maxPoints);
}

/**
 * Estimate BDS RAM overhead in megabytes for a given chunk count.
 * @param {number} chunkCount
 * @param {number} [mbPerChunk=5.0]
 * @returns {number}
 */
export function estimateRamMb(chunkCount, mbPerChunk = DEFAULT_MB_PER_CHUNK) {
  assertFiniteNumber(chunkCount, "chunkCount");
  assertFiniteNumber(mbPerChunk, "mbPerChunk");
  if (chunkCount < 0) {
    throw new RangeError("chunkCount must be >= 0");
  }
  if (mbPerChunk < 0) {
    throw new RangeError("mbPerChunk must be >= 0");
  }
  return normalizeZero(Math.round(chunkCount * mbPerChunk * 100) / 100);
}
