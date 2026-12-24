# Pub/Sub Topic Catalog (Canonical v1) — Bedrock TickingArea Atlas

> **Bus Implementation**: `packs/BP/scripts/modules/core/pubsub.js`
> **Canonical Export**: `TOPICS` (24 frozen v1 topics), `DEFAULT_TOPIC_CONFIGS`, `registerCanonicalTopics(pubsub)`
> **Related Docs**: [`ARCHITECTURE.md`](./ARCHITECTURE.md) · [`API_REFERENCE.md`](./API_REFERENCE.md)

---

## 1. Bus Delivery Semantics & Invariants

1. **Strictly Asynchronous Dispatch**: `publish(topic, payload, meta)` **never** executes subscribers synchronously. Envelopes are buffered in priority-tiered FIFO queues (`high`, `normal`, `low`) and dispatched on a subsequent tick via `flushTick()`.
2. **Zero Idle Tick Overhead**: When `scheduleTick` (Bedrock `system.run`) is wired, the bus schedules a single one-shot callback on the `0 -> 1` queue transition and reschedules **only** if `remaining > 0`. When drained to `0`, zero timers or intervals remain active.
3. **Frozen Envelope Contract**:
   ```ts
   interface Envelope<T = Record<string, unknown>> {
     readonly id: string;            // Monotonic "evt_<seq>"
     readonly topic: string;         // Registered canonical topic string
     readonly payload: Readonly<T>;  // Deep-cloned & frozen plain data (native host instances preserved)
     readonly meta: Readonly<{
       source: string;               // Publisher module identifier (default: "unknown")
       correlationId: string;        // Optional end-to-end request correlation ID (default: "")
       enqueuedTick: number;         // Tick snapshot when publish() was invoked
     }>;
   }
   ```
4. **Per-Tick Backpressure & Bounded Memory**:
   - `maxEventsPerTick`: default **`32`** (strict priority drain: all queued `high` FIFO -> `normal` FIFO -> `low` FIFO).
   - `maxQueueSize`: default **`256`** across all 3 tiers combined.
5. **Coalescing Before Eviction**:
   - All 6 `low`-priority visual/map/preview topics define a per-player `coalesceKey` (checking `payload.playerId` or `payload.player?.id`).
   - If a matching key is already queued, the incoming envelope replaces the queued node in-place **before** checking `maxQueueSize`, keeping queue length unchanged and incrementing `coalescedTotal`.
6. **Priority-Aware Eviction Order**: When `queuedCount >= maxQueueSize` and the event does not coalesce:
   - Incoming `low` -> dropped immediately (`{ accepted: false, dropped: true }`).
   - Incoming `normal` -> evicts oldest `low` if present; otherwise drops incoming.
   - Incoming `high` -> evicts oldest `low`, else oldest `normal`; only drops incoming if 100% of the queue is `high`.
7. **Sync & Async Subscriber Error Isolation**: Every subscriber runs inside `try/catch`; rejected Promises returned by async subscribers are caught via `.catch(...)`, logged to `core/logger`, and counted in `errorsTotal` without aborting sibling subscribers or pending events.

---

## 2. Complete Canonical v1 Topic Table (All 24 Topics)

| # | `TOPICS` Constant | Topic String | Priority | Coalesce Key | Publishers | Subscribers | Status |
|---|---|---|---|---|---|---|---|
| 1 | `SYSTEM_LIFECYCLE_READY` | `system.lifecycle.ready` | `high` | none | `main.js` | `ui/*`, `visual/*`, `core/logger` | **Active** |
| 2 | `SYSTEM_PLAYER_JOINED` | `system.player.joined` | `high` | none | `main.js` | `ui/player_ui.js` (starter item) | **Active** |
| 3 | `SYSTEM_PLAYER_LEFT` | `system.player.left` | `high` | none | `main.js` | `core/state_store.js`, `visual/demarcation.js`, `ui/player_ui.js` | **Active** |
| 4 | `SYSTEM_LIFECYCLE_SHUTDOWN` | `system.lifecycle.shutdown` | `high` | none | `main.js` | All stateful modules (`dispose()`) | **Active** |
| 5 | `UI_MENU_OPEN_REQUESTED` | `ui.menu.open.requested` | `normal` | none | `main.js` (`itemUse`, `/ta:atlas`) | `ui/player_ui.js` | **Active** |
| 6 | `PREVIEW_START_REQUESTED` | `preview.start.requested` | `low` | `preview:start:<playerId>` | `ui/player_ui.js` | `visual/demarcation.js` | **Active** |
| 7 | `PREVIEW_UPDATED` | `preview.updated` | `low` | `preview:updated:<playerId>` | `visual/demarcation.js`, `ui/player_ui.js` | `visual/demarcation.js`, `ui/player_ui.js` | **Active** |
| 8 | `PREVIEW_CANCELLED` | `preview.cancelled` | `low` | `preview:cancelled:<playerId>` | `ui/player_ui.js`, `visual/demarcation.js` | `visual/demarcation.js` | **Active** |
| 9 | `AREA_CREATE_REQUESTED` | `area.create.requested` | `normal` | none | `ui/player_ui.js` | `engine/ticking_adapter.js` | **Active** |
| 10 | `AREA_CREATED` | `area.created` | `normal` | none | `engine/ticking_adapter.js` | `ui/player_ui.js`, `visual/demarcation.js`, `visual/map_renderer.js` | **Active** |
| 11 | `AREA_CREATE_REJECTED` | `area.create.rejected` | `normal` | none | `engine/ticking_adapter.js` | `ui/player_ui.js` | **Active** |
| 12 | `AREA_REMOVE_REQUESTED` | `area.remove.requested` | `normal` | none | `ui/player_ui.js`, `ui/admin_ui.js` | `engine/ticking_adapter.js` | **Active** |
| 13 | `AREA_REMOVED` | `area.removed` | `normal` | none | `engine/ticking_adapter.js` | `ui/player_ui.js`, `ui/admin_ui.js`, `visual/demarcation.js`, `visual/map_renderer.js` | **Active** |
| 14 | `AREA_REMOVE_REJECTED` | `area.remove.rejected` | `normal` | none | `engine/ticking_adapter.js` | `ui/player_ui.js`, `ui/admin_ui.js` | **Active** |
| 15 | `AREA_HIGHLIGHT_REQUESTED` | `area.highlight.requested` | `low` | `highlight:<playerId>` | `ui/player_ui.js`, `ui/admin_ui.js` | `visual/demarcation.js` | **Active** |
| 16 | `MAP_RENDER_REQUESTED` | `map.render.requested` | `low` | `map:req:<playerId>` | `ui/player_ui.js`, `ui/admin_ui.js` | `visual/map_renderer.js` | **Active** |
| 17 | `MAP_RENDER_COMPLETED` | `map.render.completed` | `low` | `map:done:<playerId>` | `visual/map_renderer.js` | `ui/player_ui.js`, `ui/admin_ui.js` | **Active** |
| 18 | `ADMIN_POLICY_UPDATE_REQUESTED` | `admin.policy.update.requested` | `normal` | none | `ui/admin_ui.js` | `engine/quota_guard.js` | **Active** |
| 19 | `ADMIN_POLICY_UPDATED` | `admin.policy.updated` | `normal` | none | `engine/quota_guard.js` | `ui/admin_ui.js` | **Active** |
| 20 | `ADMIN_POLICY_REJECTED` | `admin.policy.rejected` | `normal` | none | `engine/quota_guard.js` | `ui/admin_ui.js` | **Active** |
| 21 | `ADMIN_PURGE_ALL_REQUESTED` | `admin.purge_all.requested` | `high` | none | `ui/admin_ui.js` | `engine/ticking_adapter.js` | **Active** |
| 22 | `ADMIN_PURGE_ALL_COMPLETED` | `admin.purge_all.completed` | `high` | none | `engine/ticking_adapter.js` | `ui/admin_ui.js`, `visual/demarcation.js` | **Active** |
| 23 | `ADMIN_RECONCILE_REQUESTED` | `admin.reconcile.requested` | `high` | none | `main.js` (startup), `ui/admin_ui.js` | `engine/ticking_adapter.js` | **Active** |
| 24 | `ADMIN_RECONCILE_COMPLETED` | `admin.reconcile.completed` | `high` | none | `engine/ticking_adapter.js` | `ui/admin_ui.js`, `main.js` | **Active** |

---

## 3. Detailed Per-Topic Payload Schemas

### 3.1 System Lifecycle (`high`)

#### `system.lifecycle.ready`
Published once after `worldLoad` hydration finishes.
```json
{
  "hydrated": { "loadedAreas": 2, "migrated": false, "recoveredFromError": false },
  "tick": 1
}
```

#### `system.player.joined`
Published when a player completes initial spawn (`world.afterEvents.playerSpawn` with `initialSpawn === true`).
```json
{
  "playerId": "player_1",
  "playerName": "Steve",
  "initialSpawn": true,
  "player": "<Player host ref>"
}
```

#### `system.player.left`
Published on `world.afterEvents.playerLeave`. Consumed by `core/state_store.js` (`priority: 100`) to immediately purge ephemeral `preview`, `highlight`, and `uiLocks`.
```json
{
  "playerId": "player_1",
  "playerName": "Steve"
}
```

#### `system.lifecycle.shutdown`
Published on `system.beforeEvents.shutdown` to dispose timers and subscriptions cleanly.
```json
{
  "reason": "server_shutdown",
  "tick": 14200
}
```

---

### 3.2 UI Entry (`normal`)

#### `ui.menu.open.requested`
Published when a player uses `ta:control_atlas` or executes `/ta:atlas`.
```json
{
  "playerId": "player_1",
  "player": "<Player host ref>",
  "trigger": "item"
}
```
*(Allowed `trigger` values: `"item" | "command" | "api"`.)*

---

### 3.3 Preview Lifecycle (`low`, per-player coalesced)

#### `preview.start.requested`
Requests pre-confirmation particle demarcation for a candidate area.
```json
{
  "playerId": "player_1",
  "player": "<Player host ref>",
  "dimensionId": "minecraft:overworld",
  "shape": "rect",
  "bounds": { "minCx": 0, "maxCx": 2, "minCz": 0, "maxCz": 2, "width": 3, "depth": 3, "chunkCount": 9, "minBlockX": 0, "maxBlockX": 47, "minBlockZ": 0, "maxBlockZ": 47 },
  "y": 64,
  "ttlTicks": 600
}
```

#### `preview.updated`
Emitted when preview parameters change or TTL ticks down.
```json
{
  "playerId": "player_1",
  "dimensionId": "minecraft:overworld",
  "bounds": "<ChunkBounds>",
  "expiresAtTick": 720,
  "remainingTicks": 420
}
```

#### `preview.cancelled`
Emitted when a player cancels preview, confirms creation, leaves, or TTL expires.
```json
{
  "playerId": "player_1",
  "reason": "user_cancelled"
}
```
*(Allowed `reason` values: `"user_cancelled" | "expired" | "confirmed" | "player_left" | "replaced"`. Note: `core/state_store.js` does not subscribe to `preview.cancelled`; `visual/demarcation.js` subscribes and invokes `stateStore.clearPreview(playerId)` directly.)*

---

### 3.4 Area CRUD (`normal`)

#### `area.create.requested`
Handled by `engine/ticking_adapter.js`. Validates via `quota_guard`, executes synchronous `tickingarea add`, persists via `state_store` (rolling back engine on persistence error), and emits `area.created` or `area.create.rejected`.
```json
{
  "player": "<Player host ref>",
  "draft": {
    "dimensionId": "minecraft:overworld",
    "shape": "rect",
    "from": { "x": 0, "z": 0 },
    "to": { "x": 47, "z": 47 },
    "displayName": "Iron Farm",
    "preset": "afk_farm",
    "preload": false
  }
}
```
*(For `shape: "circle"`, supply `"center": { "x": number, "z": number }` and `"radius": 0..4` instead of `from`/`to`. Optional `"id"` and `"cmdName"` may be supplied.)*

#### `area.created`
```json
{
  "area": "<Readonly<AreaRecord>>",
  "playerId": "player_1",
  "command": "tickingarea add 0 0 0 47 0 47 ta_a1b2_1",
  "requestId": "corr-101"
}
```

#### `area.create.rejected`
```json
{
  "playerId": "player_1",
  "code": "PLAYER_CHUNK_LIMIT_EXCEEDED",
  "details": { "current": 9, "requested": 4, "limit": 12 },
  "requestId": "corr-101"
}
```

#### `area.remove.requested`
Handled by `engine/ticking_adapter.js`. Checks ownership or Admin override via `quota_guard.validateRemoveRequest`.
```json
{
  "player": "<Player host ref>",
  "areaId": "a1b2_1"
}
```

#### `area.removed`
```json
{
  "area": "<Readonly<AreaRecord>>",
  "areaId": "a1b2_1",
  "removedBy": "admin_1",
  "isAdminOverride": true,
  "command": "tickingarea remove ta_a1b2_1",
  "wasAlreadyMissingInEngine": false,
  "requestId": "corr-102"
}
```
*(Note: `wasAlreadyMissingInEngine: true` is set if the ticking area was already deleted externally via BDS console and pruned cleanly from `stateStore`.)*

#### `area.remove.rejected`
```json
{
  "playerId": "player_2",
  "areaId": "a1b2_1",
  "code": "FORBIDDEN_NOT_OWNER",
  "details": null,
  "requestId": "corr-103"
}
```

---

### 3.5 Highlight & Map Rendering (`low`, per-player coalesced)

#### `area.highlight.requested`
Requests temporary in-world particle re-highlighting of an existing area's perimeter.
```json
{
  "playerId": "player_1",
  "player": "<Player host ref>",
  "areaId": "a1b2_1",
  "durationTicks": 200
}
```

#### `map.render.requested`
Requests an on-demand 13×13 chunk map render via `visual/map_renderer.js`.
```json
{
  "playerId": "player_1",
  "player": "<Player host ref>",
  "centerCx": 0,
  "centerCz": 0,
  "dimensionId": "minecraft:overworld",
  "gridSize": 13,
  "previewBounds": null,
  "filterOwnerId": null
}
```

#### `map.render.completed`
```json
{
  "playerId": "player_1",
  "renderedMap": {
    "gridLines": ["..."],
    "bodyText": "...",
    "legendText": "...",
    "centerCx": 0,
    "centerCz": 0,
    "dimensionId": "minecraft:overworld",
    "scannedChunks": 24,
    "cachedChunks": 145,
    "unloadedChunks": 0
  },
  "requestId": "corr-104"
}
```

---

### 3.6 Admin Policy, Emergency Purge & Reconciliation

#### `admin.policy.update.requested` (`normal`)
Handled by `engine/quota_guard.js`. Strictly validates Admin RBAC + 18-key `POLICY_SCHEMA`, clamps numeric ceilings, and persists via `stateStore.updatePolicy`.
```json
{
  "player": "<Admin Player host ref>",
  "patch": { "maxGlobalAreas": 8, "maxCircleRadius": 2, "mbPerChunk": 5.5 }
}
```

#### `admin.policy.updated` (`normal`)
```json
{
  "playerId": "admin_1",
  "patch": { "maxGlobalAreas": 8, "maxCircleRadius": 2, "mbPerChunk": 5.5 },
  "policy": "<Readonly<PolicyConfig>>",
  "requestId": "corr-201"
}
```

#### `admin.policy.rejected` (`normal`)
```json
{
  "playerId": "player_1",
  "code": "FORBIDDEN_ADMIN_ONLY",
  "details": null,
  "requestId": "corr-202"
}
```

#### `admin.purge_all.requested` (`high`)
Handled by `engine/ticking_adapter.js`. Requires `validateAdminAction(player, "purge_all")` AND `confirmed !== false`. Executes `tickingarea remove_all` across Overworld, Nether, and End, then calls `stateStore.clearAllAreas()`.
```json
{
  "player": "<Admin Player host ref>",
  "confirmed": true
}
```

#### `admin.purge_all.completed` (`high`)
```json
{
  "ok": true,
  "playerId": "admin_1",
  "removedStoreCount": 4,
  "removedEngineCount": 4,
  "byDimension": {
    "minecraft:overworld": { "ok": true, "removed": 3, "error": null },
    "minecraft:nether": { "ok": true, "removed": 1, "error": null },
    "minecraft:the_end": { "ok": false, "removed": 0, "error": "No ticking areas to remove in minecraft:the_end" }
  },
  "requestId": "corr-203"
}
```
*(When rejected for RBAC, invalid player, missing guard, or `confirmed: false`: `ok: false`, `code: "FORBIDDEN_ADMIN_ONLY" | "INVALID_PLAYER" | "QUOTA_GUARD_UNAVAILABLE" | "PURGE_NOT_CONFIRMED"`, `removedStoreCount: 0`, `removedEngineCount: 0`, `byDimension: {}`.)*

#### `admin.reconcile.requested` (`high`)
Handled by `engine/ticking_adapter.js`. Requires `validateAdminAction(player, "reconcile")` UNLESS `payload.systemInternal === true && envelope.meta.source === "system"`.
```json
{
  "player": "<Admin Player host ref>",
  "systemInternal": false
}
```

#### `admin.reconcile.completed` (`high`)
```json
{
  "ok": true,
  "playerId": "admin_1",
  "verified": 3,
  "prunedOrphans": ["old_area_2"],
  "unmanagedEngineAreas": 1,
  "engineTotalCount": 4,
  "requestId": "corr-204"
}
```
*(When unauthorized or invalid: `{ ok: false, code: "FORBIDDEN_ADMIN_ONLY" | "INVALID_PLAYER" | "QUOTA_GUARD_UNAVAILABLE", playerId, requestId }` with zero engine commands executed.)*

---

## 4. M3 & M4 Extension Guidelines

1. **Always import `TOPICS` from `core/pubsub.js`**: Never invent ad-hoc unregistered topic names.
2. **Preserve `correlationId`**: Forward `envelope.meta.correlationId` on every response event so UI screens can pair asynchronous replies deterministically.
3. **Never mutate received payloads**: Envelopes and plain payload fields are `Object.freeze`d; native host references (`player`) must be checked for `isValid` before calling Bedrock APIs.
4. **Always expose `dispose()`**: Store all unsubscribe disposers returned by `pubsub.subscribe(...)` and invoke them in `dispose()` during `system.lifecycle.shutdown`.
