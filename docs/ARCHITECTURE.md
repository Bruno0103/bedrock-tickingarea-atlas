# Architecture — Bedrock TickingArea Atlas

> **Target Platform**: Minecraft: Bedrock Edition **26.70** / Bedrock Dedicated Server **1.26.70.3**
> **Script API Floor**: `@minecraft/server` **`"2.3.0"`** + `@minecraft/server-ui` **`"2.0.0"`** (100% stable, zero prerelease/beta APIs)
> **Hardware Constraint**: Samsung Galaxy A03s (4 GB RAM total: ~1.5 GB Android + ~0.5 GB BDS baseline = **< 2 GB free RAM**)
> **Related Living Docs**: [`PUBSUB_TOPICS.md`](./PUBSUB_TOPICS.md) · [`API_REFERENCE.md`](./API_REFERENCE.md) · [`ACHIEVEMENTS_MCPE_242529.md`](./ACHIEVEMENTS_MCPE_242529.md) · [`MINIMAP_REFERENCE_ANALYSIS.md`](./MINIMAP_REFERENCE_ANALYSIS.md)

---

## 1. Architectural Philosophy & Design Invariants

**Bedrock TickingArea Atlas** is engineered for maximum version survival across Bedrock updates and strict memory discipline on constrained Android/ARM servers:

1. **Exclusively `/tickingarea`**: All persistent chunk loading executes through vanilla `/tickingarea` commands via synchronous `Dimension.runCommand("tickingarea ...")` (never a leading `/`, never removed `runCommandAsync`, never transient `world.tickingAreaManager`, zero fake chunk-loader entities/bots).
2. **Zero Beta APIs & Zero JSON UI Overrides**: Uses only stable `@minecraft/server` `"2.3.0"` and `@minecraft/server-ui` `"2.0.0"`. Never modifies `RP/ui/hud_screen.json` or `RP/ui/server_form.json`, preventing conflicts with Vibrant Visuals or Marketplace packs. Operates normally with `allow-cheats=false`.
3. **Decoupled Acyclic Modules + Asynchronous Pub/Sub**: Every domain module is an independent ES module (`.js` + JSDoc, zero transpiler build step, 100% QuickJS + Node.js 22 ESM parity). Cross-module state transitions flow exclusively through `core/pubsub.js` using bounded FIFO queues with zero idle tick overhead.
4. **Single-Writer Sharded Persistence**: Only `core/state_store.js` reads/writes World Dynamic Properties, sharding each ticking area into its own `ta:v1:area:<id>` key (`< 16,384` UTF-8 bytes per key, less than half of Bedrock's `32,767`-byte hard cap).
5. **Defense-in-Depth Admin RBAC**: Admin actions are hidden in UI *and* re-verified server-side in `engine/quota_guard.js` and `engine/ticking_adapter.js`, checking `playerPermissionLevel === Operator` (strictly excluding `Custom === 3`), `commandPermissionLevel >= GameDirectors`, or optional allowlisted tags (`["ta_admin"]`).

---

## 2. Pack Identity & Manifest Invariants

| Field | Behavior Pack (`packs/BP/manifest.json`) | Resource Pack (`packs/RP/manifest.json`) |
|---|---|---|
| `format_version` | `2` | `2` |
| `header.uuid` (immutable) | `44974c93-8b33-4a91-9b23-248d2f73becb` | `0b5f6ebc-0f1b-4f58-a66c-80d99ae896c3` |
| `header.version` | `[1, 0, 0]` | `[1, 0, 0]` |
| `header.min_engine_version` | `[1, 26, 70]` | `[1, 26, 70]` |
| `metadata.product_type` | `"addon"` | `"addon"` |
| `modules` | `data` (`2c260d28-fb0d-492d-bbbd-19e71f6dddd8`), `script` (`e98aca45-2499-4b26-ba23-68d611dd80b4`, entry `scripts/main.js`) | `resources` (`667f5501-bc8a-4e5f-9d04-01f2fbfdb906`) |
| `dependencies` | `@minecraft/server` `"2.3.0"`, `@minecraft/server-ui` `"2.0.0"`, RP UUID | BP UUID |
| `capabilities` | Omitted (zero privileged capabilities) | Omitted |

---

## 3. Layered Module Dependency Graph

Dependencies strictly point downward (zero circular imports). Core and Engine modules have **zero top-level `@minecraft/server` imports** — all runtime objects (`world`, `system`, `scheduleTick`) are injected via factory options, guaranteeing clean QuickJS startup and deterministic Node.js unit testing.

```mermaid
flowchart TD
    subgraph L4["Layer 4 — UI & Entrypoint (M4 Planned)"]
        MAIN["main.js (Composition Root)"]
        PUI["ui/player_ui.js"]
        AUI["ui/admin_ui.js"]
        I18N["ui/i18n.js"]
    end

    subgraph L3["Layer 3 — Visual & Demarcation (M3 Planned)"]
        MAP["visual/map_renderer.js"]
        DEM["visual/demarcation.js"]
        PAL["visual/block_palette.js"]
    end

    subgraph L2["Layer 2 — Domain Engine (M2 Implemented)"]
        ADP["engine/ticking_adapter.js"]
        QGD["engine/quota_guard.js"]
    end

    subgraph L1["Layer 1 — Core Infrastructure (M2 Implemented)"]
        STORE["core/state_store.js"]
        BUS["core/pubsub.js"]
    end

    subgraph L0["Layer 0 — Pure Zero-Dep Core (M2 Implemented)"]
        GEO["core/geometry.js"]
        LOG["core/logger.js"]
    end

    MAIN --> PUI
    MAIN --> AUI
    MAIN --> MAP
    MAIN --> DEM
    MAIN --> ADP
    MAIN --> QGD
    MAIN --> STORE
    MAIN --> BUS
    MAIN --> LOG

    PUI --> I18N
    AUI --> I18N
    MAP --> PAL
    MAP --> GEO
    DEM --> GEO

    ADP --> QGD
    ADP --> BUS
    QGD --> GEO
    QGD --> BUS
    STORE --> GEO
    STORE --> BUS
```

---

## 4. End-to-End Lifecycle & Data Flows

### 4.1 Startup, Hydration & Engine Reconciliation

```mermaid
sequenceDiagram
    participant BDS as "Bedrock 26.70 Runtime"
    participant MAIN as "main.js"
    participant STORE as "core/state_store.js"
    participant ADP as "engine/ticking_adapter.js"
    participant BUS as "core/pubsub.js"

    BDS->>MAIN: "system.beforeEvents.startup"
    MAIN->>BDS: "Register /ta:atlas (cheatsRequired: false)"
    BDS->>MAIN: "world.afterEvents.worldLoad"
    MAIN->>BUS: "createPubSub({ registerCanonical: true, scheduleTick: system.run })"
    MAIN->>STORE: "hydrate() (sharded DP load + migration + recovery)"
    MAIN->>BUS: "publish(admin.reconcile.requested, { systemInternal: true }, { source: 'system' })"
    BUS->>ADP: "Next tick dispatch -> reconcile()"
    ADP->>BDS: "tickingarea preload <cmdName> (non-mutating)"
    ADP->>BDS: "tickingarea list all-dimensions"
    ADP->>STORE: "Prune any orphans missing from engine"
    ADP->>BUS: "publish(admin.reconcile.completed, report)"
    MAIN->>BUS: "publish(system.lifecycle.ready, ...)"
```

### 4.2 Preview -> Confirm -> `/tickingarea add` -> Sharded Persist (with Rollback)

```mermaid
sequenceDiagram
    participant UI as "ui/player_ui.js"
    participant BUS as "core/pubsub.js"
    participant QGD as "engine/quota_guard.js"
    participant ADP as "engine/ticking_adapter.js"
    participant BDS as "Dimension.runCommand"
    participant STORE as "core/state_store.js"

    UI->>BUS: "publish(area.create.requested, { player, draft })"
    BUS->>ADP: "Async dispatch on next tick"
    ADP->>QGD: "validateCreateRequest(player, draft)"
    alt "Quota / RBAC / Cap Violation"
        ADP->>BUS: "publish(area.create.rejected, { code, details })"
    else "Valid Request"
        ADP->>BDS: "tickingarea add <coords> <cmdName> [true]"
        alt "Engine Command Fails"
            ADP->>BUS: "publish(area.create.rejected, { code: 'ENGINE_COMMAND_FAILED' })"
        else "Engine Command Succeeds"
            ADP->>STORE: "upsertArea(record)"
            alt "Persistence Throws (e.g. >16KB shard)"
                ADP->>BDS: "Rollback: tickingarea remove <cmdName>"
                ADP->>BUS: "publish(area.create.rejected, { code: 'STATE_PERSISTENCE_FAILED' })"
            else "Persisted"
                ADP->>BUS: "publish(area.created, { area, command })"
            end
        end
    end
```

### 4.3 `playerLeave` Ephemeral Cleanup

When a player disconnects, `main.js` publishes `system.player.left` (`priority: "high"`). `core/state_store.js` subscribes automatically (`priority: 100`) and invokes `cleanupPlayer(playerId)`, purging RAM-only `activePreviews`, `activeHighlights`, and `uiLocks` so zero player closures or timers leak.

---

## 5. Single-Writer Sharded Persistence Model

`core/state_store.js` stores all durable state in World Dynamic Properties under the `ta:v1:` namespace:

| Dynamic Property Key | Payload Schema | Typical Size | Hard App Ceiling | Bedrock Hard Limit |
|---|---|---|---|---|
| `ta:v1:meta` | `{ schemaVersion: 1, areaIds: string[], updatedAt: number }` | ~120 B | `< 16,384` UTF-8 B | `32,767` UTF-8 B |
| `ta:v1:policy` | 18-key `PolicyConfig` JSON | ~450 B | `< 16,384` UTF-8 B | `32,767` UTF-8 B |
| `ta:v1:area:<id>` | Single `AreaRecord` JSON | ~320–450 B | `< 16,384` UTF-8 B | `32,767` UTF-8 B |

### Persistence Safety Guarantees
- **Pure-JS UTF-8 Byte Guard (`utf8ByteLength`)**: Checked *before* mutating in-memory maps or calling `world.setDynamicProperty`. Rejects `>= 16,384` UTF-8 bytes with `RangeError` (handles multi-byte Portuguese characters, `§` codes, Unicode block symbols, and 4-byte surrogate pairs accurately without Node `Buffer` or `TextEncoder`).
- **Schema Migration (`SCHEMA_VERSION = 1`)**: `hydrate()` automatically migrates legacy monolithic keys (`ta:v0:state`, `ta:state`, `ta:v0:meta`) and `schemaVersion: 0` meta records, backfilling missing optional area fields (`displayName`, `ownerName`, `preset`, `preload`, `createdAt`).
- **Non-Throwing Corrupt JSON Recovery**: Corrupt `ta:v1:policy` falls back to `DEFAULT_POLICY`. Corrupt `ta:v1:meta` triggers a scan of `world.getDynamicPropertyIds()` for surviving `ta:v1:area:*` shards so healthy records are preserved while bad shards are pruned.
- **RAM-Only Ephemeral Sessions**: `activePreviews`, `activeHighlights`, and `uiLocks` are never serialized to Dynamic Properties.

---

## 6. Galaxy A03s Low-RAM Engineering Budget

Target hardware: **Samsung Galaxy A03s (4 GB RAM total)** — ~1.5 GB Android OS + ~0.5 GB BDS baseline leaves **< 2 GB free RAM** for players, entities, and loaded chunks.

| Resource | Default Policy Key | Galaxy A03s Default | Bedrock Engine Cap | Est. Memory Impact |
|---|---|---|---|---|
| Global ticking areas | `maxGlobalAreas` | `6` | `10` | Bounded area count |
| Global ticking chunks | `maxGlobalChunks` | `32` | `1,000` (10 × 100) | `32 × 5.0 MB ≈ 160 MB` |
| Per-player areas | `maxAreasPerPlayer` | `2` | `10` | Fair multi-player sharing |
| Per-player chunks | `maxChunksPerPlayer` | `12` | `100` | `≤ 60 MB` per player |
| Max circle radius | `maxCircleRadius` | `1` (`3×3 = 9` chunks) | `4` (`9×9 = 81` chunks) | Prevents single-click RAM spikes |
| Max rect chunks | `maxRectChunks` | `9` | `100` | Default `3×3` chunks |
| Player `preload` flag | `allowPlayerPreload` | `false` (Admin-only) | n/a | Prevents boot-time RAM surge |
| Diagnostics ring buffer | `logger.maxEntries` | `200` entries | n/a | Fixed ~64 KB ceiling, O(1) overwrite |
| Pub/Sub queue & rate | `pubsubMaxQueueSize` / `pubsubMaxEventsPerTick` | `256` / `32` | n/a | Zero idle intervals (`0` ticks when empty) |
| Demarcation particles | `maxParticlesPerRefresh` / `particleIntervalTicks` / `previewTtlTicks` | `48` / `10` ticks / `600` ticks | n/a | Auto-expiring 30s, zero entities |
| Map scan & cache | `mapScanColsPerTick` / `mapTileCacheMaxEntries` | `24` / `256` tiles | n/a | On-demand `runJob`, zero idle RAM |

---

## 7. Security & Version-Survival Engineering

- **Strict Admin RBAC**: `PlayerPermissionLevel.Custom` (`3`) is explicitly **NOT** Operator. `quota_guard.isAdmin(player)` requires `playerPermissionLevel === 2 || "Operator"`, `commandPermissionLevel >= 1` (`GameDirectors`/`Admin`/`Host`/`Owner`), or membership in configured `adminTags` (default `["ta_admin"]`; passing `adminTags: []` disables tag-based escalation). Disconnected/invalid players (`isValid === false` or throwing getters) always fail closed (`false`).
- **Command-Injection Immunity**: `quota_guard.generateCmdName()` guarantees `/^[a-z0-9_]{1,24}$/` for any input. `ticking_adapter` re-validates `dimensionId`, `cmdName`, coordinates (`±30,000,000`), and command prefixes (`tickingarea `, no leading `/`, no control chars) *before* touching `Dimension.runCommand()`.
- **Non-Destructive Reconciliation**: `probeAreaExists()` runs `tickingarea preload <cmdName>` with **no trailing boolean**, querying existence without mutating the area's preload flag. `reconcile()` computes `unmanagedEngineAreas = Math.max(0, engineTotalCount - verified)` without ever touching external console-created areas.

---

## 8. Testing & Static Verification Architecture

1. **Deterministic Unit Harness (`tests/harness/`)**:
   - `loader.mjs`: Zero-config Node.js 22 ESM hook (`module.registerHooks` with `module.register` fallback) mapping `@minecraft/server` and `@minecraft/server-ui` to canonical mock singletons under unmodified `npm run test:unit`.
   - `mock_mc_server.mjs`: Faithful `@minecraft/server` `2.3.0` simulator (exact `32,767`-byte UTF-8 DP limit, authentic synchronous `/tickingarea` parser enforcing Bedrock hard caps, virtual tick clock `tick()`/`tickAsync()`, timer/interval/job introspection, intentional omission of removed 1.x APIs).
   - `mock_mc_server_ui.mjs`: Clean `@minecraft/server-ui` `2.0.0` form & `uiManager` simulator.
2. **Unit Tests (`tests/unit/*.test.mjs`)**: Built on Node 22 `node:test` + `node:assert/strict` (zero external dependencies, 100% deterministic, zero wall-clock sleeps).
3. **Static & Packaging Validator (`scripts/validate_addon.mjs`)**: Verifies manifests, UUIDv4 uniqueness, BP↔RP linkage, `@minecraft/server` `"2.3.0"` / `@minecraft/server-ui` `"2.0.0"` pinning, zero prerelease tokens (`-beta`/`-alpha`/`-rc`), zero banned 1.x/legacy APIs, zero JSON UI overrides, pure ESM syntax, i18n key parity, PNG headers, and `.mcaddon` ZIP integrity.
