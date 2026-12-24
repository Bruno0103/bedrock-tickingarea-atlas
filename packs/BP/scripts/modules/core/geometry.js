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

/**
 * Shift a ChunkBounds record by integer chunk offsets (offsetCx, offsetCz).
 * Preserves width, depth, and chunkCount deterministically.
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} bounds
 * @param {number} offsetCx
 * @param {number} offsetCz
 */
export function shiftChunkBounds(bounds, offsetCx, offsetCz) {
  assertValidBounds(bounds);
  assertFiniteInteger(offsetCx, "offsetCx");
  assertFiniteInteger(offsetCz, "offsetCz");
  return buildChunkBounds(
    bounds.minCx + offsetCx,
    bounds.maxCx + offsetCx,
    bounds.minCz + offsetCz,
    bounds.maxCz + offsetCz
  );
}

/**
 * Generate exact chunk-aligned 3D wireframe box line segments for overlay rendering.
 * Outer chunk faces span `[minCx*16, (maxCx+1)*16]` × `[minCz*16, (maxCz+1)*16]`
 * and vertically from `yBase` to `yTop`.
 *
 * Each returned horizontal edge provides `axis: "x"|"z"`, `dx/dy/dz`, `length`,
 * midpoint `(x, y, z)`, and a `checkX/checkZ` safely inside the covered chunk bounds
 * for `isChunkLoaded()` checks.
 *
 * @param {{ minCx: number, maxCx: number, minCz: number, maxCz: number }} bounds
 * @param {number} yBase
 * @param {number} yTop
 * @param {{ maxSegmentLength?: number, maxSegments?: number }} [options]
 * @returns {Array<{
 *   x: number, y: number, z: number,
 *   checkX: number, checkZ: number,
 *   dx: number, dy: number, dz: number,
 *   length: number,
 *   axis: "x"|"y"|"z",
 *   kind: "edge"|"pillar"
 * }>}
 */
export function generateWireframeSegments(bounds, yBase, yTop, options = {}) {
  assertValidBounds(bounds);
  assertFiniteNumber(yBase, "yBase");
  assertFiniteNumber(yTop, "yTop");

  const opts = options && typeof options === "object" ? options : {};
  const maxSegLen =
    typeof opts.maxSegmentLength === "number" && Number.isFinite(opts.maxSegmentLength) && opts.maxSegmentLength >= 1
      ? opts.maxSegmentLength
      : 64;
  const maxSegments =
    typeof opts.maxSegments === "number" && Number.isInteger(opts.maxSegments) && opts.maxSegments >= 1
      ? opts.maxSegments
      : 48;

  const y0 = normalizeZero(Math.min(yBase, yTop));
  const y1 = normalizeZero(Math.max(yBase, yTop));
  const height = y1 - y0;

  // Exact outer face boundaries of covered chunks (matches Java F3+G alignment)
  const x0 = chunkToBlockMin(bounds.minCx);
  const x1 = chunkToBlockMax(bounds.maxCx) + 1;
  const z0 = chunkToBlockMin(bounds.minCz);
  const z1 = chunkToBlockMax(bounds.maxCz) + 1;

  const spanX = x1 - x0;
  const spanZ = z1 - z0;
  const eps = 0.05;

  const segments = [];
  const pushSeg = (seg) => {
    if (segments.length >= maxSegments) return;
    segments.push(seg);
  };

  const countX = Math.max(1, Math.ceil(spanX / maxSegLen));
  const countZ = Math.max(1, Math.ceil(spanZ / maxSegLen));

  const yLevels = height > 0.25 ? [y0, y1] : [y0];

  // Horizontal X and Z loops (bottom, then top)
  for (const y of yLevels) {
    const segLenX = spanX / countX;
    for (let i = 0; i < countX; i++) {
      const mx = normalizeZero(x0 + (i + 0.5) * segLenX);
      const cx = Math.min(x1 - eps, Math.max(x0 + eps, mx));
      // North edge (z = z0)
      pushSeg({
        x: mx,
        y,
        z: normalizeZero(z0),
        checkX: cx,
        checkZ: normalizeZero(z0 + eps),
        dx: 1,
        dy: 0,
        dz: 0,
        length: segLenX,
        axis: "x",
        kind: "edge",
      });
      // South edge (z = z1)
      pushSeg({
        x: mx,
        y,
        z: normalizeZero(z1),
        checkX: cx,
        checkZ: normalizeZero(z1 - eps),
        dx: 1,
        dy: 0,
        dz: 0,
        length: segLenX,
        axis: "x",
        kind: "edge",
      });
    }

    const segLenZ = spanZ / countZ;
    for (let i = 0; i < countZ; i++) {
      const mz = normalizeZero(z0 + (i + 0.5) * segLenZ);
      const cz = Math.min(z1 - eps, Math.max(z0 + eps, mz));
      // West edge (x = x0)
      pushSeg({
        x: normalizeZero(x0),
        y,
        z: mz,
        checkX: normalizeZero(x0 + eps),
        checkZ: cz,
        dx: 0,
        dy: 0,
        dz: 1,
        length: segLenZ,
        axis: "z",
        kind: "edge",
      });
      // East edge (x = x1)
      pushSeg({
        x: normalizeZero(x1),
        y,
        z: mz,
        checkX: normalizeZero(x1 - eps),
        checkZ: cz,
        dx: 0,
        dy: 0,
        dz: 1,
        length: segLenZ,
        axis: "z",
        kind: "edge",
      });
    }
  }

  // 4 vertical corner pillars
  if (height > 0.25) {
    const midY = normalizeZero((y0 + y1) / 2);
    const corners = [
      { x: x0, z: z0, cx: x0 + eps, cz: z0 + eps },
      { x: x1, z: z0, cx: x1 - eps, cz: z0 + eps },
      { x: x1, z: z1, cx: x1 - eps, cz: z1 - eps },
      { x: x0, z: z1, cx: x0 + eps, cz: z1 - eps },
    ];
    for (const c of corners) {
      pushSeg({
        x: normalizeZero(c.x),
        y: midY,
        z: normalizeZero(c.z),
        checkX: normalizeZero(c.cx),
        checkZ: normalizeZero(c.cz),
        dx: 0,
        dy: 1,
        dz: 0,
        length: height,
        axis: "y",
        kind: "pillar",
      });
    }
  }

  return segments;
}

