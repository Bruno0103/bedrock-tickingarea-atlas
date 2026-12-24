# API Reference — Bedrock TickingArea Atlas

> **Target Runtime**: Minecraft: Bedrock Edition **26.70** (QuickJS ESM) & Node.js **22+** ESM
> **Purpose**: Exhaustive, self-contained module API catalog matching 100% of exported constants, factories, methods, types, error codes, and unit-test harness utilities so developers and downstream milestones never need to re-read source code.
> **Related Docs**: [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`PUBSUB_TOPICS.md`](./PUBSUB_TOPICS.md)

---

## 1. Shared Data Types & Error Code Catalog

### 1.1 Core Domain Types

```ts
type DimensionId = "minecraft:overworld" | "minecraft:nether" | "minecraft:the_end";
type AreaShape = "rect" | "circle";
type AreaPreset = "afk_farm" | "redstone" | "work" | "reset" | "custom";
type LanguageCode = "pt_BR" | "en_US";

interface ChunkBounds {
  readonly minCx: number;
  readonly maxCx: number;
  readonly minCz: number;
  readonly maxCz: number;
  readonly width: number;       // maxCx - minCx + 1
  readonly depth: number;       // maxCz - minCz + 1
  readonly chunkCount: number;  // width * depth
  readonly minBlockX: number;   // minCx * 16
  readonly maxBlockX: number;   // maxCx * 16 + 15
  readonly minBlockZ: number;   // minCz * 16
  readonly maxBlockZ: number;   // maxCz * 16 + 15
}

interface AreaDraft {
  id?: string;
  cmdName?: string;
  displayName?: string;
  dimensionId: DimensionId;
  shape: AreaShape;
  from?: { x: number; z: number };    // required when shape === "rect"
  to?: { x: number; z: number };      // required when shape === "rect"
  center?: { x: number; z: number };  // required when shape === "circle"
  radius?: number;                    // integer 0..4 when shape === "circle"
  preset?: AreaPreset;
  preload?: boolean;
}

interface AreaRecord {
  readonly id: string;
  readonly cmdName: string;           // /^[a-z0-9_]{1,24}$/
  readonly displayName: string;       // sanitized, 1..32 chars
  readonly ownerId: string;
  readonly ownerName: string;
  readonly dimensionId: DimensionId;
  readonly shape: AreaShape;
  readonly bounds: ChunkBounds;
  readonly center?: { readonly x: number; readonly z: number };
  readonly radius?: number;
  readonly preset: AreaPreset;
  readonly preload: boolean;
  readonly createdAt: number;
}

interface PolicyConfig {
  readonly maxGlobalAreas: number;          // default: 6,    int [1, 10]
  readonly maxGlobalChunks: number;         // default: 32,   int [1, 1000]
  readonly maxAreasPerPlayer: number;       // default: 2,    int [1, 10]
  readonly maxChunksPerPlayer: number;      // default: 12,   int [1, 100]
  readonly maxCircleRadius: number;         // default: 1,    int [0, 4]
  readonly maxRectChunks: number;           // default: 9,    int [1, 100]
  readonly allowPlayerCreation: boolean;    // default: true
  readonly allowPlayerPreload: boolean;     // default: false
  readonly previewTtlTicks: number;         // default: 600,  int [100, 2400]
  readonly particleIntervalTicks: number;   // default: 10,   int [4, 40]
  readonly maxParticlesPerRefresh: number;  // default: 48,   int [8, 64]
  readonly mapScanColsPerTick: number;      // default: 24,   int [8, 64]
  readonly mapTileCacheMaxEntries: number;  // default: 256,  int [32, 512]
  readonly pubsubMaxEventsPerTick: number;  // default: 32,   int [4, 256]
  readonly pubsubMaxQueueSize: number;      // default: 256,  int [32, 1024]
  readonly mbPerChunk: number;              // default: 5.0,  float [1.0, 32.0]
  readonly grantStarterItem: boolean;       // default: true
  readonly defaultLanguage: LanguageCode;   // default: "pt_BR"
}
```

### 1.2 Machine-Readable Error Codes

| Error Code | Emitting Module | Meaning |
|---|---|---|
| `INVALID_PLAYER` | `quota_guard` | Null, disconnected (`isValid === false`), or missing `player.id` |
| `INVALID_DRAFT` | `quota_guard` | Non-object or array draft payload |
| `CREATION_DISABLED` | `quota_guard` | `policy.allowPlayerCreation === false` for non-admin |
| `INVALID_DIMENSION` | `quota_guard`, `ticking_adapter` | Dimension not in `VALID_DIMENSIONS` |
| `INVALID_SHAPE` | `quota_guard`, `ticking_adapter` | Shape not `"rect"` or `"circle"` |
| `INVALID_PRELOAD` | `quota_guard` | `draft.preload` supplied but not boolean |
| `PRELOAD_FORBIDDEN` | `quota_guard` | `preload: true` denied for non-admin when `allowPlayerPreload === false` |
| `INVALID_PRESET` | `quota_guard` | Preset not in `VALID_PRESETS` |
| `INVALID_COORDINATES` | `quota_guard`, `ticking_adapter` | Missing, non-numeric, `NaN`, or `Infinity` coordinates |
| `COORDINATES_OUT_OF_BOUNDS` | `quota_guard` | Coordinate magnitude exceeds `±30,000,000` |
| `BEDROCK_RECT_CHUNK_LIMIT` | `quota_guard` | Rect exceeds Bedrock 100-chunk hard limit (enforced even for Admins) |
| `RECT_CHUNKS_EXCEEDED` | `quota_guard` | Rect exceeds `policy.maxRectChunks` |
| `INVALID_CIRCLE_RADIUS` | `quota_guard`, `ticking_adapter` | Circle radius not an integer in `0..4` (enforced even for Admins) |
| `CIRCLE_RADIUS_EXCEEDED` | `quota_guard` | Circle radius exceeds `policy.maxCircleRadius` |
| `BEDROCK_GLOBAL_AREA_LIMIT` | `quota_guard` | Server already at Bedrock 10-area hard limit |
| `GLOBAL_AREA_LIMIT_EXCEEDED` | `quota_guard` | Server reached `policy.maxGlobalAreas` |
| `GLOBAL_CHUNK_LIMIT_EXCEEDED` | `quota_guard` | Addition would exceed `policy.maxGlobalChunks` |
| `PLAYER_AREA_LIMIT_EXCEEDED` | `quota_guard` | Player reached `policy.maxAreasPerPlayer` |
| `PLAYER_CHUNK_LIMIT_EXCEEDED` | `quota_guard` | Addition would exceed `policy.maxChunksPerPlayer` |
| `INVALID_CMD_NAME` | `quota_guard`, `ticking_adapter` | `cmdName` fails `/^[a-z0-9_]{1,24}$/` |
| `DUPLICATE_CMD_NAME` | `quota_guard` | `cmdName` already registered in `stateStore` |
| `DUPLICATE_AREA_BOUNDS` | `quota_guard` | Exact identical chunk bounds already exist in same dimension |
| `AREA_NOT_FOUND` | `quota_guard`, `ticking_adapter` | Target `areaId` does not exist in `stateStore` |
| `FORBIDDEN_NOT_OWNER` | `quota_guard` | Non-admin attempted to remove another player's area |
| `INVALID_ADMIN_ACTION` | `quota_guard` | Action string not in `VALID_ADMIN_ACTIONS` |
| `FORBIDDEN_ADMIN_ONLY` | `quota_guard`, `ticking_adapter` | Non-admin attempted admin-restricted action or policy patch |
| `INVALID_POLICY_PATCH` | `quota_guard` | Patch is not a non-empty plain object |
| `UNKNOWN_POLICY_KEY` | `quota_guard` | Patch includes key outside canonical 18-key `POLICY_SCHEMA` |
| `INVALID_POLICY_VALUE` | `quota_guard` | Patch value fails type, finiteness, integrality, or enum check |
| `INVALID_RECORD` / `INVALID_BOUNDS` | `ticking_adapter` | Direct adapter call passed malformed record/bounds |
| `UNSAFE_COMMAND` | `ticking_adapter` | Command fails leading-slash, control-char, or `tickingarea ` prefix guard |
| `DIMENSION_UNAVAILABLE` | `ticking_adapter` | `world.getDimension(id)` returned null/invalid object |
| `COMMAND_ZERO_SUCCESS` | `ticking_adapter` | `dim.runCommand()` returned `successCount <= 0` |
| `ENGINE_COMMAND_FAILED` | `ticking_adapter` | BDS `/tickingarea` command failed or threw `CommandError` |
| `STATE_PERSISTENCE_FAILED` | `ticking_adapter` | `stateStore.upsertArea` threw after engine add (rolled back automatically) |
| `PURGE_NOT_CONFIRMED` | `ticking_adapter` | `admin.purge_all.requested` sent with `confirmed: false` |
| `QUOTA_GUARD_UNAVAILABLE` | `ticking_adapter` | Pub/Sub handler invoked without injected `quotaGuard` |

---

## 2. M2 Core & Engine Modules (Implemented)

### 2.1 `packs/BP/scripts/modules/core/pubsub.js`

#### Exported Constants & Helpers
- `TOPICS`: Frozen object containing all **24 canonical v1 topic strings** (see [`PUBSUB_TOPICS.md`](./PUBSUB_TOPICS.md)).
- `DEFAULT_TOPIC_CONFIGS`: Frozen map from each canonical topic string to `{ priority, coalesceKey? }`.
- `registerCanonicalTopics(pubsub)`: Registers all 24 canonical topics with their default configs on `pubsub`.

#### Factory: `createPubSub(options?)`
| Option | Type | Default | Description |
|---|---|---|---|
| `maxQueueSize` | `number` | `256` | Max total queued events across all priority tiers |
| `maxEventsPerTick` | `number` | `32` | Max events dispatched per `flushTick()` |
| `scheduleTick` | `(fn: () => void) => number` | `null` | One-shot tick scheduler (e.g. `(fn) => system.run(fn)`) |
| `cancelTick` | `(handle: number) => void` | `null` | Cancels scheduled tick (e.g. `(id) => system.clearRun(id)`) |
| `getCurrentTick` | `() => number` | internal counter | Provides `envelope.meta.enqueuedTick` |
| `logger` | `Logger` | `null` | Optional structured logger |
| `registerCanonical` | `boolean` | `false` | Auto-registers all 24 canonical topics on creation |

#### Returned Frozen Instance Methods
- `registerTopic(topic, topicOptions?)`: Registers/updates topic config `{ priority?: 'high'|'normal'|'low', coalesceKey?: (payload) => string, validator?: (payload) => boolean }`. Idempotent (preserves existing subscribers).
- `hasTopic(topic): boolean`: Returns `true` if `topic` is registered.
- `subscribe(topic, handler, subOptions?): (() => boolean) & { id: string }`: Subscribes `handler(envelope)` with `{ ownerModule?: string, priority?: number, once?: boolean }`. Higher numeric `priority` runs first (FIFO ties). Throws on unregistered topic.
- `once(topic, handler, subOptions?): (() => boolean) & { id: string }`: Shorthand for `subscribe(..., { ...subOptions, once: true })`.
- `unsubscribe(topic, subscriptionId): boolean`: Removes subscription by string ID or disposer function.
- `publish(topic, payload, meta?): { accepted: boolean, dropped?: boolean, coalesced?: boolean, reason?: string, id?: string }`: Enqueues asynchronously. **Never** invokes handlers synchronously. Throws on unregistered topic.
- `flushTick(maxEvents?): { processed: number, remaining: number, errors: number }`: Dispatches up to `maxEvents` (default `maxEventsPerTick`) in `high -> normal -> low` FIFO order with sync+async error isolation.
- `getMetrics(): Readonly<{ queued, processedTotal, droppedTotal, errorsTotal, coalescedTotal, rejectedTotal, topicCount, subscriberCount }>`: Immutable metrics snapshot.
- `clear(clearOptions?): void`: Cancels scheduled tick, drains queues, clears subscribers unless `{ keepSubscribers: true }`, and clears topics if `{ clearTopics: true }`.

---

### 2.2 `packs/BP/scripts/modules/core/logger.js`

#### Exported Constants
- `LOG_LEVELS`: `Object.freeze({ debug: 10, info: 20, warn: 30, error: 40 })`.

#### Factory: `createLogger(options?)`
| Option | Type | Default | Description |
|---|---|---|---|
| `maxEntries` | `number` | `200` | Fixed ring-buffer capacity (O(1) overwrite, bounded RAM) |
| `minLevel` | `'debug'\|'info'\|'warn'\|'error'` | `'info'` | Minimum severity stored |
| `getCurrentTick` | `() => number` | `() => 0` | Supplies `entry.tick` |
| `sink` | `(entry) => void` | `null` | Optional external callback (error-isolated) |

#### Returned Frozen Instance Methods
- `debug(moduleName, message, data?)` / `info(...)` / `warn(...)` / `error(...)` / `log(level, moduleName, message, data?)`: Returns frozen entry `{ seq, ts, tick, level, module, message, data }` or `null` if suppressed below `minLevel`. Safely serializes `Error`, circular references (`"[Circular]"`), `BigInt`, `Symbol`, `Map`, `Set`, deep objects (`"[MaxDepth]"` at depth 4), oversized arrays/objects, and throwing getters.
- `setMinLevel(level): void`: Updates `minLevel` (throws `RangeError` if invalid).
- `getMinLevel(): string`: Returns active `minLevel`.
- `getEntries(filter?): ReadonlyArray<Readonly<LogEntry>>`: Chronological list filtered by `{ level?, minLevel?, module?, sinceTick?, limit? }` (`limit` returns most recent `limit` matches).
- `getStats(): Readonly<{ size, capacity, totalLogged, evictedTotal, suppressedTotal, minLevel, countsByLevel }>`: Ring-buffer stats snapshot.
- `clear(): void`: Nulls all buffer slots for GC and resets counters.
- `getDiagnosticsSnapshot(deps?): Readonly<{ capturedAt, tick, logger, recentErrors, recentWarnings, pubsub, state, mapCache, activeDemarcationSessions }>`: Safely aggregates optional collaborators `{ pubsub, stateStore, mapRenderer, demarcation }` inside independent `try/catch` blocks.

---

### 2.3 `packs/BP/scripts/modules/core/geometry.js`

Pure deterministic module with **zero Bedrock or Node imports**.

#### Exported Constants
- `CHUNK_SIZE = 16`
- `DEFAULT_MB_PER_CHUNK = 5.0`
- `DEFAULT_MAX_PERIMETER_POINTS = 48`
- `MIN_CIRCLE_RADIUS = 0`
- `MAX_CIRCLE_RADIUS = 4`
- `MAX_LISTED_CHUNKS = 10000`

#### Exported Pure Functions
1. `blockToChunk(coord: number): number` — `Math.floor(coord / 16)` with `-0` normalized to `0`. Throws `RangeError` on non-finite input.
2. `chunkToBlockMin(chunkCoord: number): number` — `chunkCoord * 16` (`-0` normalized).
3. `chunkToBlockMax(chunkCoord: number): number` — `chunkCoord * 16 + 15`.
4. `normalizeRectBounds(fromBlock: {x,z}, toBlock: {x,z}): Readonly<ChunkBounds>` — Handles reversed corners & negative quadrants identically.
5. `circleToChunkBounds(centerBlock: {x,z}, radiusChunks: number): Readonly<ChunkBounds>` — Bedrock `(2r+1)²` chunk square for integer `radiusChunks ∈ [0, 4]` (throws `RangeError` outside `0..4`).
6. `listCoveredChunks(bounds: ChunkBounds): Array<{ cx: number, cz: number }>` — Row-major (`cz` outer, `cx` inner), guarded by `MAX_LISTED_CHUNKS`.
7. `boundsOverlap(a: ChunkBounds, b: ChunkBounds): boolean` — Inclusive chunk intersection check.
8. `containsChunk(bounds: ChunkBounds, cx: number, cz: number): boolean` — Inclusive membership check.
9. `generatePerimeterPoints(bounds: ChunkBounds, y: number, maxPoints = 48): Array<{ x, y, z, isCorner }>` — Corner-first perimeter points strictly `1 <= len <= maxPoints`, all lying on the inclusive block boundary strictly inside `bounds`.
10. `estimateRamMb(chunkCount: number, mbPerChunk = 5.0): number` — Clean 2-decimal RAM estimate (throws `RangeError` on negative or non-finite input).

---

### 2.4 `packs/BP/scripts/modules/core/state_store.js`

#### Exported Constants & Helpers
- `SCHEMA_VERSION = 1`
- `MAX_DYNAMIC_PROPERTY_BYTES = 16384` (aliased as `MAX_SHARD_BYTES = 16384`)
- `DP_KEYS`: `Object.freeze({ META: "ta:v1:meta", POLICY: "ta:v1:policy", AREA_PREFIX: "ta:v1:area:" })`
- `DEFAULT_POLICY`: Frozen canonical 18-key Galaxy A03s `PolicyConfig` (see §1.1).
- `utf8ByteLength(str: string): number`: Pure-JS QuickJS-safe UTF-8 byte counter (full surrogate-pair parity with `Buffer.byteLength`).

#### Factory: `createStateStore({ world?, pubsub?, logger?, getCurrentTick? })`
Automatically subscribes to `TOPICS.SYSTEM_PLAYER_LEFT` (`priority: 100`) when `pubsub` is supplied to call `cleanupPlayer(playerId)`.

#### Returned Frozen Instance Methods
- `hydrate(): { loadedAreas: number, migrated: boolean, recoveredFromError: boolean }` — Non-throwing load, v0/legacy migration, and corrupt-JSON shard recovery.
- `getPolicy(): Readonly<PolicyConfig>` — Deep-frozen snapshot.
- `updatePolicy(patch: Partial<PolicyConfig>): Readonly<PolicyConfig>` — Merges valid known keys, enforces `< 16,384` B, persists `ta:v1:policy`.
- `getArea(id: string): Readonly<AreaRecord> | undefined`
- `getAreaByCmdName(cmdName: string): Readonly<AreaRecord> | undefined` — Case-insensitive O(1) lookup.
- `listAreas(filter?: { ownerId?, dimensionId?, preset? }): ReadonlyArray<Readonly<AreaRecord>>` — Sorted by `createdAt` asc, then `id` asc.
- `upsertArea(record: AreaRecord): Readonly<AreaRecord>` — Validates shape and `< 16,384` B on BOTH area shard and meta BEFORE mutating state or `world`.
- `deleteArea(id: string): boolean` — Removes from maps, deletes shard (`undefined`), updates `ta:v1:meta`.
- `clearAllAreas(): number` — Deletes all area shards, clears maps, persists empty meta; returns deleted count.
- `getServerStats(): Readonly<{ totalAreas, totalChunks, estimatedRamMb, byDimension, byOwner, dynamicPropertyBytes }>` — Uses `policy.mbPerChunk` and `world.getDynamicPropertyTotalByteCount()` (with pure-JS fallback).
- Ephemeral RAM-only session methods (NEVER persisted):
  - `setPreview(playerId, session)` / `getPreview(playerId)` / `clearPreview(playerId)` / `listPreviews()`
  - `setHighlight(playerId, session)` / `getHighlight(playerId)` / `clearHighlight(playerId)` / `listHighlights()`
  - `acquireUiLock(playerId): boolean` / `releaseUiLock(playerId): void`
  - `cleanupPlayer(playerId): void` — Clears preview, highlight, and UI lock.
- `dispose(): void` — Unsubscribes `system.player.left` listener.

---

### 2.5 `packs/BP/scripts/modules/engine/quota_guard.js`

#### Exported Constants
- `BEDROCK_HARD_CAPS`: `{ MAX_GLOBAL_AREAS: 10, MAX_RECT_CHUNKS: 100, MIN_CIRCLE_RADIUS: 0, MAX_CIRCLE_RADIUS: 4, MAX_ABS_COORD: 30000000, MAX_GLOBAL_CHUNKS: 1000, MAX_DISPLAY_NAME_LENGTH: 32, CMD_NAME_MAX_LENGTH: 24 }`
- `PLAYER_PERMISSION_LEVEL`: `{ Visitor: 0, Member: 1, Operator: 2, Custom: 3 }`
- `COMMAND_PERMISSION_LEVEL`: `{ Any: 0, GameDirectors: 1, Admin: 2, Host: 3, Owner: 4 }`
- `VALID_DIMENSIONS`: `["minecraft:overworld", "minecraft:nether", "minecraft:the_end"]`
- `VALID_SHAPES`: `["rect", "circle"]`
- `VALID_PRESETS`: `["afk_farm", "redstone", "work", "reset", "custom"]`
- `VALID_ADMIN_ACTIONS`: `["view_panel", "list_all_areas", "inspect_area", "highlight_area", "remove_any_area", "revoke_player_areas", "update_policy", "reconcile", "purge_all", "view_diagnostics"]`
- `CMD_NAME_REGEX`: `/^[a-z0-9_]{1,24}$/`
- `DEFAULT_ADMIN_TAGS`: `["ta_admin"]`
- `POLICY_SCHEMA`: Frozen validation & clamping schema matching all 18 canonical keys of `DEFAULT_POLICY`.

#### Factory: `createQuotaGuard({ stateStore, pubsub?, logger?, adminTags? })`
When `pubsub` is supplied, subscribes to `admin.policy.update.requested` and emits `admin.policy.updated` or `admin.policy.rejected`. Passing `adminTags: []` explicitly disables tag-based admin escalation.

#### Returned Frozen Instance Methods
- `isAdmin(player): boolean` — Strict server-side RBAC (`playerPermissionLevel === 2 || "Operator"`, `commandPermissionLevel >= 1` / named level, or `hasTag` in `allowedTags`; `Custom === 3` is `false`; disconnected/invalid players return `false`).
- `sanitizeDisplayName(raw): string` — Strips `§` codes, control chars, zero-width/BiDi chars, collapses whitespace, clamps to 32 chars.
- `generateCmdName(areaId): string` — Deterministic command-safe identifier strictly matching `/^[a-z0-9_]{1,24}$/` (with FNV-1a hash fallback for symbol/emoji-only inputs).
- `validateCoordinates(x, z): { ok: boolean, code?: string }` — Checks finite numbers within `±30,000,000`.
- `validateCreateRequest(player, draft): { ok: boolean, code?: string, details?: object, computedBounds?: Readonly<ChunkBounds> }` — Enforces RBAC, Bedrock hard caps (even for Admins), Galaxy A03s quotas, `cmdName` uniqueness, exact-overlap rejection, and partial-overlap reporting (`details.overlappingAreaIds`).
- `validateRemoveRequest(player, areaId): { ok: boolean, code?: string, isAdminOverride?: boolean }` — Permits owner (`isAdminOverride: false`) or Admin (`isAdminOverride: true`).
- `validateAdminAction(player, action): { ok: boolean, code?: string }` — Validates `action ∈ VALID_ADMIN_ACTIONS` and `isAdmin(player)`.
- `validatePolicyPatch(player, patch): { ok: boolean, code?: string, sanitized?: Partial<PolicyConfig>, details?: object }` — Enforces Admin RBAC, rejects unknown/invalid keys/types, clamps valid numeric values to Bedrock & low-RAM ceilings.
- `dispose(): void` — Unsubscribes Pub/Sub handler.

---

### 2.6 `packs/BP/scripts/modules/engine/ticking_adapter.js`

#### Factory: `createTickingAdapter({ world, stateStore, quotaGuard?, pubsub?, logger? })`
When `pubsub` is supplied, subscribes to `area.create.requested`, `area.remove.requested`, `admin.purge_all.requested`, and `admin.reconcile.requested`.

#### Returned Frozen Instance Methods
- `addTickingArea(record): { ok: boolean, command: string, successCount?: number, error?: string }`
  - Rect: `tickingarea add <minX> 0 <minZ> <maxX> 0 <maxZ> <cmdName>[ true]`
  - Circle: `tickingarea add circle <cx> 0 <cz> <radius> <cmdName>[ true]`
- `removeTickingArea(dimensionId, cmdName): { ok: boolean, command: string, successCount?: number, error?: string }` — Runs `tickingarea remove <cmdName>`.
- `removeAllInDimension(dimensionId): { ok: boolean, command: string, successCount?: number, error?: string }` — Runs `tickingarea remove_all`.
- `probeAreaExists(dimensionId, cmdName): boolean` — Non-mutating probe via `tickingarea preload <cmdName>` (strictly no boolean arg).
- `queryGlobalEngineCount(): number` — Runs `tickingarea list all-dimensions`, returning `>= 0` (returns `0` cleanly on empty-list `CommandError`).
- `reconcile(): { verified: number, prunedOrphans: string[], unmanagedEngineAreas: number, engineTotalCount: number }` — Probes every stored area, prunes orphans from `stateStore`, queries global engine count, computes `unmanagedEngineAreas = Math.max(0, engineTotalCount - verified)`.
- `dispose(): void` — Unsubscribes all 4 Pub/Sub handlers.

---

## 3. Visual Modules — M3 Implemented (`packs/BP/scripts/modules/visual/*`)

### 3.1 `packs/BP/scripts/modules/visual/block_palette.js`
- **Constants**: `GLYPH_SOLID` (`"█"`), `GLYPH_DARK` (`"▓"`), `GLYPH_MEDIUM` (`"▒"`), `GLYPH_LIGHT` (`"░"`), `NETHER_MAX_SCAN_Y` (`120`), `TERRAIN_CLASSES` (20 frozen `{ color, glyph }` classes including Overworld, Nether, End, unloaded, void).
- **Exports**:
  - `normalizeBlockId(typeId): string`
  - `classifyBlock(typeId, context?): Readonly<{ color, glyph, kind }>` — Exact table (incl. Bedrock 26.70 Deep Freeze blocks) + suffix/keyword heuristics for future 26.x/27.x blocks.
  - `getScanHeightRange(dimensionId, heightRange?): { minY, maxY, isNetherCeilingAvoided }` — Caps Nether `maxY <= 120` to stay under the Y=127 bedrock roof.
  - `sampleColumnBlock(dimension, dimensionId, blockX, blockZ): { typeId, y, unloaded }` — Explicit `isChunkLoaded` guard; Nether uses `dimension.getTopmostBlock({ x, z }, maxY)` with `getBlock` descent fallback.
  - `getBlockCell(typeId, context?): Readonly<{ color, glyph, kind }>`
  - `createBlockPalette(): Readonly<PaletteAPI>`

### 3.2 `packs/BP/scripts/modules/visual/demarcation.js`
- **Constants**: `PRIMARY_PARTICLE_ID` (`"ta:border_marker"`), `FALLBACK_PARTICLE_ID` (`"minecraft:colored_flame_particle"`), `DEFAULT_HIGHLIGHT_TICKS` (`200`).
- **Factory**: `createDemarcation({ world, system, stateStore, pubsub?, logger?, MolangVariableMap? })`
- **Returned Frozen API**: `{ startPreview, stopPreview, startHighlight, stopHighlight, tick, getActiveSessionCount, getMetrics, dispose }`.
- **Behavior**: Per-player `player.spawnParticle` with Molang RGB + `setActionBar` preview banner (zero `setTitle` hijacking); falls back cleanly to `dimension.spawnParticle` and `minecraft:colored_flame_particle` when primary fails; strictly capped at `<= policy.maxParticlesPerRefresh` (`48`), auto-expires (`previewTtlTicks = 600`), **zero idle intervals**, clears highlights on `area.removed` and `admin.purge_all.completed`.

### 3.3 `packs/BP/scripts/modules/visual/map_renderer.js`
- **Constants**: `DEFAULT_GRID_SIZE` (`13`), `DEFAULT_CACHE_MAX_ENTRIES` (`256`), `DEFAULT_CACHE_TTL_TICKS` (`6000`).
- **Factory**: `createMapRenderer({ world, system, stateStore, blockPalette?, pubsub?, logger? })`
- **Returned Frozen API**: `{ requestMapRender, invalidateCache, getCacheStats, dispose }`.
- **Behavior**: On-demand cooperative `system.runJob` scanner (`policy.mapScanColsPerTick = 24` cols/tick) with bounded 256-entry LRU+TTL RAM cache (never caches unloaded chunks). Produces uniform 13×13 Unicode block-element grid (`█▓▒░`) + `§` colors + bilingual legend.

---

## 4. UI & Entrypoint Modules — M4 Implemented (`packs/BP/scripts/modules/ui/*` & `main.js`)

### 4.1 `packs/BP/scripts/modules/ui/i18n.js`
- **Exports**: `SUPPORTED_LANGUAGES` (`["pt_BR", "en_US"]`), `createI18n(stateStore?)`.
- **Methods**: `getLang(override?)`, `t(key, params?, lang?)`, `formatDimension(dimensionId, lang?)`, `formatPreset(preset, lang?)`, `formatError(code, details?, lang?)`. Strict key parity between `pt_BR` and `en_US`.

### 4.2 `packs/BP/scripts/modules/ui/player_ui.js`
- **Exports**: `showFormWithRetry(form, player, system, maxRetries?)`, `createPlayerUi({ world, system, stateStore, quotaGuard, tickingAdapter?, mapRenderer, demarcation, pubsub, adminUi?, i18n?, logger? })`.
- **Returned Frozen API**: `{ openMainMenu, runAreaDetailFlow, runMapFlow, setAdminUi, getPlayerLanguage, setPlayerLanguage, dispose }`.
- **Behavior**: Per-player single-flight UI lock + `UserBusy` retry loop. Omits Admin Panel button strictly for non-admins. Validates raw `shape`/`preset`/`width`/`depth`/`radius` fail-closed (no silent clamping). Preview-before-confirm screen combines 13×13 map + active private particles. `Back` navigates up one menu level; `ESC` (`UserClosed`) exits the UI stack cleanly and releases locks.

### 4.3 `packs/BP/scripts/modules/ui/admin_ui.js`
- **Factory**: `createAdminUi({ system, stateStore, quotaGuard, mapRenderer, demarcation, pubsub, logger?, i18n?, playerUi? })`.
- **Returned Frozen API**: `{ runAdminMenu, setPlayerUi, dispose }`.
- **Behavior**: Re-verifies `quotaGuard.validateAdminAction(player, action)` server-side on every action (TOCTOU-safe). Dashboard, All Areas (dimension + owner filters, private highlight, inspect on map, single revoke), Bulk Revoke Player, live Policy Editor (persists to `ta:v1:policy`), non-destructive Drift Reconciliation, double-confirmed Emergency Purge All, Diagnostics & Metrics viewer.

### 4.4 `packs/BP/scripts/main.js`
- Thin composition root (zero domain logic): registers `/ta:atlas` (`cheatsRequired: false`, `CommandPermissionLevel.Any`) during `system.beforeEvents.startup`; hydrates `stateStore` and runs system-internal boot reconcile on `worldLoad`; handles `itemUse` (`ta:control_atlas`), `playerSpawn` (idempotent starter item grant), `playerLeave`, and `system.beforeEvents.shutdown` full disposal.

---

## 5. Deterministic Unit Test Harness (`tests/harness/`)

Use this 3-line pattern at the top of any unit test importing modules that depend on `@minecraft/server` or `@minecraft/server-ui`:

```js
import { registerUnitLoader } from "../harness/loader.mjs";
import { world, system, tick, resetMockWorld } from "../harness/mock_mc_server.mjs";
registerUnitLoader();
const mod = await import("../../packs/BP/scripts/modules/...");
```

### 5.1 `tests/harness/loader.mjs`
- `resolve(specifier, context, nextResolve)`: Redirects `@minecraft/server` -> `mock_mc_server.mjs` and `@minecraft/server-ui` -> `mock_mc_server_ui.mjs`.
- `registerUnitLoader()`: Idempotently installs hooks via `module.registerHooks` (fallback `module.register`). Auto-runs on main-thread import; guarantees exact singleton identity across static and dynamic imports.

### 5.2 `tests/harness/mock_mc_server.mjs`
- **Bedrock 2.3.0 Exports**: `PlayerPermissionLevel` (`Visitor: 0, Member: 1, Operator: 2, Custom: 3`), `CommandPermissionLevel` (`Any: 0..Owner: 4`), `CustomCommandStatus`, `CustomCommandParamType`, `CommandError`, `MolangVariableMap`, `world`, `system`.
- **Exported Limit Constants**: `MAX_DYNAMIC_PROPERTY_STRING_BYTES` (`32767`), `BEDROCK_MAX_GLOBAL_AREAS` (`10`), `BEDROCK_MAX_RECT_CHUNKS` (`100`), `BEDROCK_MIN_CIRCLE_RADIUS` (`0`), `BEDROCK_MAX_CIRCLE_RADIUS` (`4`), `WORLD_COORD_LIMIT` (`30000000`).
- **Intentionally Omitted 1.x APIs**: `runCommandAsync`, `player.isOp`, `world.afterEvents.worldInitialize`, `system.events`, `world.tickingAreaManager`.
- **Simulation Helpers**:
  - `tick(count = 1)` / `async tickAsync(count = 1)` — Deterministic virtual clock stepping `system.run`, `runTimeout`, `runInterval`, and `runJob`.
  - `getPendingTimerCount()` / `getActiveIntervalCount()` / `getActiveJobCount()` — Idle-overhead verification counters.
  - `createMockPlayer(overrides?)` / `removeMockPlayer(playerId, emitLeave?)`.
  - `getCommandLog()` / `clearCommandLog()` / `setCommandInterceptor(fn | null)` / `setThrowOnEmptyList(flag)`.
  - `setChunkUnloaded(dimensionId, cx, cz, unloaded?)` / `setTerrainResolver(fn | null)` / `getSpawnedParticles()`.
  - `injectEngineTickingArea(dimensionId, entry)` / `deleteEngineTickingArea(dimensionId, name)` / `listEngineTickingAreas(dimensionId?)`.
  - `resetMockWorld()` — Full deterministic state reset for `beforeEach`.

### 5.3 `tests/harness/mock_mc_server_ui.mjs`
- **Bedrock UI 2.0.0 Exports**: `FormCancelationReason` (`UserClosed`, `UserBusy`), `ActionFormData`, `ModalFormData` (options-object API & layout-only `divider`/`header`/`label` tracking), `MessageFormData`, `uiManager`.
- **Test Helpers**: `enqueueFormResponse(response, playerId?)`, `getShownForms()`, `getClosedFormPlayers()`, `resetMockUi()`.
