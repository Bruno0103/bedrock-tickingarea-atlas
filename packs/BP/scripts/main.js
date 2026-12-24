/**
 * @file main.js
 * Thin composition root for Bedrock TickingArea Atlas (Bedrock 26.70 / BDS 1.26.70.3).
 * Zero business logic: wires lifecycle events, `/ta:atlas` custom command (cheats-off),
 * `ta:control_atlas` survival item trigger, starter item grant, and Pub/Sub modules.
 */

import {
  world,
  system,
  ItemStack,
  CommandPermissionLevel,
  CustomCommandStatus,
  MolangVariableMap,
} from "@minecraft/server";

import { createLogger } from "./modules/core/logger.js";
import { createPubSub, TOPICS } from "./modules/core/pubsub.js";
import { createStateStore } from "./modules/core/state_store.js";
import { createQuotaGuard } from "./modules/engine/quota_guard.js";
import { createTickingAdapter } from "./modules/engine/ticking_adapter.js";
import { createBlockPalette } from "./modules/visual/block_palette.js";
import { createDemarcation } from "./modules/visual/demarcation.js";
import { createMapRenderer } from "./modules/visual/map_renderer.js";
import { createI18n } from "./modules/ui/i18n.js";
import { createPlayerUi } from "./modules/ui/player_ui.js";
import { createAdminUi } from "./modules/ui/admin_ui.js";

const TRIGGER_ITEM_ID = "ta:control_atlas";
const STARTER_DP_KEY = "ta:v1:starter_given";

const logger = createLogger({
  maxEntries: 200,
  minLevel: "info",
  getCurrentTick: () => system.currentTick ?? 0,
});

const pubsub = createPubSub({
  maxQueueSize: 256,
  maxEventsPerTick: 32,
  registerCanonical: true,
  scheduleTick: (fn) => system.run(fn),
  cancelTick: (id) => system.clearRun(id),
  getCurrentTick: () => system.currentTick ?? 0,
  logger,
});

const stateStore = createStateStore({
  world,
  pubsub,
  logger,
  getCurrentTick: () => system.currentTick ?? 0,
});

const quotaGuard = createQuotaGuard({
  stateStore,
  pubsub,
  logger,
});

const tickingAdapter = createTickingAdapter({
  world,
  stateStore,
  quotaGuard,
  pubsub,
  logger,
});

const blockPalette = createBlockPalette();

const demarcation = createDemarcation({
  world,
  system,
  stateStore,
  pubsub,
  logger,
  MolangVariableMap,
});

const mapRenderer = createMapRenderer({
  world,
  system,
  stateStore,
  blockPalette,
  pubsub,
  logger,
});

const i18n = createI18n(stateStore);

const playerUi = createPlayerUi({
  world,
  system,
  stateStore,
  quotaGuard,
  tickingAdapter,
  mapRenderer,
  demarcation,
  pubsub,
  i18n,
  logger,
});

const adminUi = createAdminUi({
  system,
  stateStore,
  quotaGuard,
  mapRenderer,
  demarcation,
  pubsub,
  i18n,
  logger,
  playerUi,
});
playerUi.setAdminUi(adminUi);

function grantStarterItemIfEligible(player) {
  try {
    const policy = stateStore.getPolicy();
    if (!policy.grantStarterItem) return;
    if (!player || player.isValid === false) return;

    const already = typeof player.getDynamicProperty === "function" ? player.getDynamicProperty(STARTER_DP_KEY) : false;
    if (already === true) return;

    const inv = player.getComponent?.("minecraft:inventory")?.container;
    if (!inv) return;

    // Avoid duplicating if player already crafted or holds one
    for (let i = 0; i < inv.size; i++) {
      const it = inv.getItem(i);
      if (it && it.typeId === TRIGGER_ITEM_ID) {
        player.setDynamicProperty?.(STARTER_DP_KEY, true);
        return;
      }
    }

    const stack = new ItemStack(TRIGGER_ITEM_ID, 1);
    const leftover = inv.addItem(stack);
    if (!leftover) {
      player.setDynamicProperty?.(STARTER_DP_KEY, true);
      player.sendMessage?.(i18n.t("msg.starter_received", {}, playerUi.getPlayerLanguage(player.id)));
    }
  } catch (err) {
    logger.warn("main", "Starter item grant skipped", { error: String(err?.message ?? err) });
  }
}

// 1. Register cheats-off custom command during restricted startup phase
system.beforeEvents.startup.subscribe((ev) => {
  try {
    const reg = ev?.customCommandRegistry;
    if (!reg || typeof reg.registerCommand !== "function") return;
    reg.registerCommand(
      {
        name: "ta:atlas",
        description: "ta.command.atlas.description",
        permissionLevel: CommandPermissionLevel.Any,
        cheatsRequired: false,
      },
      (origin) => {
        const entity = origin?.sourceEntity;
        if (!entity || entity.typeId !== "minecraft:player") {
          return {
            status: CustomCommandStatus.Failure,
            message: "This command must be run by a player.",
          };
        }
        // Defer privileged UI execution out of restricted command context
        system.run(() => {
          pubsub.publish(
            TOPICS.UI_MENU_OPEN_REQUESTED,
            { playerId: entity.id, player: entity, trigger: "command" },
            { source: "main" }
          );
        });
        return { status: CustomCommandStatus.Success };
      }
    );
  } catch (err) {
    logger.error("main", "Failed to register /ta:atlas command", {
      error: String(err?.message ?? err),
    });
  }
});

// 2. Hydrate persisted state & run non-destructive startup reconciliation on worldLoad
world.afterEvents.worldLoad.subscribe(() => {
  const hydrated = stateStore.hydrate();
  logger.info("main", "TickingArea Atlas hydrated", hydrated);
  pubsub.publish(
    TOPICS.SYSTEM_LIFECYCLE_READY,
    { hydrated, tick: system.currentTick ?? 0 },
    { source: "main" }
  );
  pubsub.publish(
    TOPICS.ADMIN_RECONCILE_REQUESTED,
    { systemInternal: true },
    { source: "system" }
  );
});

// 3. Survival item trigger
world.afterEvents.itemUse.subscribe((ev) => {
  const item = ev?.itemStack;
  const player = ev?.source;
  if (!item || item.typeId !== TRIGGER_ITEM_ID || !player) return;
  pubsub.publish(
    TOPICS.UI_MENU_OPEN_REQUESTED,
    { playerId: player.id, player, trigger: "item" },
    { source: "main" }
  );
});

// 4. First-join starter item & player lifecycle
world.afterEvents.playerSpawn.subscribe((ev) => {
  const player = ev?.player;
  if (!player) return;
  if (ev.initialSpawn) {
    grantStarterItemIfEligible(player);
    pubsub.publish(
      TOPICS.SYSTEM_PLAYER_JOINED,
      { playerId: player.id, playerName: player.name, initialSpawn: true, player },
      { source: "main" }
    );
  }
});

world.afterEvents.playerLeave.subscribe((ev) => {
  const playerId = ev?.playerId;
  if (!playerId) return;
  pubsub.publish(
    TOPICS.SYSTEM_PLAYER_LEFT,
    { playerId, playerName: ev?.playerName ?? "" },
    { source: "main" }
  );
});

// 5. Clean shutdown disposal
system.beforeEvents.shutdown.subscribe(() => {
  pubsub.publish(
    TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN,
    { reason: "server_shutdown", tick: system.currentTick ?? 0 },
    { source: "main" }
  );
  pubsub.flushTick(64);
  adminUi.dispose();
  playerUi.dispose();
  mapRenderer.dispose();
  demarcation.dispose();
  tickingAdapter.dispose();
  quotaGuard.dispose();
  stateStore.dispose();
  pubsub.clear();
});
