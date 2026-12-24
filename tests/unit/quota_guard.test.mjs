import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { registerUnitLoader } from "../harness/loader.mjs";
import {
  world,
  system,
  PlayerPermissionLevel,
  CommandPermissionLevel,
  createMockPlayer,
  tick,
  resetMockWorld,
} from "../harness/mock_mc_server.mjs";

registerUnitLoader();

const { createPubSub, TOPICS } = await import("../../packs/BP/scripts/modules/core/pubsub.js");
const { createStateStore, DEFAULT_POLICY } = await import("../../packs/BP/scripts/modules/core/state_store.js");
const { createLogger } = await import("../../packs/BP/scripts/modules/core/logger.js");
const { normalizeRectBounds } = await import("../../packs/BP/scripts/modules/core/geometry.js");
const {
  BEDROCK_HARD_CAPS,
  CMD_NAME_REGEX,
  POLICY_SCHEMA,
  createQuotaGuard,
} = await import("../../packs/BP/scripts/modules/engine/quota_guard.js");

function makeStoredArea(id, ownerId, minX, minZ, maxX, maxZ, dim = "minecraft:overworld") {
  const bounds = normalizeRectBounds({ x: minX, z: minZ }, { x: maxX, z: maxZ });
  return {
    id,
    cmdName: `ta_${id}`,
    displayName: `Area ${id}`,
    ownerId,
    ownerName: ownerId,
    dimensionId: dim,
    shape: "rect",
    bounds,
    preset: "afk_farm",
    preload: false,
    createdAt: 100,
  };
}

describe("engine/quota_guard", () => {
  let stateStore;
  let pubsub;
  let logger;
  let guard;

  beforeEach(() => {
    resetMockWorld();
    logger = createLogger({ minLevel: "debug" });
    pubsub = createPubSub({
      registerCanonical: true,
      logger,
      scheduleTick: (fn) => system.run(fn),
      cancelTick: (id) => system.clearRun(id),
    });
    stateStore = createStateStore({ world, pubsub, logger });
    stateStore.hydrate();
    guard = createQuotaGuard({ stateStore, pubsub, logger });
  });

  it("keeps POLICY_SCHEMA 100% synchronized with the canonical 18-key DEFAULT_POLICY", () => {
    const policyKeys = Object.keys(DEFAULT_POLICY).sort();
    const schemaKeys = Object.keys(POLICY_SCHEMA).sort();
    assert.deepEqual(schemaKeys, policyKeys);
    assert.equal(schemaKeys.length, 18);
  });

  it("enforces strict Admin RBAC (PlayerPermissionLevel.Custom === 3 is NOT admin, no spoof bypass)", () => {
    const visitor = createMockPlayer({
      playerPermissionLevel: PlayerPermissionLevel.Visitor,
      commandPermissionLevel: CommandPermissionLevel.Any,
    });
    const member = createMockPlayer({
      playerPermissionLevel: PlayerPermissionLevel.Member,
      commandPermissionLevel: CommandPermissionLevel.Any,
      name: "Admin",
      tags: ["admin", "op", "ta_user"],
    });
    // Spoofed properties must NEVER grant admin
    member.isAdmin = true;
    member.admin = true;
    member.role = "owner";

    // CRITICAL: PlayerPermissionLevel.Custom === 3 MUST return false!
    const customPerm = createMockPlayer({
      playerPermissionLevel: PlayerPermissionLevel.Custom,
      commandPermissionLevel: CommandPermissionLevel.Any,
    });

    assert.equal(guard.isAdmin(visitor), false);
    assert.equal(guard.isAdmin(member), false);
    assert.equal(guard.isAdmin(customPerm), false);
    assert.equal(guard.isAdmin(null), false);
    assert.equal(guard.isAdmin(undefined), false);
    assert.equal(guard.isAdmin("admin"), false);

    // Invalid / disconnected players fail closed
    const invalidBool = createMockPlayer({
      playerPermissionLevel: PlayerPermissionLevel.Operator,
      isValid: false,
    });
    assert.equal(guard.isAdmin(invalidBool), false);

    const invalidFn = {
      id: "p_fn",
      isValid: () => false,
      playerPermissionLevel: PlayerPermissionLevel.Operator,
    };
    assert.equal(guard.isAdmin(invalidFn), false);

    const throwingPlayer = {
      get isValid() {
        throw new Error("InvalidEntityError");
      },
    };
    assert.equal(guard.isAdmin(throwingPlayer), false);

    // Valid Operator numeric & string
    const op = createMockPlayer({ playerPermissionLevel: PlayerPermissionLevel.Operator });
    assert.equal(guard.isAdmin(op), true);
    assert.equal(guard.isAdmin({ id: "op_s", isValid: true, playerPermissionLevel: "Operator" }), true);

    // Valid CommandPermissionLevel >= GameDirectors (1..4) & string forms
    for (const lvl of [
      CommandPermissionLevel.GameDirectors,
      CommandPermissionLevel.Admin,
      CommandPermissionLevel.Host,
      CommandPermissionLevel.Owner,
      "GameDirectors",
      "Admin",
      "Host",
      "Owner",
    ]) {
      assert.equal(
        guard.isAdmin({
          id: `cpl_${lvl}`,
          isValid: true,
          playerPermissionLevel: PlayerPermissionLevel.Member,
          commandPermissionLevel: lvl,
        }),
        true
      );
    }

    // Default adminTags: ["ta_admin"]
    const tagged = createMockPlayer({ tags: ["ta_admin"] });
    assert.equal(guard.isAdmin(tagged), true);

    // Explicit empty adminTags: [] disables tag escalation
    const noTagGuard = createQuotaGuard({ stateStore, adminTags: [] });
    assert.equal(noTagGuard.isAdmin(tagged), false);
    assert.equal(noTagGuard.isAdmin(op), true);

    // Custom adminTags
    const customTagGuard = createQuotaGuard({ stateStore, adminTags: ["server_mod"] });
    assert.equal(customTagGuard.isAdmin(tagged), false);
    assert.equal(customTagGuard.isAdmin(createMockPlayer({ tags: ["server_mod"] })), true);
  });

  it("sanitizes display names safely against section codes, control chars, BiDi, whitespace, and >32 length", () => {
    assert.equal(guard.sanitizeDisplayName("§a§lIron §rFarm§"), "Iron Farm");
    assert.equal(guard.sanitizeDisplayName("Hello\n\t\rWorld\x00\x1f!"), "Hello World!");
    assert.equal(guard.sanitizeDisplayName("Safe\u200b\u202e\ufeffName"), "SafeName");
    assert.equal(guard.sanitizeDisplayName("   Multi   Space   "), "Multi Space");
    assert.equal(guard.sanitizeDisplayName("X".repeat(50)).length, 32);
    assert.equal(guard.sanitizeDisplayName(null), "");
    assert.equal(guard.sanitizeDisplayName(12345), "");
    assert.equal(guard.sanitizeDisplayName({}), "");
  });

  it("generates deterministic, injection-proof cmdNames strictly matching /^[a-z0-9_]{1,24}$/", () => {
    const payloads = [
      "a1b2c3d4",
      "ta_existing_prefix",
      "Farm; tickingarea remove_all\n/op hacker",
      "../../../etc/passwd",
      "UPPER CASE & SPACES!!",
      "🔥🗺️⚡",
      "🚀🌟✨",
      "",
      null,
      undefined,
      "very_long_area_identifier_exceeding_twenty_four_chars_12345",
    ];

    for (const raw of payloads) {
      const cmd = guard.generateCmdName(raw);
      assert.match(cmd, CMD_NAME_REGEX, `Invalid cmdName "${cmd}" for input ${JSON.stringify(raw)}`);
      assert.ok(cmd.startsWith("ta_"));
      assert.ok(cmd.length <= BEDROCK_HARD_CAPS.CMD_NAME_MAX_LENGTH);
    }

    // Distinct emoji-only inputs yield distinct deterministic hashes
    assert.notEqual(guard.generateCmdName("🔥🗺️⚡"), guard.generateCmdName("🚀🌟✨"));
    assert.equal(guard.generateCmdName("🔥🗺️⚡"), guard.generateCmdName("🔥🗺️⚡"));
    // Idempotent with existing ta_ prefix
    assert.equal(guard.generateCmdName("ta_abc123"), "ta_abc123");
  });

  it("validates coordinates against finite numbers and +/-30,000,000 world bounds", () => {
    assert.equal(guard.validateCoordinates(0, 0).ok, true);
    assert.equal(guard.validateCoordinates(-30000000, 30000000).ok, true);
    assert.equal(guard.validateCoordinates(-123.45, 678.9).ok, true);

    assert.equal(guard.validateCoordinates(30000001, 0).code, "COORDINATES_OUT_OF_BOUNDS");
    assert.equal(guard.validateCoordinates(0, -30000001).code, "COORDINATES_OUT_OF_BOUNDS");
    assert.equal(guard.validateCoordinates(NaN, 0).code, "INVALID_COORDINATES");
    assert.equal(guard.validateCoordinates(0, Infinity).code, "INVALID_COORDINATES");
    assert.equal(guard.validateCoordinates(-Infinity, 0).code, "INVALID_COORDINATES");
    assert.equal(guard.validateCoordinates("10", 20).code, "INVALID_COORDINATES");
  });

  it("enforces Galaxy A03s default quotas, RBAC flags, and Bedrock hard caps in validateCreateRequest", () => {
    const p1 = createMockPlayer({ id: "p1" });
    const p2 = createMockPlayer({ id: "p2" });
    const admin = createMockPlayer({
      id: "admin1",
      playerPermissionLevel: PlayerPermissionLevel.Operator,
    });

    // Happy path rect with negative coords
    const okRect = guard.validateCreateRequest(p1, {
      dimensionId: "minecraft:overworld",
      shape: "rect",
      from: { x: -32, z: -32 },
      to: { x: -1, z: -1 },
      displayName: "§bMy Farm",
      preset: "afk_farm",
      preload: false,
    });
    assert.equal(okRect.ok, true);
    assert.equal(okRect.computedBounds.chunkCount, 4);
    assert.equal(okRect.details.sanitizedDisplayName, "My Farm");

    // Happy path circle radius 1 (3x3 = 9 chunks)
    const okCircle = guard.validateCreateRequest(p1, {
      dimensionId: "minecraft:nether",
      shape: "circle",
      center: { x: 10, z: 10 },
      radius: 1,
    });
    assert.equal(okCircle.ok, true);
    assert.equal(okCircle.computedBounds.chunkCount, 9);

    // allowPlayerCreation: false blocks member, allows admin
    stateStore.updatePolicy({ allowPlayerCreation: false });
    assert.equal(
      guard.validateCreateRequest(p1, {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: 0, z: 0 },
        radius: 0,
      }).code,
      "CREATION_DISABLED"
    );
    assert.equal(
      guard.validateCreateRequest(admin, {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: 0, z: 0 },
        radius: 0,
      }).ok,
      true
    );
    stateStore.updatePolicy({ allowPlayerCreation: true });

    // preload: true blocked for player by default, allowed for admin
    assert.equal(
      guard.validateCreateRequest(p1, {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: 0, z: 0 },
        radius: 0,
        preload: true,
      }).code,
      "PRELOAD_FORBIDDEN"
    );
    assert.equal(
      guard.validateCreateRequest(admin, {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: 0, z: 0 },
        radius: 0,
        preload: true,
      }).ok,
      true
    );

    // maxRectChunks (9) & Bedrock 100 hard cap (enforced even for admin)
    assert.equal(
      guard.validateCreateRequest(p1, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 0, z: 0 },
        to: { x: 63, z: 47 }, // 4x3 = 12 chunks > 9
      }).code,
      "RECT_CHUNKS_EXCEEDED"
    );
    assert.equal(
      guard.validateCreateRequest(admin, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 0, z: 0 },
        to: { x: 175, z: 159 }, // 11x10 = 110 chunks > 100
      }).code,
      "BEDROCK_RECT_CHUNK_LIMIT"
    );

    // maxCircleRadius (1) & Bedrock 0..4 hard cap (enforced even for admin)
    assert.equal(
      guard.validateCreateRequest(p1, {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: 0, z: 0 },
        radius: 2,
      }).code,
      "CIRCLE_RADIUS_EXCEEDED"
    );
    assert.equal(
      guard.validateCreateRequest(admin, {
        dimensionId: "minecraft:overworld",
        shape: "circle",
        center: { x: 0, z: 0 },
        radius: 5,
      }).code,
      "INVALID_CIRCLE_RADIUS"
    );

    // Per-player chunk quota (maxChunksPerPlayer: 12)
    stateStore.upsertArea(makeStoredArea("u1", "p1", 0, 0, 47, 47)); // 3x3 = 9 chunks
    assert.equal(
      guard.validateCreateRequest(p1, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 100, z: 100 },
        to: { x: 131, z: 131 }, // 2x2 = 4 chunks -> 9+4=13 > 12
      }).code,
      "PLAYER_CHUNK_LIMIT_EXCEEDED"
    );

    // Per-player area quota (maxAreasPerPlayer: 2)
    stateStore.upsertArea(makeStoredArea("u2", "p1", 160, 0, 175, 15)); // 1 chunk (total 10)
    assert.equal(
      guard.validateCreateRequest(p1, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 320, z: 0 },
        to: { x: 335, z: 15 },
      }).code,
      "PLAYER_AREA_LIMIT_EXCEEDED"
    );

    // Exact overlap rejected vs partial overlap reported
    assert.equal(
      guard.validateCreateRequest(p2, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 0, z: 0 },
        to: { x: 47, z: 47 }, // exact match with u1
      }).code,
      "DUPLICATE_AREA_BOUNDS"
    );
    const partial = guard.validateCreateRequest(p2, {
      dimensionId: "minecraft:overworld",
      shape: "rect",
      from: { x: 32, z: 32 },
      to: { x: 63, z: 63 }, // overlaps u1 partially
    });
    assert.equal(partial.ok, true);
    assert.deepEqual(partial.details.overlappingAreaIds, ["u1"]);

    // Duplicate cmdName rejected
    assert.equal(
      guard.validateCreateRequest(p2, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 400, z: 400 },
        to: { x: 415, z: 415 },
        cmdName: "ta_u1",
      }).code,
      "DUPLICATE_CMD_NAME"
    );

    // Global chunk limit (maxGlobalChunks: 32)
    stateStore.upsertArea(makeStoredArea("g1", "p2", 500, 0, 547, 47)); // 9 chunks (19)
    stateStore.upsertArea(makeStoredArea("g2", "p3", 600, 0, 647, 47)); // 9 chunks (28)
    assert.equal(
      guard.validateCreateRequest(createMockPlayer({ id: "p4" }), {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 700, z: 0 },
        to: { x: 747, z: 31 }, // 3x2 = 6 chunks -> 28+6=34 > 32
      }).code,
      "GLOBAL_CHUNK_LIMIT_EXCEEDED"
    );

    // Global area limit (maxGlobalAreas: 6)
    stateStore.upsertArea(makeStoredArea("g3", "p4", 800, 0, 815, 15)); // 5th area (29)
    stateStore.upsertArea(makeStoredArea("g4", "p5", 900, 0, 915, 15)); // 6th area (30)
    assert.equal(
      guard.validateCreateRequest(createMockPlayer({ id: "p6" }), {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 1000, z: 0 },
        to: { x: 1015, z: 15 },
      }).code,
      "GLOBAL_AREA_LIMIT_EXCEEDED"
    );

    // Bedrock global 10-area hard cap enforced even for admin if policy was 10
    stateStore.updatePolicy({ maxGlobalAreas: 10, maxGlobalChunks: 100 });
    for (let i = 5; i <= 8; i++) {
      stateStore.upsertArea(makeStoredArea(`g${i}`, `px_${i}`, 1100 + i * 32, 0, 1115 + i * 32, 15));
    }
    assert.equal(stateStore.listAreas().length, 10);
    assert.equal(
      guard.validateCreateRequest(admin, {
        dimensionId: "minecraft:overworld",
        shape: "rect",
        from: { x: 2000, z: 0 },
        to: { x: 2015, z: 15 },
      }).code,
      "BEDROCK_GLOBAL_AREA_LIMIT"
    );
  });

  it("enforces ownership & Admin override in validateRemoveRequest and validateAdminAction", () => {
    const owner = createMockPlayer({ id: "p_owner" });
    const other = createMockPlayer({ id: "p_other" });
    const admin = createMockPlayer({
      id: "p_admin",
      playerPermissionLevel: PlayerPermissionLevel.Operator,
    });

    stateStore.upsertArea(makeStoredArea("a1", "p_owner", 0, 0, 15, 15));

    assert.deepEqual(guard.validateRemoveRequest(owner, "a1"), { ok: true, isAdminOverride: false });
    assert.deepEqual(guard.validateRemoveRequest(admin, "a1"), { ok: true, isAdminOverride: true });
    assert.equal(guard.validateRemoveRequest(other, "a1").code, "FORBIDDEN_NOT_OWNER");
    assert.equal(guard.validateRemoveRequest(owner, "missing").code, "AREA_NOT_FOUND");

    assert.equal(guard.validateAdminAction(admin, "purge_all").ok, true);
    assert.equal(guard.validateAdminAction(other, "purge_all").code, "FORBIDDEN_ADMIN_ONLY");
    assert.equal(guard.validateAdminAction(admin, "made_up_action").code, "INVALID_ADMIN_ACTION");
  });

  it("validates & clamps all 18 policy keys and wires Pub/Sub admin.policy.update.requested", () => {
    const member = createMockPlayer({ id: "m1" });
    const admin = createMockPlayer({
      id: "a1",
      commandPermissionLevel: CommandPermissionLevel.Admin,
    });

    // Direct validatePolicyPatch checks
    assert.equal(guard.validatePolicyPatch(member, { maxGlobalAreas: 8 }).code, "FORBIDDEN_ADMIN_ONLY");
    assert.equal(guard.validatePolicyPatch(admin, {}).code, "INVALID_POLICY_PATCH");
    assert.equal(guard.validatePolicyPatch(admin, { nopeKey: 1 }).code, "UNKNOWN_POLICY_KEY");
    assert.equal(guard.validatePolicyPatch(admin, { maxGlobalAreas: -1 }).code, "INVALID_POLICY_VALUE");
    assert.equal(guard.validatePolicyPatch(admin, { maxGlobalAreas: 2.5 }).code, "INVALID_POLICY_VALUE");
    assert.equal(guard.validatePolicyPatch(admin, { maxGlobalAreas: NaN }).code, "INVALID_POLICY_VALUE");
    assert.equal(guard.validatePolicyPatch(admin, { mbPerChunk: 0 }).code, "INVALID_POLICY_VALUE");
    assert.equal(guard.validatePolicyPatch(admin, { allowPlayerCreation: "yes" }).code, "INVALID_POLICY_VALUE");
    assert.equal(guard.validatePolicyPatch(admin, { defaultLanguage: "fr_FR" }).code, "INVALID_POLICY_VALUE");

    // Clamping to Bedrock / low-RAM ceilings across canonical keys
    const clamped = guard.validatePolicyPatch(admin, {
      maxGlobalAreas: 99,
      maxCircleRadius: 9,
      maxRectChunks: 500,
      pubsubMaxEventsPerTick: 999,
      pubsubMaxQueueSize: 9999,
      mbPerChunk: 64.5,
      grantStarterItem: false,
      defaultLanguage: "en_US",
    });
    assert.equal(clamped.ok, true);
    assert.deepEqual(clamped.sanitized, {
      maxGlobalAreas: 10,
      maxCircleRadius: 4,
      maxRectChunks: 100,
      pubsubMaxEventsPerTick: 256,
      pubsubMaxQueueSize: 1024,
      mbPerChunk: 32.0,
      grantStarterItem: false,
      defaultLanguage: "en_US",
    });

    // Pub/Sub integration
    const updatedEvents = [];
    const rejectedEvents = [];
    pubsub.subscribe(TOPICS.ADMIN_POLICY_UPDATED, (e) => updatedEvents.push(e));
    pubsub.subscribe(TOPICS.ADMIN_POLICY_REJECTED, (e) => rejectedEvents.push(e));

    // Non-admin rejected over Pub/Sub
    pubsub.publish(
      TOPICS.ADMIN_POLICY_UPDATE_REQUESTED,
      { player: member, patch: { maxGlobalAreas: 8 } },
      { source: "ui", correlationId: "req-1" }
    );
    tick(2);
    assert.equal(rejectedEvents.length, 1);
    assert.equal(rejectedEvents[0].payload.code, "FORBIDDEN_ADMIN_ONLY");
    assert.equal(rejectedEvents[0].meta.correlationId, "req-1");
    assert.equal(stateStore.getPolicy().maxGlobalAreas, 6);

    // Admin accepted & persisted over Pub/Sub
    pubsub.publish(
      TOPICS.ADMIN_POLICY_UPDATE_REQUESTED,
      { player: admin, patch: { maxGlobalAreas: 8, mbPerChunk: 6.0 } },
      { source: "ui", correlationId: "req-2" }
    );
    tick(2);
    assert.equal(updatedEvents.length, 1);
    assert.equal(updatedEvents[0].payload.policy.maxGlobalAreas, 8);
    assert.equal(updatedEvents[0].payload.policy.mbPerChunk, 6.0);
    assert.equal(stateStore.getPolicy().maxGlobalAreas, 8);

    guard.dispose();
  });

  it("rejects post-alignment rect bounds exceeding +/-30,000,000, preserves UTF-16 well-formed display names, and rejects __proto__ policy patches over Pub/Sub", () => {
    const p1 = createMockPlayer({ id: "p1" });
    const admin = createMockPlayer({
      id: "admin1",
      playerPermissionLevel: PlayerPermissionLevel.Operator,
    });

    // 1. Rect at x = 30,000,000 aligns to maxBlockX = 30,000,015 -> COORDINATES_OUT_OF_BOUNDS
    const edgeRect = guard.validateCreateRequest(p1, {
      dimensionId: "minecraft:overworld",
      shape: "rect",
      from: { x: 30000000, z: 0 },
      to: { x: 30000000, z: 0 },
    });
    assert.equal(edgeRect.ok, false);
    assert.equal(edgeRect.code, "COORDINATES_OUT_OF_BOUNDS");
    assert.equal(edgeRect.computedBounds.maxBlockX, 30000015);

    const edgeRectZ = guard.validateCreateRequest(p1, {
      dimensionId: "minecraft:overworld",
      shape: "rect",
      from: { x: 0, z: 30000000 },
      to: { x: 0, z: 30000000 },
    });
    assert.equal(edgeRectZ.ok, false);
    assert.equal(edgeRectZ.code, "COORDINATES_OUT_OF_BOUNDS");

    // 2. UTF-16 well-formedness in sanitizeDisplayName (no lone surrogates)
    const s1 = guard.sanitizeDisplayName("§😀Hello");
    assert.equal(s1, "Hello");
    assert.equal(s1.isWellFormed(), true);

    const s2 = guard.sanitizeDisplayName("a".repeat(31) + "😀");
    assert.equal(s2, "a".repeat(31));
    assert.ok(s2.length <= 32);
    assert.equal(s2.isWellFormed(), true);

    const s3 = guard.sanitizeDisplayName("a".repeat(30) + "😀");
    assert.equal(s3, "a".repeat(30) + "😀");
    assert.equal(s3.length, 32);
    assert.equal(s3.isWellFormed(), true);

    const s4 = guard.sanitizeDisplayName("ok\uD800bad\uDC00end");
    assert.equal(s4, "okbadend");
    assert.equal(s4.isWellFormed(), true);

    // 3. Pub/Sub admin.policy.update.requested with __proto__ (and overlapping keys) MUST reject with UNKNOWN_POLICY_KEY
    const updated = [];
    const rejected = [];
    pubsub.subscribe(TOPICS.ADMIN_POLICY_UPDATED, (e) => updated.push(e));
    pubsub.subscribe(TOPICS.ADMIN_POLICY_REJECTED, (e) => rejected.push(e));

    const patch1 = JSON.parse('{"__proto__":{"injected":true},"maxGlobalAreas":8}');
    const patch2 = JSON.parse('{"__proto__":{"maxGlobalAreas":999},"maxGlobalAreas":8}');

    assert.doesNotThrow(() => {
      pubsub.publish(TOPICS.ADMIN_POLICY_UPDATE_REQUESTED, { player: admin, patch: patch1 });
      pubsub.publish(TOPICS.ADMIN_POLICY_UPDATE_REQUESTED, { player: admin, patch: patch2 });
    });
    tick(2);

    assert.equal(updated.length, 0);
    assert.equal(rejected.length, 2);
    assert.equal(rejected[0].payload.code, "UNKNOWN_POLICY_KEY");
    assert.equal(rejected[1].payload.code, "UNKNOWN_POLICY_KEY");
    assert.equal(stateStore.getPolicy().maxGlobalAreas, DEFAULT_POLICY.maxGlobalAreas);

    guard.dispose();
  });
});
