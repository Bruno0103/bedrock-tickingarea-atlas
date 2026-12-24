# Achievements Compatibility & `MCPE-242529` Transparency Notice

> **Target Platform**: Minecraft: Bedrock Edition **26.70** / Bedrock Dedicated Server **1.26.70.3**
> **Applies To**: **Bedrock TickingArea Atlas** (`packs/BP` + `packs/RP`)

---

## 1. Executive Summary

### English
Starting in **Minecraft: Bedrock Edition 26.50+** (and continuing in **26.70** / BDS **1.26.70.3**), Mojang intentionally disables Xbox/Microsoft achievements on any world or server running an **external (non-Marketplace) Behavior Pack**, even when `"product_type": "addon"` is declared in `manifest.json`, zero experimental toggles are enabled, and `allow-cheats=false` is configured.

- **Tracked Mojira Reference**: **`MCPE-242529`**. Mojang classified the pre-26.50 external `"product_type": "addon"` achievement-preservation behavior as unsupported/unintended and restricted achievement-preserving Behavior Packs exclusively to officially signed Marketplace Add-Ons.
- **Why we still declare `"product_type": "addon"`**: In official Bedrock documentation (`PackManifest.md`), `"product_type": "addon"` remains a valid, supported `metadata` field indicating that the pack is designed to be added to players' worlds without breaking gameplay. Keeping it has zero downside and ensures immediate readiness if Mojang introduces a supported external-pack achievement path in the future.
- **No false promises**: Unlike addons that still advertise "100% Achievement Friendly" on 26.50+ without disclosure, **Bedrock TickingArea Atlas** explicitly informs server owners of `MCPE-242529` *before* installation while still adhering to every survival-safe, zero-beta, cheats-off standard.

### Resumo em Português (PT-BR)
> **Aviso Transparente (`MCPE-242529`)**: Desde o **Minecraft Bedrock 26.50+** (incluindo a versão **26.70** / BDS **1.26.70.3**), a Mojang passou a desativar conquistas do Xbox/Microsoft em qualquer mundo ou servidor que utilize um **Behavior Pack externo (fora do Marketplace)**, mesmo com `"product_type": "addon"` nos manifests, sem experimentos e com `allow-cheats=false`.
>
> Mesmo diante dessa política da engine, o **Bedrock TickingArea Atlas** segue **100% dos padrões oficiais de sobrevivência e longevidade**: **zero Beta APIs**, **zero experimentos**, **zero cheats ligados (`allow-cheats=false`)**, `"product_type": "addon"` preservado nos manifests e compatibilidade máxima com atualizações futuras. **Sempre faça backup do seu mundo antes de ativar qualquer Behavior Pack externo.**

---

## 2. Standards & Cheats-Off Compliance Checklist

Every requirement below is enforced architecturally, with all manifest, dependency, prerelease, capability, banned-API, and UI-override invariants verified automatically by `scripts/validate_addon.mjs`:

| Requirement | Status | Technical Enforcement & Verification |
|---|---|---|
| **Zero Beta APIs** | **Enforced** | Uses exclusively stable `@minecraft/server` `"2.3.0"` and `@minecraft/server-ui` `"2.0.0"`. Automated validator (`scripts/validate_addon.mjs`) rejects any `-beta`, `-alpha`, or `-rc` manifest dependency version, any `-beta` token anywhere under `packs/`, and any `-alpha`/`-rc` prerelease token across pack text files. |
| **Zero Experimental Toggles** | **Enforced** | All world experiments (`Beta APIs`, `Upcoming Creator Features`, `Holiday Creator Features`, etc.) remain **OFF**. |
| **Cheats-Off (`allow-cheats=false`) BDS Operation** | **Enforced** | All `/tickingarea` executions run via synchronous `Dimension.runCommand("tickingarea ...")` (no leading `/`), which uses **Server** command origin rather than player chat origin and operates normally when `allow-cheats=false`. |
| **Cheats-Off Custom Slash Command** | **Enforced** | The `/ta:atlas` custom command registered via `CustomCommandRegistry` (`@minecraft/server` `2.1.0+`) explicitly sets `cheatsRequired: false` (never relying on the `true` default). |
| **Pure Survival Crafting** | **Enforced** | The `ta:control_atlas` control item is craftable in Survival mode (Compass + Redstone + Paper) with zero `/give` commands required. |
| **Official Add-On Manifest Metadata** | **Enforced** | `format_version: 2`, `min_engine_version: [1, 26, 70]`, `"metadata": { "authors": ["Bruno0103"], "license": "MIT", "product_type": "addon", "url": "https://github.com/Bruno0103/bedrock-tickingarea-atlas" }`, immutable BP `header.uuid`, and zero `capabilities` (no `script_eval`, no `pbr` — enforced by `manifest-metadata` and `manifest-capabilities` checks in `scripts/validate_addon.mjs`). |
| **Zero JSON UI Overrides** | **Enforced** | Never overrides `RP/ui/hud_screen.json` or `RP/ui/server_form.json` — zero conflicts with Vibrant Visuals, Marketplace UI packs, or Bedrock updates. |
| **Exclusive Vanilla `/tickingarea` Engine** | **Enforced** | Zero fake chunk-loader entities, zero armor stands, zero bots, zero command blocks, and zero transient `world.tickingAreaManager` calls. |

---

## 3. Practical Guidance for BDS `1.26.70.3` Server Administrators

### 3.1 Recommended `server.properties` Baseline
Keep survival integrity intact while setting sensible engine-level ceilings above the addon's Galaxy A03s quotas:

```properties
# Keep cheats disabled so survival players cannot run vanilla cheat commands
allow-cheats=false

# BDS 1.26.x native ticking area ceilings
# (Bedrock TickingArea Atlas enforces tighter Galaxy A03s defaults inside these limits:
#  maxGlobalAreas=6, maxGlobalChunks=32, maxAreasPerPlayer=2, maxChunksPerPlayer=12)
persistent-ticking-area-max-count=10
persistent-ticking-area-max-chunks=100
transient-ticking-area-max-chunks=300
```

### 3.2 Granting Admin Panel Access Without Enabling Cheats
Non-admin players never see the Admin Panel button and are blocked server-side by `engine/quota_guard.js` on every admin Pub/Sub topic. You can grant Admin Panel access cleanly while keeping `allow-cheats=false`:

1. **Primary Method — BDS `permissions.json`**:
   Assign `"permission": "operator"` to trusted administrator XUIDs in your BDS `permissions.json`:
   ```json
   [
     {
       "permission": "operator",
       "xuid": "YOUR_ADMIN_XUID_HERE"
     }
   ]
   ```
   The addon detects operators via the stable 2.1.0+ Script API properties `player.playerPermissionLevel === PlayerPermissionLevel.Operator` and `player.commandPermissionLevel >= CommandPermissionLevel.GameDirectors` (never using the removed 1.x `player.isOp()` method).
2. **Optional Console Fallback — Admin Tag**:
   From the BDS server console (which always has server origin even when `allow-cheats=false`), you may grant or revoke access via:
   ```text
   tag <playerName> add ta_admin
   tag <playerName> remove ta_admin
   ```

### 3.3 Pre-Install Backup & Post-Install Smoke Test
1. **Back Up First**: Always copy `worlds/<world-name>/` before activating *any* external Behavior Pack on a survival world where players care about Xbox achievements. On Bedrock `26.50+`, once a world loads with an external Behavior Pack, Bedrock permanently records the world's achievement-eligibility flag in `level.dat`.
2. **Live Smoke Test**: After installing both BP and RP on BDS `1.26.70.3` with `allow-cheats=false`:
   - Join as a survival player, craft (or receive) `ta:control_atlas`, and open the Atlas menu (or run `/ta:atlas`).
   - Preview a `1×1` chunk area, confirm the particle demarcation appears, and confirm creation.
   - Verify via BDS server console (`tickingarea list all-dimensions`) that the area is registered cleanly, then remove it through the Atlas UI and confirm it disappears from `tickingarea list all-dimensions`.

### 3.4 Why Pure Resource Packs Cannot Manage `/tickingarea`
Pure Resource Packs (client-side textures, sounds, or UI) do not disable achievements on Bedrock `26.50+`, because they cannot execute server-side gameplay logic. However, managing persistent chunk loading via `/tickingarea`, storing per-player ownership/quotas, and rendering server-side terrain state inherently require a **Behavior Pack** running the stable Bedrock Script API on the server.
