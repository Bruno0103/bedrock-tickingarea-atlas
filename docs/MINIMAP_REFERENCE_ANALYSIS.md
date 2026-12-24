# Reference Minimap Analysis — CurseForge Bedrock 26.70 Corpus

> **Target Platform**: Minecraft: Bedrock Edition **26.70** / Bedrock Dedicated Server **1.26.70.3**
> **Hardware Profile**: Samsung Galaxy A03s (4 GB RAM total: ~1.5 GB Android + ~0.5 GB BDS baseline = **< 2 GB free RAM**)
> **Audit Date**: 2026-12-23
> **Clean-Room Corpus Root (Strictly Outside Git)**: `/home/antigravity/reference_minimaps/`
> **Integrity Ledger**: `/home/antigravity/reference_minimaps/download_manifest.json`

---

## Section A — Executive Summary & Audit Corpus

To ground **Bedrock TickingArea Atlas** in verified Bedrock **26.70** production conventions rather than assumptions, we downloaded, integrity-checked (exact ForgeCDN `Content-Length`, ZIP magic bytes `504b0304`, full CRC-32 `zipfile.testzip() is None`, SHA-256), and recursively unpacked **6 CurseForge 26.70 minimap addons (7 archives, 8,274,771 bytes total)** into `/home/antigravity/reference_minimaps/`.

### Clean-Room Legal & Repository Hygiene Statement
All third-party archives and unpacked sources reside **exclusively** in `/home/antigravity/reference_minimaps/` (completely outside `/home/antigravity/bedrock-tickingarea-atlas/`). Zero third-party scripts, textures, glyph sheets, particles, or UI JSONs are copied into this repository. This audit extracts architectural patterns, verified Bedrock 26.70 API constraints, conflict vectors, and vanilla block ID families only.

### Unpacked Corpus Inventory (All 6 Addons / 7 Archives)

| # | CurseForge ID | Addon Name | Author(s) | Archive File | Verified Size (Bytes) | SHA-256 (16-hex) | Pack Layout | JS Files | Total JS Lines | Code Style |
|---|---|---|---|---|---:|---|---|---:|---:|---|
| 1 | `1758927` | **Anzu Minimap** | `Anzucubix` | `AnzuMinimap_v1.9.mcaddon` | `351,934` | `fb652f5be8afca2a` | `Minimapa_BP/` + `Minimapa_RP/` folders | `13` | `6,141` | Readable ESM (`hdtones.js` has 18 KB data line) |
| 2a | `1812228` | **Minimap 3D** *(BP)* | `Iced_Fox_Studios`, `ReDeWz` | `Minimap_3D_0.8.10_BP.mcpack` | `416,565` | `3eb4c99e8012a653` | Standalone BP `.mcpack` (unpacked to isolated dir) | `107` | `15,191` | Highly modular ESM (`atlas/`, `book/`, `compass/`, `map/`, `notice/`; `*.generated.js` lookup tables) |
| 2b | `1812228` | **Minimap 3D** *(RP)* | `Iced_Fox_Studios`, `ReDeWz` | `Minimap_3D_0.8.10_RP.mcpack` | `239,155` | `ea822b58b2ecc9b8` | Standalone RP `.mcpack` (unpacked to isolated dir) | `0` | `0` | JSON UI + 24 glyph PNGs + 1 beam particle |
| 3 | `1789034` | **Mini Map** | `Zerw` | `MiniMapv3.mcaddon` | `326,607` | `f39faff450805c59` | `MiniMap_BP/` + `MiniMap_RP/` folders | `2` | `957` | Compact readable `main.js` (954 lines) + single-line `terrain-colors.js` (71.5 KB) |
| 4 | `1836806` | **Super Minimap \| Achievement Friendly** | `lifeigniter` | `Super_Minimap_v5.0.0.mcaddon` | `5,023,407` | `56cfa98ed37450fd` | `Super_Minimap_BP/` + `Super_Minimap_RP/` folders | `6` | `2,139` | Clean modular ESM (`blocks`, `main`, `nearby`, `palette_data`, `renderer`, `settings`) |
| 5 | `1785035` | **Just Minimap** | `wllyss` (`willy`) | `JustMinimap-1.1.0.mcaddon` | `640,141` | `1922a0482813a960` | `JustMinimap BP/` + `JustMinimap RP/` folders | `12` | `6,233` | Clean modular ESM (`atlas`, `cave`, `colors`, `faces`, `heads`, `main`, `map`, `persist`, `rotate`, `settings`, `world`) |
| 6 | `1791348` | **Explorer's Minimap [Achievement Friendly]** | `ZorroCraft` | `ExpMinimap1.2.1.mcaddon` | `1,276,962` | `42b08be89d7f0614` | `bp/` + `rp/` folders | `17` | `2,655` | Clean unminified ESM (`biomes`, `config`, `features`, `hud`, `main`, `maprender`, `palette`, `radar`, `scanner`, `scanqueue`, `terrain`, `waypoints`, etc.) |

---

## Section B — Exact Manifest & Versioning Audit (All 6 Addons, BP + RP)

Every BP and RP `manifest.json` file was parsed directly from `/home/antigravity/reference_minimaps/<slug>/extracted/`.

| Addon | Pack Path (`reference_minimaps/...`) | `format_version` | `min_engine_version` | `header.version` | `metadata.product_type` | `metadata.authors` | `capabilities` | Modules (`type` / `entry`) | Script API Dependencies | Mutual BP↔RP Link | Zero `-beta` |
|---|---|---:|---|---|---|---|---|---|---|---|---|
| **Anzu Minimap** | `anzu-minimap/extracted/Minimapa_BP/manifest.json` | `2` | `[1, 21, 100]` | `[1, 92, 0]` | *(omitted)* | `["Anzucubix"]` | *(none)* | `data`, `script` (`scripts/main.js`) | `@minecraft/server` `"2.1.0"`, `@minecraft/server-ui` `"2.0.0"` | Yes (BP↔RP) | **Yes** |
| **Anzu Minimap** | `anzu-minimap/extracted/Minimapa_RP/manifest.json` | `2` | `[1, 21, 90]` | `[1, 92, 0]` | *(omitted)* | `["Anzucubix"]` | *(none)* | `resources` | *(none)* | Yes (RP→BP) | **Yes** |
| **Minimap 3D** | `minimap-3d/extracted/Minimap_3D_0.8.10_BP/manifest.json` | `2` | `[1, 26, 40]` | `[0, 8, 10]` | `"addon"` | `["Iced Fox Studios"]` | *(none)* | `data`, `script` (`scripts/main.js`) | `@minecraft/server` `"2.9.0"`, `@minecraft/server-ui` `"2.0.0"` | Yes (BP↔RP) | **Yes** |
| **Minimap 3D** | `minimap-3d/extracted/Minimap_3D_0.8.10_RP/manifest.json` | `2` | `[1, 26, 40]` | `[0, 8, 10]` | `"addon"` | `["Iced Fox Studios"]` | `["pbr"]` | `resources` | *(none)* | Yes (RP→BP) | **Yes** |
| **Mini Map** | `better-mini-map/extracted/MiniMap_BP/manifest.json` | `2` | `[1, 26, 70]` | `[3, 0, 0]` | *(omitted)* | *(omitted)* | *(none)* | `data`, `script` (`scripts/main.js`) | `@minecraft/server` `"2.12.0"`, `@minecraft/server-ui` `"2.4.0"` | One-way (BP→RP) | **Yes** |
| **Mini Map** | `better-mini-map/extracted/MiniMap_RP/manifest.json` | `2` | `[1, 26, 70]` | `[3, 0, 0]` | *(omitted)* | *(omitted)* | *(none)* | `resources` | *(none)* | None | **Yes** |
| **Super Minimap** | `super-minimap-achievement-friendly/extracted/Super_Minimap_BP/manifest.json` | `2` | `[1, 21, 70]` | `[5, 0, 0]` | *(omitted)* | `["lifeigniter"]` | *(none)* | `data`, `script` (`scripts/main.js`) | `@minecraft/server` `"1.18.0"`, `@minecraft/server-ui` `"1.3.0"` | None | **Yes** |
| **Super Minimap** | `super-minimap-achievement-friendly/extracted/Super_Minimap_RP/manifest.json` | `2` | `[1, 21, 70]` | `[5, 0, 0]` | *(omitted)* | `["lifeigniter"]` | *(none)* | `resources` | *(none)* | None | **Yes** |
| **Just Minimap** | `just-minimap/extracted/JustMinimap BP/manifest.json` | `2` | `[1, 26, 0]` | `[1, 1, 0]` | `"addon"` | `["willy"]` | *(none)* | `data`, `script` (`scripts/main.js`) | `@minecraft/server` `"2.7.0"`, `@minecraft/server-ui` `"2.0.0"` | Yes (BP↔RP) | **Yes** |
| **Just Minimap** | `just-minimap/extracted/JustMinimap RP/manifest.json` | `2` | `[1, 26, 0]` | `[1, 1, 0]` | *(omitted)* | *(omitted)* | *(none)* | `resources` | *(none)* | Yes (RP→BP) | **Yes** |
| **Explorer's Minimap** | `explorers-minimap/extracted/bp/manifest.json` | `2` | `[1, 26, 20]` | `[1, 2, 1]` | `"addon"` | `["ZorroCraft"]` | *(none)* | `data`, `script` (`scripts/main.js`) | `@minecraft/server` `"2.7.0"`, `@minecraft/server-ui` `"2.0.0"` | Yes (BP↔RP) | **Yes** |
| **Explorer's Minimap** | `explorers-minimap/extracted/rp/manifest.json` | `2` | `[1, 26, 20]` | `[1, 2, 1]` | `"addon"` | `["ZorroCraft"]` | *(none)* | `resources` | *(none)* | Yes (RP→BP) | **Yes** |

### Manifest Audit Synthesis
1. **`format_version: 2` is 100% universal (12 of 12 manifests)**: Zero addons use `format_version: 3`.
2. **`min_engine_version` ALWAYS begins with major `1` (12 of 12 manifests)**: Specifically `[1, 21, 70]` through `[1, 26, 70]` (`better-mini-map/extracted/MiniMap_BP/manifest.json` confirms `[1, 26, 70]` verbatim). **Zero** working 26.70 packs use `[26, 70, 0]`.
3. **Zero `-beta` dependencies across all 6 addons**: Every pack relies strictly on stable `@minecraft/server` (`1.18.0` to `2.12.0`) and stable `@minecraft/server-ui` (`1.3.0`, `2.0.0`, or `2.4.0`). Notably, 4 of the 5 packs on `@minecraft/server 2.x` pin `@minecraft/server-ui` to `"2.0.0"`.
4. **Universal module topology**: Every BP declares both `"data"` and `"script"` (`entry: "scripts/main.js"`), and every RP declares `"resources"`. 4 of 6 packs link BP↔RP mutually via UUID + version.
5. **Vibrant Visuals / `capabilities`**: 5 of 6 RPs omit `capabilities` entirely; only `Minimap 3D` declares `capabilities: ["pbr"]` because it ships custom UI textures intended to coexist with Vibrant Visuals.

---

## Section C — Map Rendering Pipelines, Conflict Vectors & GUI Scale Analysis

### 1. Transport Channels & Prefix Routing Markers

All 6 addons rely on Bedrock's deprecated JSON UI HUD override hack—tunneling custom Unicode font-glyph grids through `setTitle`, `updateSubtitle`, or `setActionBar` and intercepting them with string-prefix bindings in `RP/ui/hud_screen.json`:

| Addon | Primary HUD Channel | Secondary / Modal Channels | Verified Prefix / Routing Markers (with File & Line) | RP JSON UI Files Overridden |
|---|---|---|---|---|
| **Anzu Minimap** | `onScreenDisplay.setTitle` + `subtitle` (`Minimapa_BP/scripts/main.js:1624-1629`) | `ActionFormData`, `ModalFormData` | `mmapN` (`main.js:1721`), `mmap_label_*`, `mmap_hb_*` (`Minimapa_RP/ui/hud_screen.json`, **1,058,841 B** single-line JSON!) | `ui/hud_screen.json` |
| **Minimap 3D** | `onScreenDisplay.setActionBar` (`atlas/minimap.js:598`, `atlas/live-map.js:484`, `atlas/actionbar.js:19`) | `setTitle` + `subtitle` for compass/notices (`compass/controller.js:136`); `ActionFormData`/`ModalFormData`/`MessageFormData` for Atlas Book | ActionBar: `§A§T§W`, `§B§I§G`, `§Z§O§O§M`, `§V§A§N`, `§Q§X§E`, `§K§*`, `§D/§U` facing (`ui/hud_screen.json:49-77`); Title: `'ifat'`, `'atn:'` (`ui/hud_screen.json:26`); Forms: `'AK:'`, `'AW:'` (`ui/server_form.json:48,65`) | `ui/hud_screen.json`, `ui/server_form.json`, `ui/_ui_defs.json` + 5 custom `atlas_*.json` screens |
| **Mini Map** | `onScreenDisplay.setActionBar` (`MiniMap_BP/scripts/main.js:824,848`) | `setTitle` for info/welcome (`main.js:867,923`); `ModalFormData` for settings | ActionBar: `§M§I§N§I§M§A§P` (`main.js:12`, `ui/hud_screen.json:13`), `§Z§O§O§M`, `§B§O§T§T§O§M`, `§H§I§D§E` (`main.js:18`); Title: `RADAR` (`main.js:15`) | `ui/hud_screen.json`, `ui/_ui_defs.json`, `ui/radar_ui.json` |
| **Super Minimap** | `onScreenDisplay.setActionBar` ONLY (`Super_Minimap_BP/scripts/main.js:233,368`) | `ActionFormData`, `ModalFormData` (settings/waypoints) | `hud_actionbar_text` interception in `Super_Minimap_RP/ui/hud_screen.json:1` (15,381 B); explicitly avoids `setTitle` to prevent title collisions | `ui/hud_screen.json` |
| **Just Minimap** | `onScreenDisplay.setTitle` + `updateSubtitle` (`JustMinimap BP/scripts/main.js:948-953,2045,2263`) | `setActionBar` for atlas hints (`atlas.js:227`, `main.js:2067`); `ActionFormData`, `ModalFormData` | Leading `'!'` prefix on `#text` and `#hud_title_text_string` (`JustMinimap RP/ui/hud_screen.json:9,23,36,53`); custom book/note/world forms in `ui/server_form.json` & `ui/chest_screen.json` | `ui/hud_screen.json`, `ui/server_form.json`, `ui/chest_screen.json`, `ui/_ui_defs.json`, `ui/_global_variables.json` + 6 `ui/jm/*.json` |
| **Explorer's Minimap** | `onScreenDisplay.setTitle` (`bp/scripts/main.js:148`) | `setActionBar` for death toast (`main.js:127`); `ActionFormData`, `ModalFormData` | `'zcmm'` marker (`bp/scripts/config.js:45`, `rp/ui/hud_screen.json:23`) | `ui/hud_screen.json`, `ui/_ui_defs.json`, `ui/minimap_hud.json` |

### 2. Cross-Addon Collision Matrix (RP JSON UI & `font/glyph_XX.png`)

Inspecting all 6 RPs empirically reveals severe single-winner collisions:

| Resource / Channel | Anzu Minimap | Minimap 3D | Mini Map | Super Minimap | Just Minimap | Explorer's Minimap | Collision Severity |
|---|---|---|---|---|---|---|---|
| `RP/ui/hud_screen.json` | **YES** (1.06 MB) | **YES** | **YES** | **YES** | **YES** | **YES** | **6/6 conflict** |
| `RP/ui/server_form.json` | No | **YES** | No | No | **YES** | No | **2/6 conflict** |
| `setTitle` / `subtitle` HUD | **YES** | **YES** | **YES** | No | **YES** | **YES** | **5/6 conflict** |
| `setActionBar` HUD | No | **YES** | **YES** | **YES** | Hint only | Toast only | **3/6 heavy conflict** |
| `font/glyph_E1.png` | No | `E1` (256²) | `E1` (256²) | No | No | No | **2/6 conflict** |
| `font/glyph_E2..F0.png` | `E2`–`F8` (23 pages, 256²) | `E1`–`F8` (24 pages, 256²) | `E1`–`F0` (16 pages, 256²) | `E2`–`F8` (23 pages, 160²) | `E2`–`F5`, `F8` (21 pages, 256²–1280²) | `E9` (1 page, 256²) | **ALL 6 collide on `glyph_E9.png`; 5/6 collide across `E2`–`F0`** |

> **Key Finding for Bedrock TickingArea Atlas**: Because our addon ships **zero** `ui/hud_screen.json`, **zero** `ui/server_form.json`, and **zero** `font/glyph_*.png` sheets, it achieves **0% collision** with *every* minimap addon, shader pack, or Marketplace UI pack a player might run alongside it.

### 3. GUI Scale, Mobile Fragility & Bandwidth / Galaxy A03s Impact
- **GUI Scale / Touch Fragility**: `Super Minimap` explicitly notes in its documentation that Bedrock HUD elements cannot be clicked, forcing an item trigger anyway. `Minimap 3D` locks 6 `InputPermissionCategory` channels while its book form is open (`book/install.js:29-30`) to stop camera drift between form reopens, and `Anzu Minimap`'s `hud_screen.json` ballooned to **1.06 MB** to handle screen positions/scales/panels across mobile GUI scales.
- **Idle CPU/RAM/Network Burn**: Always-on minimaps run `system.runInterval(..., 1)` (`MiniMap_BP/scripts/main.js:461`, `AnzuMinimap` `LOOP_TICKS = 1` at `main.js:113`) or every `4` ticks (`Explorer's Minimap` `sendIntervalTicks: 4` at `config.js:2`), continuously serializing multi-kilobyte glyph strings to every player even while AFK farming. Furthermore, `Just Minimap` ships `1024×1024` and `1280×1280` glyph atlases in RP VRAM, and `Super Minimap`'s `.mcaddon` is `5.02 MB` (`879` entries) of client assets.
- **Empirical Watchdog Warning (`Minimap 3D`)**: In `minimap-3d/extracted/Minimap_3D_0.8.10_BP/scripts/book/install.js:5-6`, the authors document why they moved their overview map to **on-demand capture**:
  > *"The book's map is captured when the book opens, not kept ready in the background: those captures read every explored chunk again every few seconds and were the Watchdog's longest ticks in the content log (2026-11-13: 185-236 ms of script a frame, one of 2.5 s)."*
  This directly validates our on-demand map rendering architecture for low-RAM BDS hosts like the Galaxy A03s.

---

## Section D — Terrain Scanning, Cooperative Throttling, Caching, Nether Roof & 26.70 Block Palettes

### 1. Terrain Scanning, `isChunkLoaded`, Nether Roof & End Handling

| Addon | Block Scan APIs | `isChunkLoaded` Guard | Nether Roof Handling | Cooperative Throttling (`runJob` vs `runInterval`) |
|---|---|---|---|---|
| **Anzu Minimap** | `getTopmostBlock`, `getBlock`, `heightRange` (`main.js:378`) | **Yes** (`main.js:392,404`: `typeof dim.isChunkLoaded === "function"`, cached per chunk) | Dimension check (`minecraft:nether`, `main.js:290`) + cave/slice mode | `system.runJob` + `runInterval` (`LOOP_TICKS = 1`, `SCAN_BUDGET = 128`, `SCAN_MAX = 256` at `main.js:113-117`) + 4 presets (`Performance`, `Normal`, `High`, `Max`, `main.js:93-99`) |
| **Minimap 3D** | `getTopmostBlock`, `getBlock`, `heightRange` (`atlas/layers.js:21-35`) | **Yes** (`atlas/scanner.js:110`: `typeof dimension?.isChunkLoaded === 'function'`) | Surface ray starts 2 blocks under build limit (`318`, `126`, `254` at `atlas/layers.js:34`) + cave band slicing | `system.runJob` + tiered urgent/background native-time budget (`atlas/scanner.js:31-58`) |
| **Mini Map** | `getTopmostBlock`, `getBlock`, `heightRange` (`main.js:309`) | No (`try/catch` only) | Forces cave-slice mode in `minecraft:nether` (`main.js:672`) | `system.runJob` (`main.js:835`) + `runInterval` (`limit: urgent ? 120 : 8`, wall-clock deadline `3.5 ms` / `0.5 ms` at `main.js:413`) |
| **Super Minimap** | `getTopmostBlock`, `getBlock`, `heightRange` (`main.js:42-44`) | No (`try/catch` only) | Hard-clamps `minY = 0; maxY = 128` and forces `kind = "cave"` in `minecraft:nether` (`main.js:42,265`) | `system.runInterval` (`main.js:373`) + 4 performance levels (`settings.js:291`) |
| **Just Minimap** | `getTopmostBlock`, `getBlock`, `heightRange` (`main.js:453`) | No (`try/catch` only) | `startY = Math.min(126, band * 8 + 10)` in `minecraft:nether` (`main.js:568-570,1739-1741`) | `system.runInterval` + 4 graphics levels scaling scan budget (`0.5×` on Low, `colors.js:366-377`) |
| **Explorer's Minimap** | `getTopmostBlock`, `getBlock`, `heightRange` (`biomes.js:97,110`) | **Yes** (`biomes.js:97`: `if (!dimension.isChunkLoaded(location)) return undefined;`) | `netherCeilingOffset: 6` (scans below Y=122) + vertical slice key (`config.js:14`, `main.js:517`) | Priority `system.runJob` coroutine queue (`scanqueue.js:22-76`, `terrainColumnsPerYield: 32`, `maxQueue: 512` at `config.js:13,24`) |

### 2. Caching, DynamicProperty Persistence, `playerLeave` & Preload Hazards
- **LRU + TTL Caching**:
  - `Minimap 3D` centralizes bounded LRU eviction into a 14-line pure helper (`atlas/lru.js:5-13`: `touch()` deletes & re-inserts into insertion-ordered `Map`/`Set`; `trimOldest()` drops `keys().next().value` past cap, `REGION_CACHE_CAP = 48` at `region-store.js:30`).
  - `Just Minimap` evicts untouched chunks after `1200` ticks (`map.js:264`) and trims past `this.max` (`map.js:267`).
  - `Explorer's Minimap` caps RAM at `maxTerrainChunks: 2048` and prunes every `1200` ticks (`config.js:12,23`).
- **Why Terrain MUST NOT Be Persisted in World Dynamic Properties**:
  - `Minimap 3D` (`region-store.js:18-20`) documents a critical real-world incident: persisting 16×16-chunk summaries into World Dynamic Properties grew a player's world properties to **9.8 MB**, causing a **1.1-second join freeze** when Bedrock loaded all world properties into memory at startup.
  - `Just Minimap` (`persist.js:1-28`) had to engineer a 691-line Elias-gamma bitstream compressor with a `6,000,000`-byte cap (`DEFAULT_MAX_BYTES = 6000000`) across `jme|<layer>|<rx>|<rz>` keys just to store explored terrain safely.
  - **Takeaway**: For **Bedrock TickingArea Atlas**, terrain tiles are kept **100% ephemeral** in a bounded 256-tile LRU+TTL RAM cache; World Dynamic Properties store *only* sharded `~300 B` `AreaRecord` JSON entries (`ta:v1:area:<id>`), keeping total persisted data under a few kilobytes.
- **`playerLeave` Memory Hygiene**:
  - 5 of 6 addons (`Anzu Minimap` `main.js:3994`, `Minimap 3D` `color.js:62`/`book/install.js:98`, `Super Minimap` `main.js:646`, `Just Minimap` `main.js:208,1026`, `Explorer's Minimap` `main.js:623`) subscribe to `world.afterEvents.playerLeave` to purge per-player sessions. Only `Mini Map` omits `playerLeave` cleanup (a leak risk on multi-player BDS servers).
- **Critical Preload Warning (`Minimap 3D` `atlas/lookahead.js`)**:
  - `minimap-3d/extracted/Minimap_3D_0.8.10_BP/scripts/atlas/lookahead.js:1-33` uses `world.tickingAreaManager` (transient ticking areas) to force-load **two areas per player**: a `13×13` (`169` chunks) surround area (`SURROUND_RADIUS = 6`) PLUS a `10×10` (`100` chunks) lookahead area (`LOOKAHEAD_CHUNKS = 10`) = **269 forced chunks per player**! On a Galaxy A03s (< 2 GB free RAM), a single player forcing 269 chunks (~1.35 GB RAM) would immediately OOM-crash BDS. Our addon strictly **bans** `world.tickingAreaManager`, never force-loads chunks during map scans, and gates `/tickingarea ... preload` to Admin-only (`allowPlayerPreload: false`).

### 3. Particle Demarcation Proof-of-Concept in the Corpus
Two reference addons ship minimal Molang-tinted billboard particles proving the exact Bedrock 26.70 particle contract:
- `anzu-minimap/extracted/Minimapa_RP/particles/anzucubix_chunk_dot.particle.json` & `anzucubix_chunk_post.particle.json` (`main.js:2047-2048`): `format_version: "1.10.0"`, `minecraft:emitter_rate_instant` (`num_particles: 1`), `minecraft:emitter_lifetime_once`, `minecraft:particle_initial_speed: 0`, `minecraft:particle_appearance_billboard`, and `minecraft:particle_appearance_tinting` reading `variable.color.r/g/b`.
- `minimap-3d/extracted/Minimap_3D_0.8.10_RP/particles/atlas_beam.particle.json`: identical `format_version: "1.10.0"` + `variable.color.r/g/b` Molang tinting.
- **Our Improvement**: Rather than shipping custom particle PNG textures (which consume client texture atlas RAM), our `RP/particles/ta_border_marker.particle.json` reuses vanilla `"texture": "textures/particle/particles"` (`0` bytes custom PNG RAM) with Molang RGB tinting + vanilla `minecraft:colored_flame_particle` fallback.

### 4. 26.70 Block-to-Color Mapping Audit (Special Focus on `Just Minimap`)

Comparing all 6 color-mapping strategies:
- **`Mini Map`** (`better-mini-map/extracted/MiniMap_BP/scripts/terrain-colors.js`): Massive brute-force `Map` of **1,354** hardcoded `minecraft:*` IDs (`71,519 B` on 1 line) — heavy memory footprint and brittle whenever Mojang adds new block variants.
- **`Super Minimap`** (`blocks.js`, 243 lines, 19 exact IDs + substring rules) and **`Explorer's Minimap`** (`palette.js`, 341 lines, 73 exact IDs + substring rules): compact, good fallback resilience.
- **`Just Minimap`** (`just-minimap/extracted/JustMinimap BP/scripts/colors.js`, **459 lines, 13.3 KB**): Best-in-class **4-tier hybrid classifier** covering **200+ newly added 1.21.50–26.70 blocks** in <14 KB with zero breakage on future updates:
  1. **Exact `Map` (`EXACT`, lines 90–203)**: ~108 core terrain/stone/Nether/End/man-made blocks, explicitly including `26.70` / `1.21.50+` additions such as `potent_sulfur` (`0xd3d161`, line 149) and `creaking_heart` (`0x664231`, line 150).
  2. **Regex Family Matchers (`DYE_RE` line 87–88, `WOOD_RE` lines 205–221, `LEAVES` lines 223–238)**: Matches all 17 dye colors × 16 block forms and all 13 wood species × 22 forms—specifically including **1.21.50–26.70 wood/foliage families**: `pale_oak` (`0xe3d8d2`), `poplar` (`0x96897f`), `orange_poplar` (`0xc35817`), `red_poplar` (`0x9f2d25`), `yellow_poplar` (`0xdd882b`), and the `shelf` suffix (`WOOD_RE`, line 221).
  3. **See-Through / Non-Surface Skip Set (`SEE_THROUGH`, lines 258–352)**: Skips 80+ transparent/ground-cover blocks so the map renders real ground underneath—explicitly including `26.70` / `1.21.50+` foliage: `leaf_litter`, `wildflowers`, `bush`, `firefly_bush`, `short_dry_grass`, `tall_dry_grass`, `cactus_flower`, `golden_dandelion`, `open_eyeblossom`, `closed_eyeblossom`, `pale_hanging_moss`, `resin_clump`, `shelf_mushroom` (lines 290–302).
  4. **Substring Family Fallbacks (`compute()`, lines 387–458) + Memoization (`cache = new Map()`, line 243)**: Automatically classifies hundreds of `26.70` slab/stair/wall/brick/chiseled variants via ordered keyword checks:
     - `calcite` (`0xe0e0da`, line 428 — covers `polished_calcite`, `calcite_pillar`, `polished_calcite_bricks`, slabs/stairs/walls)
     - `soulshale` (`0x214e4f`, line 429 — covers `chiseled_soulshale` and variants)
     - `cinnabar` (`0x96403c`, line 430)
     - `sulfur` (`0xbcaa5c`, line 431)
     - `resin` (`0xd55e18`, line 432)
     - `sculk` (`0x0d1e24`, line 433), `tuff` (`0x6c6d64`, line 434), `mud_brick` (`0x89684f`, line 435)
     - Oxidation-aware `copper` (`oxidized` / `weathered` / `exposed` / raw, lines 445–450)
     - `pale_moss` (`0x6b7069`, line 453) vs `moss` (`0x596d2d`, line 454).

**Actionable Distillation for M3 (`visual/block_palette.js`)**: Adopt `Just Minimap`'s exact 4-tier hybrid architecture (exact core table + `SEE_THROUGH` skip set + ordered substring family rules + bounded memoization) targeting Bedrock's native `§` color palette (`§0`–`§f`, `§g`–`§u`) in `< 10 KB` of pure JS with zero external assets.

---

## Section E — Entry Points, Custom Commands, OP/Admin RBAC & Server Safety Controls

### 1. Survival Trigger Items & Crafting Recipes

| Addon | Item Identifier & `format_version` | Recipe (`format_version`, Ingredients) | First-Join Starter Grant & Interaction Pattern |
|---|---|---|---|
| **Anzu Minimap** | `anzucubix:minimap` (`1.20.60`), `anzucubix:minimap_settings` | Shapeless crafting table (`minimap_from_stick.json`, `minimap_settings_from_nugget.json`) | `playerSpawn` + `DynamicProperty` `"mmap:gift"` dedup (`main.js:108`); `itemUse` |
| **Minimap 3D** | `icedfox_atlas:atlas_book` (`1.21.90`, `menu_category: items`) | None (starter item / `/atlas3d:menu`) | Tap = live map; Sneak + tap = Atlas Book (`book/install.js:4`) |
| **Mini Map** | None (command-only `/minimap:settings`) | None | Chat command only |
| **Super Minimap** | `lifeigniter:minimap_settings` (`1.21.40`, `equipment`, `use_modifiers`) | `1.20.10` shapeless (`paper` + `redstone`) | Tap = full map; Sneak + tap = settings; listens to `itemUse`, `itemStartUse`, AND `playerInteractWithBlock` (`main.js:570-581`) |
| **Just Minimap** | `jm:world_map` (`1.21.90`, `equipment`, `max_stack_size: 1`) | `1.21.90` shapeless (`feather` + `compass` + `ink_sac` + `empty_map`, `unlock: [paper]`) | `playerSpawn` starter grant; tap = world map, sneak+tap = settings; listens to `itemUse` + block-interaction with 12-tick debounce (`main.js:1639,2052-2065`) |
| **Explorer's Minimap** | `zc:map_config` (`1.21.90`, `equipment`, `max_stack_size: 1`) | Shapeless (`empty_map` + `redstone`, `unlock: [empty_map, redstone]`) | `itemUse` with 20-tick cooldown (`config.js:52`) + `formRetryTicks: 10` (`config.js:53`) |

> **Critical Bedrock 26.70 Mobile UX Finding (`Just Minimap` `main.js:2052-2053` & `Super Minimap` `main.js:577-581`)**: Right-clicking/tapping in the air fires `world.afterEvents.itemUse`, while tapping while aimed at a block fires `playerInteractWithBlock` instead. M4 should handle `itemUse` cleanly (and optionally debounce `playerInteractWithBlock` if the player taps a block while holding `ta:control_atlas`).

### 2. Custom Slash Commands (`cheatsRequired: false`) vs `/scriptevent`
- **4 of 6 addons** register cheats-off slash commands in `system.beforeEvents.startup` via `customCommandRegistry.registerCommand`:
  - **Anzu Minimap** (`main.js:3979,3988`): `permissionLevel: CommandPermissionLevel.Any`, `cheatsRequired: false`.
  - **Minimap 3D** (`atlas/commands.js:50-116`): Registers 12 `/atlas3d:*` commands, **all with `cheatsRequired: false`** (even `CommandPermissionLevel.GameDirectors` for `/atlas3d:tint` at line 97!). Crucially, line 13–15 notes that custom command callbacks run in Bedrock's **restricted read-only privilege context** and MUST defer world/UI mutations into `system.run(() => ...)`.
  - **Mini Map** (`main.js:940-944`): `permissionLevel: CommandPermissionLevel.Any`, `cheatsRequired: false`.
  - **Explorer's Minimap** (`main.js:650-655`): `permissionLevel: CommandPermissionLevel.Any`, `cheatsRequired: false`.
- **2 of 6 addons** (`Super Minimap` `main.js:583`, `Just Minimap` `main.js:1078`) use `/scriptevent` (which requires operator + cheats, making it inferior to `CustomCommandRegistry` for cheats-off BDS survival servers).

### 3. OP / Admin Permission Checks (Zero `player.isOp()`)
Every addon performing Admin/OP checks on Bedrock 26.70 avoids the removed 1.x `player.isOp()` method and uses the stable 2.1.0+ permission enums:
- **Anzu Minimap** (`main.js:2677-2685`):
  ```js
  if (player.playerPermissionLevel === 2) return true; // Operator
  if ((player.commandPermissionLevel ?? 0) >= 1) return true; // GameDirectors or higher
  ```
- **Minimap 3D** (`book/install.js:52-55`):
  ```js
  const isOperator = player => {
    try { return player.commandPermissionLevel >= CommandPermissionLevel.GameDirectors; }
    catch { return false; }
  };
  ```
  And gates world-global mutations (`/atlas3d:tint`, teleport) strictly behind `isOperator` + `CommandPermissionLevel.GameDirectors`.

---

## Section F — Ratified Design Decisions (Binding Contract for M2–M4)

Every architectural decision in `PROJECT.md` has been cross-verified against the 6 unpacked Bedrock 26.70 reference addons and is hereby **RATIFIED** as the binding contract for Milestones 2, 3, and 4:

### 1. Manifest & Stable Script API Floor (Ratified)
- **`format_version`**: `2` (12/12 corpus parity; avoids `format_version: 3` `metadata.authors` load bug).
- **`min_engine_version`**: `[1, 26, 70]` (empirically verified in `MiniMap_BP/manifest.json` and `Mojang/bedrock-samples@v1.26.70.3`; **never** `[26, 70, 0]`).
- **`metadata`**: `{ "authors": ["Bruno0103"], "license": "MIT", "product_type": "addon", "url": "https://github.com/Bruno0103/bedrock-tickingarea-atlas" }`.
- **Immutable `header.uuid`**: BP `44974c93-8b33-4a91-9b23-248d2f73becb`, RP `0b5f6ebc-0f1b-4f58-a66c-80d99ae896c3` with mutual BP↔RP dependencies and 5 globally unique RFC 4122 UUIDv4s.
- **Stable Script API Dependencies**: **`@minecraft/server` `"2.3.0"`** + **`@minecraft/server-ui` `"2.0.0"`** — the lowest stable `2.x` floor providing `playerPermissionLevel`/`commandPermissionLevel` (`2.1.0`), `CustomCommandRegistry` with `cheatsRequired: false` (`2.1.0`), `Dimension.isChunkLoaded` + `setDynamicProperties` (`2.3.0`), `system.runJob`, `spawnParticle` + `MolangVariableMap`, and complete `ActionFormData`/`ModalFormData`/`MessageFormData` (`2.0.0`).
  - *Why `@minecraft/server-ui` `"2.0.0"` over `"2.4.0"` DDUI `CustomForm` for v1.0.0*: 4 of 5 `2.x` reference packs pin `"2.0.0"` for maximum cross-version stability and lowest floor. Because our `ui/*` layer is decoupled via `core/pubsub.js`, a future DDUI adapter can be swapped in without touching `core/*`, `engine/*`, or `visual/*`.
- **Zero Beta / Zero Legacy / Zero Cheats**: Zero `-beta` dependencies, zero experimental toggles, zero `runCommandAsync`, zero `player.isOp()`, zero `worldInitialize`, zero `world.tickingAreaManager`. Transparent `MCPE-242529` note published in `docs/ACHIEVEMENTS_MCPE_242529.md`.

### 2. UI, Interactive Map & Pre-Confirmation Demarcation Strategy (Ratified)
- **REJECT** always-on HUD JSON UI (`ui/hud_screen.json`, `ui/server_form.json`, `font/glyph_*.png`): proven to cause 6/6 HUD collisions, 5/6 glyph-page collisions, deprecated JSON UI fragility, and continuous per-tick CPU/RAM/network drain unsuitable for Galaxy A03s.
- **RATIFY** zero-conflict **On-Demand 13×13 Interactive Unicode Map + Lightweight Zero-Entity Demarcation**:
  - Render a **13×13 chunk** top-down map on demand inside native `ActionFormData` using uniform-width Unicode Block Elements (`█`, `▓`, `▒`, `░`) + Bedrock `§` color codes (`§0`–`§u`) — 0 idle CPU/RAM, 0 RP UI overrides, 100% Vibrant Visuals safe.
  - Render pre-confirmation in-world borders using per-player `player.spawnParticle` (fallback `dimension.spawnParticle`) with a minimal custom RP particle (`RP/particles/ta_border_marker.particle.json`, `format_version: "1.10.0"`, reusing vanilla `"textures/particle/particles"` for 0 bytes custom PNG RAM, Molang `variable.color.r/g/b`, zero physics, plus vanilla `minecraft:colored_flame_particle` fallback), strictly capped at `<= 48` particles/refresh every `10` ticks with a `600`-tick (30s) auto-expiry TTL, plus an optional non-conflicting `setActionBar` preview banner ONLY during active preview.

### 3. Terrain Scanning, Caching & 26.70 Block Palette (Ratified)
- **Cooperative Scanning**: `system.runJob` generator (`24` columns/tick default), guarded by `dimension.isChunkLoaded` + `dimension.heightRange` clamping + `try/catch` (never force-loading chunks — avoiding `Minimap 3D`'s 269-chunk/player `lookahead.js` OOM hazard).
- **Nether Roof Handling**: Start downward scan at `minHeight <= 120` (below Y=127 bedrock roof) to first non-air/non-ceiling surface, avoiding solid bedrock maps.
- **Ephemeral RAM Cache**: Bounded `256`-tile LRU + 5-min TTL cache in RAM (modeled on `Minimap 3D`'s `lru.js` + `Just Minimap`'s TTL eviction), **never** persisted to World Dynamic Properties (avoiding `Minimap 3D`'s 9.8 MB / 1.1 s join-spike incident), and cleaned immediately on `world.afterEvents.playerLeave`.
- **26.70 Block Palette (`M3 visual/block_palette.js`)**: Clean-room 4-tier hybrid classifier modeled on `Just Minimap`'s proven pattern (core exact IDs + `SEE_THROUGH` skip set including 26.70 foliage + ordered substring rules covering `calcite`, `soulshale`, `cinnabar`, `sulfur`, `resin`, `pale_oak`, `poplar`, `creaking_heart`, `tuff`, `sculk`, oxidation-aware `copper`, `pale_moss` + bounded memoization) mapping cleanly to Bedrock `§` color codes in `< 10 KB`.

### 4. Entry Points, Exclusive `/tickingarea`, Admin RBAC & Galaxy A03s Quotas (Ratified)
- **Exclusive `/tickingarea`**: All persistent chunk loading runs exclusively via synchronous `dimension.runCommand("tickingarea ...")` (no leading `/`, never `runCommandAsync`, never `world.tickingAreaManager`).
- **Entry Points**: Craftable survival item `ta:control_atlas` (`format_version: "1.21.90"` item + shapeless recipe: Compass + Redstone + Paper, optional first-join starter grant) + cheats-off custom command `/ta:atlas` registered in `system.beforeEvents.startup` with `cheatsRequired: false` and deferred execution via `system.run(...)` (critical restricted-context rule verified in `Minimap 3D` `atlas/commands.js:13-15,53`).
- **Admin RBAC**: Verified server-side on every Admin UI render and every Admin Pub/Sub command: `playerPermissionLevel === PlayerPermissionLevel.Operator || commandPermissionLevel >= CommandPermissionLevel.GameDirectors || hasTag(adminTag)` (verified in `Anzu Minimap` `main.js:2677-2685` and `Minimap 3D` `book/install.js:52-55`).
- **Galaxy A03s (< 2 GB Free RAM) Default Safety Profile**:
  - `maxGlobalAreas: 6` (Bedrock hard cap: 10)
  - `maxGlobalChunks: 32` (~160 MB est. @ 5 MB/chunk)
  - `maxAreasPerPlayer: 2`, `maxChunksPerPlayer: 12`
  - `maxCircleRadius: 1` (`(2r+1)²` chunks; admin tunable up to 4)
  - `maxRectChunks: 9` (default 3×3; admin tunable up to 100)
  - `allowPlayerCreation: true`, `allowPlayerPreload: false` (admin-only `preload`)
  - `previewTtlTicks: 600`, `particleIntervalTicks: 10`, `maxParticlesPerRefresh: 48`
  - `mapScanColsPerTick: 24`, `mapTileCacheMaxEntries: 256` (5-min TTL)
  - `pubsubMaxEventsPerTick: 32`, `pubsubMaxQueueSize: 256`
