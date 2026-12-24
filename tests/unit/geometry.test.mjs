import { describe, it } from "node:test";
import assert from "node:assert/strict";

// Pure module: intentionally imported directly without Bedrock mock loader!
import {
  CHUNK_SIZE,
  DEFAULT_MB_PER_CHUNK,
  DEFAULT_MAX_PERIMETER_POINTS,
  MIN_CIRCLE_RADIUS,
  MAX_CIRCLE_RADIUS,
  blockToChunk,
  chunkToBlockMin,
  chunkToBlockMax,
  normalizeRectBounds,
  circleToChunkBounds,
  listCoveredChunks,
  boundsOverlap,
  containsChunk,
  generatePerimeterPoints,
  shiftChunkBounds,
  generateWireframeSegments,
  estimateRamMb,
} from "../../packs/BP/scripts/modules/core/geometry.js";

describe("core/geometry", () => {
  it("exports canonical constants", () => {
    assert.equal(CHUNK_SIZE, 16);
    assert.equal(DEFAULT_MB_PER_CHUNK, 5.0);
    assert.equal(DEFAULT_MAX_PERIMETER_POINTS, 48);
    assert.equal(MIN_CIRCLE_RADIUS, 0);
    assert.equal(MAX_CIRCLE_RADIUS, 4);
  });

  it("performs exact floor-division chunk math for positive, negative, fractional, and zero coords", () => {
    assert.equal(blockToChunk(0), 0);
    assert.equal(Object.is(blockToChunk(-0), 0), true);
    assert.equal(blockToChunk(15), 0);
    assert.equal(blockToChunk(15.99), 0);
    assert.equal(blockToChunk(16), 1);
    assert.equal(blockToChunk(-0.1), -1);
    assert.equal(blockToChunk(-1), -1);
    assert.equal(blockToChunk(-16), -1);
    assert.equal(blockToChunk(-17), -2);
    assert.equal(blockToChunk(-32), -2);
    assert.equal(blockToChunk(-33), -3);

    assert.equal(chunkToBlockMin(0), 0);
    assert.equal(Object.is(chunkToBlockMin(-0), 0), true);
    assert.equal(chunkToBlockMax(0), 15);
    assert.equal(chunkToBlockMin(1), 16);
    assert.equal(chunkToBlockMax(1), 31);
    assert.equal(chunkToBlockMin(-1), -16);
    assert.equal(chunkToBlockMax(-1), -1);
    assert.equal(chunkToBlockMin(-2), -32);
    assert.equal(chunkToBlockMax(-2), -17);

    assert.throws(() => blockToChunk(NaN), RangeError);
    assert.throws(() => blockToChunk(Infinity), RangeError);
    assert.throws(() => chunkToBlockMin(1.5), RangeError);
    assert.throws(() => chunkToBlockMax("0"), RangeError);
  });

  it("normalizes rectangular bounds identically for forward, reversed, cross-origin, and negative quadrants", () => {
    const forward = normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 31 });
    const reversed = normalizeRectBounds({ x: 31, z: 31 }, { x: 0, z: 0 });
    assert.deepEqual(forward, reversed);
    assert.equal(Object.isFrozen(forward), true);
    assert.deepEqual(forward, {
      minCx: 0,
      maxCx: 1,
      minCz: 0,
      maxCz: 1,
      width: 2,
      depth: 2,
      chunkCount: 4,
      minBlockX: 0,
      maxBlockX: 31,
      minBlockZ: 0,
      maxBlockZ: 31,
    });

    const crossOrigin = normalizeRectBounds({ x: -1, z: -1 }, { x: 0, z: 0 });
    assert.equal(crossOrigin.minCx, -1);
    assert.equal(crossOrigin.maxCx, 0);
    assert.equal(crossOrigin.minCz, -1);
    assert.equal(crossOrigin.maxCz, 0);
    assert.equal(crossOrigin.chunkCount, 4);
    assert.equal(crossOrigin.minBlockX, -16);
    assert.equal(crossOrigin.maxBlockX, 15);

    const deepNeg = normalizeRectBounds({ x: -100, z: -200 }, { x: -50, z: -150 });
    assert.equal(deepNeg.minCx, Math.floor(-100 / 16)); // -7
    assert.equal(deepNeg.maxCx, Math.floor(-50 / 16));  // -4
    assert.equal(deepNeg.minCz, Math.floor(-200 / 16)); // -13
    assert.equal(deepNeg.maxCz, Math.floor(-150 / 16)); // -10
    assert.equal(deepNeg.width, 4);
    assert.equal(deepNeg.depth, 4);
    assert.equal(deepNeg.chunkCount, 16);
  });

  it("computes Bedrock (2r+1)^2 circle chunk bounds for radius 0..4 and rejects invalid radii", () => {
    const expectedCounts = [1, 9, 25, 49, 81];
    for (let r = 0; r <= 4; r++) {
      const b = circleToChunkBounds({ x: 8, z: 8 }, r);
      assert.equal(b.width, 2 * r + 1);
      assert.equal(b.depth, 2 * r + 1);
      assert.equal(b.chunkCount, expectedCounts[r]);
      assert.equal(b.minCx, r === 0 ? 0 : -r);
      assert.equal(b.maxCx, r);
      assert.equal(b.minCz, r === 0 ? 0 : -r);
      assert.equal(b.maxCz, r);
    }

    const negCircle = circleToChunkBounds({ x: -1, z: -17 }, 1);
    // centerCx = -1, centerCz = -2
    assert.equal(negCircle.minCx, -2);
    assert.equal(negCircle.maxCx, 0);
    assert.equal(negCircle.minCz, -3);
    assert.equal(negCircle.maxCz, -1);
    assert.equal(negCircle.minBlockX, -32);
    assert.equal(negCircle.maxBlockX, 15);
    assert.equal(negCircle.minBlockZ, -48);
    assert.equal(negCircle.maxBlockZ, -1);

    assert.throws(() => circleToChunkBounds({ x: 0, z: 0 }, -1), RangeError);
    assert.throws(() => circleToChunkBounds({ x: 0, z: 0 }, 5), RangeError);
    assert.throws(() => circleToChunkBounds({ x: 0, z: 0 }, 1.5), RangeError);
    assert.throws(() => circleToChunkBounds({ x: 0, z: 0 }, NaN), RangeError);
  });

  it("lists covered chunks deterministically and detects containsChunk & boundsOverlap accurately", () => {
    const a = normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 15 }); // cx [0..1], cz [0..0]
    const chunks = listCoveredChunks(a);
    assert.deepEqual(chunks, [
      { cx: 0, cz: 0 },
      { cx: 1, cz: 0 },
    ]);

    assert.equal(containsChunk(a, 0, 0), true);
    assert.equal(containsChunk(a, 1, 0), true);
    assert.equal(containsChunk(a, 2, 0), false);
    assert.equal(containsChunk(a, 0, -1), false);

    // Adjacent non-overlapping
    const adjacent = normalizeRectBounds({ x: 32, z: 0 }, { x: 47, z: 15 }); // cx [2..2], cz [0..0]
    assert.equal(boundsOverlap(a, adjacent), false);

    // Single chunk touching overlap
    const touching = normalizeRectBounds({ x: 16, z: 0 }, { x: 47, z: 31 }); // cx [1..2], cz [0..1]
    assert.equal(boundsOverlap(a, touching), true);
  });

  it("generates corner-first perimeter points strictly <= maxPoints and strictly inside bounds", () => {
    const cases = [
      normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 }),        // 1x1
      normalizeRectBounds({ x: -16, z: -16 }, { x: 31, z: 31 }),    // 3x3 negative/positive
      normalizeRectBounds({ x: 0, z: 0 }, { x: 159, z: 15 }),       // 10x1 strip
      normalizeRectBounds({ x: -160, z: -160 }, { x: -1, z: -1 }),  // 10x10 (100 chunks)
    ];

    for (const bounds of cases) {
      const pts = generatePerimeterPoints(bounds, 64, 48);
      assert.ok(pts.length >= 4 && pts.length <= 48, `Expected 4..48 points, got ${pts.length}`);

      // First 4 points are corners
      const corners = pts.filter((p) => p.isCorner);
      assert.equal(corners.length, 4);
      const cornerSet = new Set(corners.map((c) => `${c.x},${c.z}`));
      assert.ok(cornerSet.has(`${bounds.minBlockX},${bounds.minBlockZ}`));
      assert.ok(cornerSet.has(`${bounds.maxBlockX},${bounds.minBlockZ}`));
      assert.ok(cornerSet.has(`${bounds.maxBlockX},${bounds.maxBlockZ}`));
      assert.ok(cornerSet.has(`${bounds.minBlockX},${bounds.maxBlockZ}`));

      // Every point is on the outer perimeter AND strictly inside bounds
      for (const p of pts) {
        assert.equal(p.y, 64);
        assert.ok(p.x >= bounds.minBlockX && p.x <= bounds.maxBlockX);
        assert.ok(p.z >= bounds.minBlockZ && p.z <= bounds.maxBlockZ);
        const onPerimeter =
          p.x === bounds.minBlockX ||
          p.x === bounds.maxBlockX ||
          p.z === bounds.minBlockZ ||
          p.z === bounds.maxBlockZ;
        assert.equal(onPerimeter, true);
        assert.equal(containsChunk(bounds, blockToChunk(p.x), blockToChunk(p.z)), true);
      }
    }

    // maxPoints < 4 returns subset of corners
    const b1 = normalizeRectBounds({ x: 0, z: 0 }, { x: 15, z: 15 });
    const pts2 = generatePerimeterPoints(b1, 70, 2);
    assert.equal(pts2.length, 2);
    assert.equal(pts2.every((p) => p.isCorner), true);

    assert.throws(() => generatePerimeterPoints(b1, 70, 0), RangeError);
  });

  it("estimates BDS RAM overhead accurately and rejects negative or non-finite inputs", () => {
    assert.equal(estimateRamMb(0), 0);
    assert.equal(estimateRamMb(1), 5);
    assert.equal(estimateRamMb(32), 160);
    assert.equal(estimateRamMb(10, 4.5), 45);
    assert.equal(estimateRamMb(3, 3.333), 10);

    assert.throws(() => estimateRamMb(-1), RangeError);
    assert.throws(() => estimateRamMb(NaN), RangeError);
    assert.throws(() => estimateRamMb(Infinity), RangeError);
    assert.throws(() => estimateRamMb(5, -1), RangeError);
  });

  it("shifts chunk bounds deterministically while preserving width, depth, and chunkCount", () => {
    const base = normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 15 }); // cx 0..1, cz 0..0 (2x1)
    const shifted = shiftChunkBounds(base, -2, 3);
    assert.equal(shifted.minCx, -2);
    assert.equal(shifted.maxCx, -1);
    assert.equal(shifted.minCz, 3);
    assert.equal(shifted.maxCz, 3);
    assert.equal(shifted.width, base.width);
    assert.equal(shifted.depth, base.depth);
    assert.equal(shifted.chunkCount, base.chunkCount);
    assert.equal(shifted.minBlockX, -32);
    assert.equal(shifted.maxBlockX, -1);
    assert.equal(shifted.minBlockZ, 48);
    assert.equal(shifted.maxBlockZ, 63);
    assert.throws(() => shiftChunkBounds(base, 1.5, 0), RangeError);
  });

  it("generates chunk-aligned 3D wireframe box segments strictly inside bounds check coords", () => {
    const b = normalizeRectBounds({ x: 0, z: 0 }, { x: 31, z: 15 }); // 2x1 chunks: x=[0..32], z=[0..16]
    const segs = generateWireframeSegments(b, 64, 80, { maxSegmentLength: 64, maxSegments: 48 });
    // 4 bottom edges + 4 top edges + 4 vertical corner pillars = 12 segments
    assert.equal(segs.length, 12);
    const edges = segs.filter((s) => s.kind === "edge");
    const pillars = segs.filter((s) => s.kind === "pillar");
    assert.equal(edges.length, 8);
    assert.equal(pillars.length, 4);

    // Every check coordinate lies inside the exact covered chunk bounds (no adjacent unloaded chunk false negatives)
    for (const s of segs) {
      assert.equal(containsChunk(b, blockToChunk(s.checkX), blockToChunk(s.checkZ)), true);
      assert.ok(s.length > 0);
    }

    // Large 10x10 area (160x160 blocks) splits segments while respecting maxSegments cap
    const large = normalizeRectBounds({ x: 0, z: 0 }, { x: 159, z: 159 });
    const largeSegs = generateWireframeSegments(large, 64, 80, { maxSegmentLength: 64, maxSegments: 24 });
    assert.ok(largeSegs.length > 0 && largeSegs.length <= 24);
  });
});
