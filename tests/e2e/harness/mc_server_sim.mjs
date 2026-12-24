/**
 * Faithful `@minecraft/server` 2.3.0+ Simulator Facade.
 *
 * Exports ONLY authentic Bedrock Script API symbols (zero test-helper leakage)
 * and delegates dynamically to `globalThis.__E2E_BDS_SIM__`.
 *
 * Deliberately ABSENT (removed in 2.0.0 or forbidden):
 * - `Dimension.prototype.runCommandAsync`
 * - `Player.prototype.runCommandAsync`
 * - `Player.prototype.isOp`
 * - `world.beforeEvents.worldInitialize` / `world.afterEvents.worldInitialize`
 * - `world.tickingAreaManager`
 */
import {
  getActiveSimulation,
  PlayerPermissionLevel,
  CommandPermissionLevel,
  CustomCommandStatus,
  CustomCommandParamType,
  CustomCommandSource,
  MolangVariableMap,
  ItemStack,
  CommandResult,
  Block,
  Dimension,
  Player,
  Entity,
  Container,
  EntityInventoryComponent,
  CommandError,
  LocationInUnloadedChunkError,
  LocationOutOfWorldBoundariesError,
  ArgumentOutOfBoundsError,
  PropertyOutOfBoundsError,
  InvalidEntityError,
  EngineError,
  renderRawMessage,
} from "./sim_controller.mjs";

function makeSignalFacade(getter) {
  return Object.freeze({
    subscribe(callback) {
      return getter(getActiveSimulation()).subscribe(callback);
    },
    unsubscribe(callback) {
      return getter(getActiveSimulation()).unsubscribe(callback);
    },
  });
}

export const world = Object.freeze({
  afterEvents: Object.freeze({
    worldLoad: makeSignalFacade((s) => s.worldAfterEvents.worldLoad),
    itemUse: makeSignalFacade((s) => s.worldAfterEvents.itemUse),
    playerSpawn: makeSignalFacade((s) => s.worldAfterEvents.playerSpawn),
    playerLeave: makeSignalFacade((s) => s.worldAfterEvents.playerLeave),
    chatSend: makeSignalFacade((s) => s.worldAfterEvents.chatSend),
  }),

  beforeEvents: Object.freeze({
    itemUse: makeSignalFacade((s) => s.worldBeforeEvents.itemUse),
    chatSend: makeSignalFacade((s) => s.worldBeforeEvents.chatSend),
    playerLeave: makeSignalFacade((s) => s.worldBeforeEvents.playerLeave),
  }),

  getDimension(dimensionId) {
    return getActiveSimulation()._getDimension(dimensionId);
  },

  getAllPlayers() {
    const sim = getActiveSimulation();
    sim._assertNotEarlyExecution("world.getAllPlayers");
    return Array.from(sim._players.values()).filter((p) => p.isValid);
  },

  getPlayers(options = undefined) {
    const sim = getActiveSimulation();
    sim._assertNotEarlyExecution("world.getPlayers");
    let list = Array.from(sim._players.values()).filter((p) => p.isValid);
    if (!options) return list;
    if (options.name !== undefined) {
      list = list.filter((p) => p.name === options.name);
    }
    if (Array.isArray(options.tags)) {
      list = list.filter((p) => options.tags.every((t) => p.hasTag(t)));
    }
    if (Array.isArray(options.excludeTags)) {
      list = list.filter((p) => options.excludeTags.every((t) => !p.hasTag(t)));
    }
    if (options.location && Number.isFinite(options.maxDistance)) {
      const maxSq = options.maxDistance * options.maxDistance;
      list = list.filter((p) => {
        const dx = p._location.x - options.location.x;
        const dy = p._location.y - options.location.y;
        const dz = p._location.z - options.location.z;
        return dx * dx + dy * dy + dz * dz <= maxSq;
      });
    }
    return list;
  },

  sendMessage(message) {
    const sim = getActiveSimulation();
    sim._assertUnrestricted("world.sendMessage");
    const entry = {
      tick: sim.currentTick,
      raw: message,
      text: renderRawMessage(message),
    };
    sim.broadcastMessages.push(entry);
    for (const p of sim._players.values()) {
      if (p.isValid) p.messages.push({ ...entry });
    }
  },

  getDynamicProperty(identifier) {
    return getActiveSimulation()._getDynamicProperty(identifier);
  },

  setDynamicProperty(identifier, value) {
    return getActiveSimulation()._setDynamicProperty(identifier, value);
  },

  setDynamicProperties(values) {
    return getActiveSimulation()._setDynamicProperties(values);
  },

  getDynamicPropertyIds() {
    return getActiveSimulation()._getDynamicPropertyIds();
  },

  getDynamicPropertyTotalByteCount() {
    return getActiveSimulation()._getDynamicPropertyTotalByteCount();
  },

  clearDynamicProperties() {
    return getActiveSimulation()._clearDynamicProperties();
  },
});

export const system = Object.freeze({
  get currentTick() {
    return getActiveSimulation().currentTick;
  },

  beforeEvents: Object.freeze({
    startup: makeSignalFacade((s) => s.systemBeforeEvents.startup),
    shutdown: makeSignalFacade((s) => s.systemBeforeEvents.shutdown),
    watchdogTerminate: makeSignalFacade((s) => s.systemBeforeEvents.watchdogTerminate),
  }),

  run(callback) {
    return getActiveSimulation()._scheduleRun(callback);
  },

  runTimeout(callback, tickDelay = 1) {
    return getActiveSimulation()._scheduleTimeout(callback, tickDelay);
  },

  runInterval(callback, tickInterval = 1) {
    return getActiveSimulation()._scheduleInterval(callback, tickInterval);
  },

  clearRun(runId) {
    return getActiveSimulation()._clearRun(runId);
  },

  waitTicks(ticks) {
    return getActiveSimulation()._waitTicks(ticks);
  },

  runJob(generator) {
    return getActiveSimulation()._runJob(generator);
  },

  clearJob(jobId) {
    return getActiveSimulation()._clearJob(jobId);
  },
});

export {
  PlayerPermissionLevel,
  CommandPermissionLevel,
  CustomCommandStatus,
  CustomCommandParamType,
  CustomCommandSource,
  MolangVariableMap,
  ItemStack,
  CommandResult,
  Block,
  Dimension,
  Player,
  Entity,
  Container,
  EntityInventoryComponent,
  CommandError,
  LocationInUnloadedChunkError,
  LocationOutOfWorldBoundariesError,
  ArgumentOutOfBoundsError,
  PropertyOutOfBoundsError,
  InvalidEntityError,
  EngineError,
};
