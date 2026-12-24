# Changelog

All notable changes to **Bedrock TickingArea Atlas** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-24

### Changed
- Replaced dot-particle demarcation with **pure-white 3D wireframe overlay lines** (`ta:border_line`, `ta:border_line_flat`, `ta:border_line_vertical`) using custom material `ta_border_line_overlay` (`DisableDepthTest`, `DisableDepthWrite`, `DisableCulling`, `depthFunc: "Always"`) and a solid 4×4 white texture (`textures/particle/ta_line_white.png`), visible to **all players** in the dimension via `dimension.spawnParticle`.
- Replaced temporary 10-second per-player highlight with **persistent menu toggles** (global `Area Lines: ON/OFF` in the main menu and per-area `Enable/Disable White Lines` in Area Details), keeping zero idle intervals when disabled.

### Added
- **Hide Menu & Inspect Lines** button during area creation (`preview.btn.hide_menu` / `shift.btn.hide_menu`) so players can close the UI, walk around, and inspect the white wireframe lines before confirming. Reopening the Atlas or `/ta:atlas` resumes directly at the active Preview screen.
- **Shift Selection** sub-menu (`runShiftSelectionFlow`) with `North / South / East / West` chunk nudging, step cycling (`1 / 2 / 4` chunks), recenter on player, reset offset, and live wireframe updates.
- Deterministic pure geometry helpers `shiftChunkBounds()` and `generateWireframeSegments()` in `core/geometry.js`.

### Added (v1.0.0 baseline)
- Project scaffolding for Minecraft: Bedrock Edition **26.70** / BDS **1.26.70.3** (`packs/BP/manifest.json`, `packs/RP/manifest.json`, `package.json`, `LICENSE`, `.gitignore`).
- Deep code and architecture analysis of 6 CurseForge 26.70 minimap reference addons (`docs/MINIMAP_REFERENCE_ANALYSIS.md`).
- Transparent achievement compatibility and BDS compliance guide (`docs/ACHIEVEMENTS_MCPE_242529.md`).
- Automated validation, pixel-art asset generation, and `.mcaddon` packaging scripts (`scripts/validate_addon.mjs`, `scripts/generate_assets.py`, `scripts/build_mcaddon.mjs`).
- Deterministic pixel-art PNG assets (`packs/BP/pack_icon.png`, `packs/RP/pack_icon.png`, `packs/RP/textures/items/control_atlas.png`).
- *(Planned for v1.0.0)* Decoupled modular runtime with async bounded Pub/Sub bus (`core/pubsub.js`), sharded World DynamicProperty state store (`core/state_store.js`), pure chunk geometry/RAM estimator (`core/geometry.js`), exclusive `/tickingarea` command adapter & drift reconciler (`engine/ticking_adapter.js`), and Galaxy A03s quota guard + Admin RBAC (`engine/quota_guard.js`).
- *(Planned for v1.0.0)* Cooperative `system.runJob` 13×13 interactive map renderer (`visual/map_renderer.js`), 26.70 block palette (`visual/block_palette.js`), and zero-entity per-player particle demarcation (`visual/demarcation.js`).
- *(Planned for v1.0.0)* Craftable survival trigger item (`ta:control_atlas`), cheats-off `/ta:atlas` custom command, player preview-before-confirm UI (`ui/player_ui.js`), Admin-only server RAM oversight panel (`ui/admin_ui.js`), and full `pt_BR` + `en_US` localization.

## [1.0.0] - Unreleased

- Target initial stable release for Minecraft: Bedrock Edition 26.70 (BDS 1.26.70.3).

[Unreleased]: https://github.com/Bruno0103/bedrock-tickingarea-atlas/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/Bruno0103/bedrock-tickingarea-atlas/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Bruno0103/bedrock-tickingarea-atlas/releases/tag/v1.0.0
