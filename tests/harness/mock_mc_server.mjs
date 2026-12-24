/**
 * Deterministic `@minecraft/server` 2.3.0 Unit Test Simulator.
 * Faithfully models Bedrock 26.70 synchronous `/tickingarea`, Dynamic Properties
 * (exact 32,767-byte UTF-8 ceiling), virtual tick clock, Permission enums (including
 * PlayerPermissionLevel.Custom === 3), and intentionally omits removed 1.x APIs.
 */

export const MAX_DYNAMIC_PROPERTY_STRING_BYTES = 32767;
export const BEDROCK_MAX_GLOBAL_AREAS = 10;
export const BEDROCK_MAX_RECT_CHUNKS = 100;
export const BEDROCK_MIN_CIRCLE_RADIUS = 0;
export const BEDROCK_MAX_CIRCLE_RADIUS = 4;
export const WORLD_COORD_LIMIT = 30000000;

export const PlayerPermissionLevel = Object.freeze({
  Visitor: 0,
  Member: 1,
  Operator: 2,
  Custom: 3,
});

export const CommandPermissionLevel = Object.freeze({
  Any: 0,
  GameDirectors: 1,
  Admin: 2,
  Host: 3,
  Owner: 4,
});

export const CustomCommandStatus = Object.freeze({
  Success: 0,
  Failure: 1,
});

export const CustomCommandParamType = Object.freeze({
  Boolean: 0,
  Enum: 1,
  Float: 2,
  Integer: 3,
  Location: 4,
  String: 5,
  PlayerSelector: 6,
  EntitySelector: 7,
  BlockType: 8,
  ItemType: 9,
});

export class CommandError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = "CommandError";
  }
}

export class MolangVariableMap {
  constructor() {
    /** @type {Map<string, unknown>} */
    this._vars = new Map();
  }

  _assertFinite(v, label) {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new RangeError(`MolangVariableMap ${label} must be a finite number`);
    }
  }

  setFloat(name, value) {
    this._assertFinite(value, "value");
    this._vars.set(String(name), value);
  }

  setColorRGB(name, rgb) {
    if (!rgb || typeof rgb !== "object") {
      throw new TypeError("setColorRGB requires { red, green, blue }");
    }
    this._assertFinite(rgb.red, "red");
    this._assertFinite(rgb.green, "green");
    this._assertFinite(rgb.blue, "blue");
    this._vars.set(String(name), { red: rgb.red, green: rgb.green, blue: rgb.blue });
  }

  setColorRGBA(name, rgba) {
    if (!rgba || typeof rgba !== "object") {
      throw new TypeError("setColorRGBA requires { red, green, blue, alpha }");
    }
    this._assertFinite(rgba.red, "red");
    this._assertFinite(rgba.green, "green");
    this._assertFinite(rgba.blue, "blue");
    this._assertFinite(rgba.alpha, "alpha");
    this._vars.set(String(name), {
      red: rgba.red,
      green: rgba.green,
      blue: rgba.blue,
      alpha: rgba.alpha,
    });
  }

  setVector3(name, vec) {
    if (!vec || typeof vec !== "object") {
      throw new TypeError("setVector3 requires { x, y, z }");
    }
    this._assertFinite(vec.x, "x");
    this._assertFinite(vec.y, "y");
    this._assertFinite(vec.z, "z");
    this._vars.set(String(name), { x: vec.x, y: vec.y, z: vec.z });
  }

  setSpeedAndDirection(name, speed, dir) {
    this._assertFinite(speed, "speed");
    if (!dir || typeof dir !== "object") {
      throw new TypeError("setSpeedAndDirection requires direction { x, y, z }");
    }
    this._assertFinite(dir.x, "dir.x");
    this._assertFinite(dir.y, "dir.y");
    this._assertFinite(dir.z, "dir.z");
    this._vars.set(String(name), {
      speed,
      direction: { x: dir.x, y: dir.y, z: dir.z },
    });
  }

  get(name) {
    return this._vars.get(String(name));
  }

  entries() {
    return this._vars.entries();
  }

  toObject() {
    return Object.fromEntries(this._vars.entries());
  }
}

function createEventSignal() {
  /** @type {Set<Function>} */
  const listeners = new Set();
  return {
    subscribe(fn) {
      if (typeof fn !== "function") {
        throw new TypeError("Event subscriber must be a function");
      }
      listeners.add(fn);
      return fn;
    },
    unsubscribe(fn) {
      listeners.delete(fn);
    },
    emit(arg) {
      for (const fn of [...listeners]) {
        fn(arg);
      }
    },
    clear() {
      listeners.clear();
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

const DIMENSION_ALIASES = Object.freeze({
  overworld: "minecraft:overworld",
  "minecraft:overworld": "minecraft:overworld",
  nether: "minecraft:nether",
  "minecraft:nether": "minecraft:nether",
  the_end: "minecraft:the_end",
  "minecraft:the_end": "minecraft:the_end",
});

const DIMENSION_HEIGHT_RANGES = Object.freeze({
  "minecraft:overworld": Object.freeze({ min: -64, max: 320 }),
  "minecraft:nether": Object.freeze({ min: 0, max: 128 }),
  "minecraft:the_end": Object.freeze({ min: 0, max: 256 }),
});

const STRICT_INT_RE = /^-?\d+$/;
const VALID_ENGINE_NAME_RE = /^[A-Za-z0-9_.-]+$/;

function parseStrictInt(token, label) {
  if (typeof token !== "string" || !STRICT_INT_RE.test(token)) {
    throw new CommandError(`Invalid integer ${label}: "${token}"`);
  }
  const n = Number(token);
  if (!Number.isSafeInteger(n)) {
    throw new CommandError(`Out-of-range integer ${label}: "${token}"`);
  }
  return n === 0 ? 0 : n;
}

const mockState = {
  currentTick: 0,
  nextRunId: 1,
  nextJobId: 1,
  nextPlayerSeq: 1,
  nextAutoAreaSeq: 1,
  jobStepsPerTick: 64,
  /** @type {Map<string, string | number | boolean | {x:number,y:number,z:number}>} */
  dpStore: new Map(),
  /** @type {Map<string, Map<string, object>>} */
  tickingAreas: new Map(),
  /** @type {Map<string, object>} */
  players: new Map(),
  /** @type {Array<{ tick: number, dimensionId: string, command: string }>} */
  commandLog: [],
  /** @type {Array<{ tick: number, dimensionId: string, playerId: string | null, effectName: string, location: object, molangVars: object | null }>} */
  particles: [],
  /** @type {Set<string>} */
  unloadedChunks: new Set(),
  /** @type {Array<string>} */
  worldMessages: [],
  /** @type {Map<number, { id: number, type: 'timeout'|'interval', fn: Function, dueTick: number, interval: number, active: boolean }>} */
  timers: new Map(),
  /** @type {Map<number, { id: number, gen: Generator, active: boolean }>} */
  jobs: new Map(),
  /** @type {((dimensionId: string, command: string) => ({ successCount: number } | undefined)) | null} */
  commandInterceptor: null,
  /** @type {((dimensionId: string, x: number, y: number, z: number) => string) | null} */
  terrainResolver: null,
  throwOnEmptyList: false,
};

function initTickingAreaMaps() {
  mockState.tickingAreas = new Map([
    ["minecraft:overworld", new Map()],
    ["minecraft:nether", new Map()],
    ["minecraft:the_end", new Map()],
  ]);
}

function getTotalEngineAreaCount() {
  let total = 0;
  for (const dimMap of mockState.tickingAreas.values()) {
    total += dimMap.size;
  }
  return total;
}

function normalizeDimId(raw) {
  if (typeof raw !== "string") return null;
  return DIMENSION_ALIASES[raw] ?? null;
}

function executeTickingAreaCommand(dimensionId, rawCommand) {
  if (typeof rawCommand !== "string" || rawCommand.trim().length === 0) {
    throw new CommandError("Command must be a non-empty string");
  }
  if (rawCommand.trimStart().startsWith("/")) {
    throw new CommandError("Commands passed to runCommand must not start with '/'");
  }
  if (/[\x00-\x1f\x7f]/.test(rawCommand)) {
    throw new CommandError("Control characters or newlines are forbidden in commands");
  }
  if (/[;|&`]/.test(rawCommand)) {
    throw new CommandError("Disallowed command separator characters");
  }

  mockState.commandLog.push({
    tick: mockState.currentTick,
    dimensionId,
    command: rawCommand,
  });

  if (typeof mockState.commandInterceptor === "function") {
    const intercepted = mockState.commandInterceptor(dimensionId, rawCommand);
    if (intercepted !== undefined) {
      return intercepted;
    }
  }

  const tokens = rawCommand.trim().split(/\s+/);
  if (tokens[0] !== "tickingarea") {
    throw new CommandError(`Unsupported command in simulator: "${tokens[0]}"`);
  }

  const sub = tokens[1];
  const dimMap = mockState.tickingAreas.get(dimensionId);
  if (!dimMap) {
    throw new CommandError(`Unknown dimension: ${dimensionId}`);
  }

  if (sub === "add") {
    if (tokens[2] === "circle") {
      // tickingarea add circle <x> <y> <z> <radius> [name] [preload]
      if (tokens.length < 7 || tokens.length > 9) {
        throw new CommandError(`Invalid argument count for 'tickingarea add circle'`);
      }
      const x = parseStrictInt(tokens[3], "x");
      const y = parseStrictInt(tokens[4], "y");
      const z = parseStrictInt(tokens[5], "z");
      const radius = parseStrictInt(tokens[6], "radius");

      if (Math.abs(x) > WORLD_COORD_LIMIT || Math.abs(z) > WORLD_COORD_LIMIT) {
        throw new CommandError(`Coordinates (${x}, ${z}) exceed +/-${WORLD_COORD_LIMIT}`);
      }
      if (radius < BEDROCK_MIN_CIRCLE_RADIUS || radius > BEDROCK_MAX_CIRCLE_RADIUS) {
        throw new CommandError(
          `Circle radius must be an integer between ${BEDROCK_MIN_CIRCLE_RADIUS} and ${BEDROCK_MAX_CIRCLE_RADIUS}`
        );
      }

      const name = tokens[7] ?? `area_${mockState.nextAutoAreaSeq++}`;
      if (!VALID_ENGINE_NAME_RE.test(name)) {
        throw new CommandError(`Invalid ticking area name: "${name}"`);
      }

      let preload = false;
      if (tokens[8] !== undefined) {
        if (tokens[8] === "true") preload = true;
        else if (tokens[8] === "false") preload = false;
        else throw new CommandError(`Invalid preload boolean token: "${tokens[8]}"`);
      }

      if (getTotalEngineAreaCount() >= BEDROCK_MAX_GLOBAL_AREAS) {
        throw new CommandError(`Maximum number of ticking areas (${BEDROCK_MAX_GLOBAL_AREAS}) reached`);
      }

      const lower = name.toLowerCase();
      if (dimMap.has(lower)) {
        throw new CommandError(`Ticking area "${name}" already exists in ${dimensionId}`);
      }

      const centerCx = Math.floor(x / 16);
      const centerCz = Math.floor(z / 16);
      const side = 2 * radius + 1;
      const chunkCount = side * side;

      dimMap.set(lower, {
        name,
        dimensionId,
        shape: "circle",
        centerX: x,
        centerY: y,
        centerZ: z,
        radius,
        minCx: centerCx - radius,
        maxCx: centerCx + radius,
        minCz: centerCz - radius,
        maxCz: centerCz + radius,
        chunkCount,
        preload,
      });

      return { successCount: 1 };
    }

    // tickingarea add <x1> <y1> <z1> <x2> <y2> <z2> [name] [preload]
    if (tokens.length < 8 || tokens.length > 10) {
      throw new CommandError(`Invalid argument count for 'tickingarea add'`);
    }
    const x1 = parseStrictInt(tokens[2], "x1");
    const y1 = parseStrictInt(tokens[3], "y1");
    const z1 = parseStrictInt(tokens[4], "z1");
    const x2 = parseStrictInt(tokens[5], "x2");
    const y2 = parseStrictInt(tokens[6], "y2");
    const z2 = parseStrictInt(tokens[7], "z2");

    if (
      Math.abs(x1) > WORLD_COORD_LIMIT ||
      Math.abs(z1) > WORLD_COORD_LIMIT ||
      Math.abs(x2) > WORLD_COORD_LIMIT ||
      Math.abs(z2) > WORLD_COORD_LIMIT
    ) {
      throw new CommandError(`Coordinates exceed +/-${WORLD_COORD_LIMIT}`);
    }

    const minCx = Math.floor(Math.min(x1, x2) / 16);
    const maxCx = Math.floor(Math.max(x1, x2) / 16);
    const minCz = Math.floor(Math.min(z1, z2) / 16);
    const maxCz = Math.floor(Math.max(z1, z2) / 16);
    const chunkCount = (maxCx - minCx + 1) * (maxCz - minCz + 1);

    if (chunkCount > BEDROCK_MAX_RECT_CHUNKS) {
      throw new CommandError(
        `Ticking area chunk count (${chunkCount}) exceeds maximum of ${BEDROCK_MAX_RECT_CHUNKS}`
      );
    }

    const name = tokens[8] ?? `area_${mockState.nextAutoAreaSeq++}`;
    if (!VALID_ENGINE_NAME_RE.test(name)) {
      throw new CommandError(`Invalid ticking area name: "${name}"`);
    }

    let preload = false;
    if (tokens[9] !== undefined) {
      if (tokens[9] === "true") preload = true;
      else if (tokens[9] === "false") preload = false;
      else throw new CommandError(`Invalid preload boolean token: "${tokens[9]}"`);
    }

    if (getTotalEngineAreaCount() >= BEDROCK_MAX_GLOBAL_AREAS) {
      throw new CommandError(`Maximum number of ticking areas (${BEDROCK_MAX_GLOBAL_AREAS}) reached`);
    }

    const lower = name.toLowerCase();
    if (dimMap.has(lower)) {
      throw new CommandError(`Ticking area "${name}" already exists in ${dimensionId}`);
    }

    dimMap.set(lower, {
      name,
      dimensionId,
      shape: "rect",
      from: { x: x1, y: y1, z: z1 },
      to: { x: x2, y: y2, z: z2 },
      minCx,
      maxCx,
      minCz,
      maxCz,
      chunkCount,
      preload,
    });

    return { successCount: 1 };
  }

  if (sub === "remove") {
    if (tokens.length === 3) {
      const name = tokens[2];
      const lower = name.toLowerCase();
      if (!dimMap.has(lower)) {
        throw new CommandError(`No ticking area named "${name}" in ${dimensionId}`);
      }
      dimMap.delete(lower);
      return { successCount: 1 };
    }
    if (tokens.length === 5) {
      const x = parseStrictInt(tokens[2], "x");
      parseStrictInt(tokens[3], "y");
      const z = parseStrictInt(tokens[4], "z");
      const cx = Math.floor(x / 16);
      const cz = Math.floor(z / 16);
      let removed = 0;
      for (const [key, entry] of [...dimMap.entries()]) {
        if (cx >= entry.minCx && cx <= entry.maxCx && cz >= entry.minCz && cz <= entry.maxCz) {
          dimMap.delete(key);
          removed++;
        }
      }
      if (removed === 0) {
        throw new CommandError(`No ticking area covering (${x}, ${z}) in ${dimensionId}`);
      }
      return { successCount: removed };
    }
    throw new CommandError(`Invalid argument count for 'tickingarea remove'`);
  }

  if (sub === "remove_all") {
    if (tokens.length !== 2) {
      throw new CommandError(`Unexpected arguments for 'tickingarea remove_all'`);
    }
    const count = dimMap.size;
    if (count === 0) {
      throw new CommandError(`No ticking areas to remove in ${dimensionId}`);
    }
    dimMap.clear();
    return { successCount: count };
  }

  if (sub === "preload") {
    if (tokens.length < 3 || tokens.length > 4) {
      throw new CommandError(`Invalid argument count for 'tickingarea preload'`);
    }
    const name = tokens[2];
    const entry = dimMap.get(name.toLowerCase());
    if (!entry) {
      throw new CommandError(`No ticking area named "${name}" found in ${dimensionId}`);
    }
    if (tokens.length === 4) {
      if (tokens[3] === "true") entry.preload = true;
      else if (tokens[3] === "false") entry.preload = false;
      else throw new CommandError(`Invalid preload boolean token: "${tokens[3]}"`);
    }
    return { successCount: 1 };
  }

  if (sub === "list") {
    if (tokens.length === 2) {
      const count = dimMap.size;
      if (count === 0 && mockState.throwOnEmptyList) {
        throw new CommandError(`No ticking areas in ${dimensionId}`);
      }
      return { successCount: count };
    }
    if (tokens.length === 3 && tokens[2] === "all-dimensions") {
      const total = getTotalEngineAreaCount();
      if (total === 0 && mockState.throwOnEmptyList) {
        throw new CommandError("No ticking areas in any dimension");
      }
      return { successCount: total };
    }
    throw new CommandError(`Invalid syntax for 'tickingarea list'`);
  }

  throw new CommandError(`Unknown tickingarea subcommand: "${sub}"`);
}

function createDimensionObject(id) {
  const heightRange = DIMENSION_HEIGHT_RANGES[id];
  return Object.freeze({
    id,
    heightRange,
    runCommand(commandString) {
      return executeTickingAreaCommand(id, commandString);
    },
    isChunkLoaded(location) {
      if (!location || typeof location.x !== "number" || typeof location.z !== "number") {
        return false;
      }
      const cx = Math.floor(location.x / 16);
      const cz = Math.floor(location.z / 16);
      return !mockState.unloadedChunks.has(`${id}:${cx},${cz}`);
    },
    spawnParticle(effectName, location, molangVars = null) {
      mockState.particles.push({
        tick: mockState.currentTick,
        dimensionId: id,
        playerId: null,
        effectName,
        location: { x: location.x, y: location.y, z: location.z },
        molangVars: molangVars && typeof molangVars.toObject === "function" ? molangVars.toObject() : molangVars,
      });
    },
    getBlock(location) {
      const bx = Math.floor(location.x);
      const by = Math.floor(location.y);
      const bz = Math.floor(location.z);
      const typeId =
        typeof mockState.terrainResolver === "function"
          ? mockState.terrainResolver(id, bx, by, bz)
          : "minecraft:grass_block";
      return {
        typeId,
        location: { x: bx, y: by, z: bz },
        dimension: dimensions.get(id),
      };
    },
    getTopmostBlock(xz, maxY) {
      const bx = Math.floor(xz.x);
      const bz = Math.floor(xz.z);
      const by = typeof maxY === "number" ? Math.min(maxY, 64) : 64;
      const typeId =
        typeof mockState.terrainResolver === "function"
          ? mockState.terrainResolver(id, bx, by, bz)
          : "minecraft:grass_block";
      return {
        typeId,
        location: { x: bx, y: by, z: bz },
        dimension: dimensions.get(id),
      };
    },
  });
}

const dimensions = new Map([
  ["minecraft:overworld", createDimensionObject("minecraft:overworld")],
  ["minecraft:nether", createDimensionObject("minecraft:nether")],
  ["minecraft:the_end", createDimensionObject("minecraft:the_end")],
]);

const worldAfterEvents = Object.freeze({
  worldLoad: createEventSignal(),
  playerSpawn: createEventSignal(),
  playerLeave: createEventSignal(),
  itemUse: createEventSignal(),
});

const worldBeforeEvents = Object.freeze({
  playerLeave: createEventSignal(),
  itemUse: createEventSignal(),
});

export const world = Object.freeze({
  afterEvents: worldAfterEvents,
  beforeEvents: worldBeforeEvents,

  getDimension(dimensionId) {
    const normalized = normalizeDimId(dimensionId);
    if (!normalized) {
      throw new Error(`Unknown dimension: ${String(dimensionId)}`);
    }
    return dimensions.get(normalized);
  },

  getAllPlayers() {
    return [...mockState.players.values()];
  },

  getPlayers(query) {
    let list = [...mockState.players.values()];
    if (query && typeof query === "object") {
      if (typeof query.name === "string") {
        list = list.filter((p) => p.name === query.name);
      }
      if (Array.isArray(query.tags)) {
        list = list.filter((p) => query.tags.every((t) => p.hasTag(t)));
      }
    }
    return list;
  },

  sendMessage(msg) {
    mockState.worldMessages.push(String(msg));
  },

  getDynamicProperty(identifier) {
    if (typeof identifier !== "string" || identifier.length === 0) {
      throw new TypeError("Dynamic property identifier must be a non-empty string");
    }
    const val = mockState.dpStore.get(identifier);
    if (val && typeof val === "object") {
      return { x: val.x, y: val.y, z: val.z };
    }
    return val;
  },

  setDynamicProperty(identifier, value) {
    if (typeof identifier !== "string" || identifier.length === 0) {
      throw new TypeError("Dynamic property identifier must be a non-empty string");
    }
    if (value === undefined) {
      mockState.dpStore.delete(identifier);
      return;
    }
    if (typeof value === "string") {
      const bytes = Buffer.byteLength(value, "utf8");
      if (bytes > MAX_DYNAMIC_PROPERTY_STRING_BYTES) {
        throw new RangeError(
          `Dynamic property "${identifier}" string value (${bytes} bytes) exceeds maximum ${MAX_DYNAMIC_PROPERTY_STRING_BYTES} UTF-8 bytes`
        );
      }
      mockState.dpStore.set(identifier, value);
      return;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new RangeError("Dynamic property number value must be finite");
      }
      mockState.dpStore.set(identifier, value);
      return;
    }
    if (typeof value === "boolean") {
      mockState.dpStore.set(identifier, value);
      return;
    }
    if (
      typeof value === "object" &&
      value !== null &&
      typeof value.x === "number" &&
      typeof value.y === "number" &&
      typeof value.z === "number"
    ) {
      mockState.dpStore.set(identifier, { x: value.x, y: value.y, z: value.z });
      return;
    }
    throw new TypeError("Unsupported dynamic property value type");
  },

  getDynamicPropertyIds() {
    return [...mockState.dpStore.keys()];
  },

  getDynamicPropertyTotalByteCount() {
    let total = 0;
    for (const [key, val] of mockState.dpStore.entries()) {
      const keyBytes = Buffer.byteLength(key, "utf8");
      if (typeof val === "string") {
        total += keyBytes + Buffer.byteLength(val, "utf8");
      } else if (typeof val === "number") {
        total += keyBytes + 8;
      } else if (typeof val === "boolean") {
        total += keyBytes + 1;
      } else if (val && typeof val === "object") {
        total += keyBytes + 12;
      }
    }
    return total;
  },

  clearDynamicProperties() {
    mockState.dpStore.clear();
  },
});

const systemBeforeEvents = Object.freeze({
  startup: createEventSignal(),
  shutdown: createEventSignal(),
  watchdogTerminate: createEventSignal(),
});

const systemAfterEvents = Object.freeze({
  scriptEventReceive: createEventSignal(),
});

export const system = Object.freeze({
  get currentTick() {
    return mockState.currentTick;
  },

  beforeEvents: systemBeforeEvents,
  afterEvents: systemAfterEvents,

  run(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("system.run requires a callback function");
    }
    const id = mockState.nextRunId++;
    mockState.timers.set(id, {
      id,
      type: "timeout",
      fn: callback,
      dueTick: mockState.currentTick + 1,
      interval: 0,
      active: true,
    });
    return id;
  },

  runTimeout(callback, tickDelay = 1) {
    if (typeof callback !== "function") {
      throw new TypeError("system.runTimeout requires a callback function");
    }
    const delay = Math.max(1, Math.floor(Number.isFinite(tickDelay) ? tickDelay : 1));
    const id = mockState.nextRunId++;
    mockState.timers.set(id, {
      id,
      type: "timeout",
      fn: callback,
      dueTick: mockState.currentTick + delay,
      interval: 0,
      active: true,
    });
    return id;
  },

  runInterval(callback, tickInterval = 1) {
    if (typeof callback !== "function") {
      throw new TypeError("system.runInterval requires a callback function");
    }
    const interval = Math.max(1, Math.floor(Number.isFinite(tickInterval) ? tickInterval : 1));
    const id = mockState.nextRunId++;
    mockState.timers.set(id, {
      id,
      type: "interval",
      fn: callback,
      dueTick: mockState.currentTick + interval,
      interval,
      active: true,
    });
    return id;
  },

  clearRun(runId) {
    const entry = mockState.timers.get(runId);
    if (entry) {
      entry.active = false;
      mockState.timers.delete(runId);
    }
  },

  runJob(generator) {
    if (!generator || typeof generator.next !== "function") {
      throw new TypeError("system.runJob requires a generator iterator");
    }
    const id = mockState.nextJobId++;
    mockState.jobs.set(id, { id, gen: generator, active: true });
    return id;
  },

  clearJob(jobId) {
    const job = mockState.jobs.get(jobId);
    if (job) {
      job.active = false;
      mockState.jobs.delete(jobId);
    }
  },
});

// --- Deterministic Virtual Clock & Test Introspection Helpers ---

export function tick(count = 1) {
  const steps = Math.max(0, Math.floor(count));
  for (let s = 0; s < steps; s++) {
    mockState.currentTick++;
    const now = mockState.currentTick;

    // Capture due timers in FIFO registration order (newly added callbacks wait for next tick)
    const due = [];
    for (const entry of mockState.timers.values()) {
      if (entry.active && entry.dueTick <= now) {
        due.push(entry);
      }
    }

    for (const entry of due) {
      if (!entry.active) continue;
      if (entry.type === "timeout") {
        entry.active = false;
        mockState.timers.delete(entry.id);
      } else {
        entry.dueTick = now + entry.interval;
      }
      entry.fn();
    }

    // Step active runJob generators
    for (const job of [...mockState.jobs.values()]) {
      if (!job.active) continue;
      for (let step = 0; step < mockState.jobStepsPerTick; step++) {
        if (!job.active) break;
        const res = job.gen.next();
        if (res.done) {
          job.active = false;
          mockState.jobs.delete(job.id);
          break;
        }
      }
    }
  }
}

export async function tickAsync(count = 1) {
  const steps = Math.max(0, Math.floor(count));
  for (let s = 0; s < steps; s++) {
    tick(1);
    await Promise.resolve();
    await Promise.resolve();
  }
}

export function getPendingTimerCount() {
  let count = 0;
  for (const entry of mockState.timers.values()) {
    if (entry.active && entry.type === "timeout") count++;
  }
  return count;
}

export function getActiveIntervalCount() {
  let count = 0;
  for (const entry of mockState.timers.values()) {
    if (entry.active && entry.type === "interval") count++;
  }
  return count;
}

export function getActiveJobCount() {
  return mockState.jobs.size;
}

export function createMockPlayer(overrides = {}) {
  const seq = mockState.nextPlayerSeq++;
  const id = typeof overrides.id === "string" ? overrides.id : `player_${seq}`;
  const name = typeof overrides.name === "string" ? overrides.name : `Player${seq}`;
  const dimId =
    typeof overrides.dimensionId === "string"
      ? normalizeDimId(overrides.dimensionId) ?? "minecraft:overworld"
      : "minecraft:overworld";
  const dimension = overrides.dimension ?? world.getDimension(dimId);
  const tagSet = new Set(Array.isArray(overrides.tags) ? overrides.tags : []);
  const messages = [];
  const hud = { actionBar: [], titles: [], subtitles: [] };
  const particles = [];

  const player = {
    id,
    name,
    location: overrides.location ? { ...overrides.location } : { x: 0, y: 64, z: 0 },
    dimension,
    playerPermissionLevel:
      overrides.playerPermissionLevel !== undefined
        ? overrides.playerPermissionLevel
        : PlayerPermissionLevel.Member,
    commandPermissionLevel:
      overrides.commandPermissionLevel !== undefined
        ? overrides.commandPermissionLevel
        : CommandPermissionLevel.Any,
    isValid: overrides.isValid !== undefined ? overrides.isValid : true,
    hasTag(tag) {
      return tagSet.has(tag);
    },
    addTag(tag) {
      if (tagSet.has(tag)) return false;
      tagSet.add(tag);
      return true;
    },
    removeTag(tag) {
      return tagSet.delete(tag);
    },
    getTags() {
      return [...tagSet];
    },
    sendMessage(msg) {
      messages.push(String(msg));
    },
    onScreenDisplay: {
      setActionBar(text) {
        hud.actionBar.push(String(text));
      },
      setTitle(text) {
        hud.titles.push(String(text));
      },
      updateSubtitle(text) {
        hud.subtitles.push(String(text));
      },
    },
    spawnParticle(effectName, location, molangVars = null) {
      const rec = {
        tick: mockState.currentTick,
        dimensionId: player.dimension.id,
        playerId: player.id,
        effectName,
        location: { x: location.x, y: location.y, z: location.z },
        molangVars: molangVars && typeof molangVars.toObject === "function" ? molangVars.toObject() : molangVars,
      };
      particles.push(rec);
      mockState.particles.push(rec);
    },
    __messages: messages,
    __hud: hud,
    __particles: particles,
  };

  if (overrides.register !== false) {
    mockState.players.set(id, player);
  }
  return player;
}

export function removeMockPlayer(playerId, emitLeave = false) {
  const player = mockState.players.get(playerId);
  if (!player) return false;
  if (emitLeave) {
    worldBeforeEvents.playerLeave.emit({ player });
  }
  player.isValid = false;
  mockState.players.delete(playerId);
  if (emitLeave) {
    worldAfterEvents.playerLeave.emit({ playerId, playerName: player.name });
  }
  return true;
}

export function getCommandLog() {
  return mockState.commandLog.map((e) => ({ ...e }));
}

export function clearCommandLog() {
  mockState.commandLog.length = 0;
}

export function setCommandInterceptor(fn) {
  mockState.commandInterceptor = typeof fn === "function" ? fn : null;
}

export function setThrowOnEmptyList(flag) {
  mockState.throwOnEmptyList = Boolean(flag);
}

export function setChunkUnloaded(dimensionId, cx, cz, unloaded = true) {
  const norm = normalizeDimId(dimensionId) ?? dimensionId;
  const key = `${norm}:${cx},${cz}`;
  if (unloaded) mockState.unloadedChunks.add(key);
  else mockState.unloadedChunks.delete(key);
}

export function setTerrainResolver(fn) {
  mockState.terrainResolver = typeof fn === "function" ? fn : null;
}

export function getSpawnedParticles() {
  return mockState.particles.map((p) => ({ ...p }));
}

export function injectEngineTickingArea(dimensionId, entry) {
  const norm = normalizeDimId(dimensionId);
  if (!norm) throw new Error(`Unknown dimension: ${dimensionId}`);
  const dimMap = mockState.tickingAreas.get(norm);
  const name = entry.name ?? `ext_${mockState.nextAutoAreaSeq++}`;
  dimMap.set(name.toLowerCase(), {
    shape: "rect",
    minCx: 0,
    maxCx: 0,
    minCz: 0,
    maxCz: 0,
    chunkCount: 1,
    preload: false,
    ...entry,
    name,
    dimensionId: norm,
  });
}

export function deleteEngineTickingArea(dimensionId, name) {
  const norm = normalizeDimId(dimensionId);
  if (!norm) return false;
  return mockState.tickingAreas.get(norm).delete(String(name).toLowerCase());
}

export function listEngineTickingAreas(dimensionId) {
  if (dimensionId !== undefined) {
    const norm = normalizeDimId(dimensionId);
    if (!norm) return [];
    return [...mockState.tickingAreas.get(norm).values()].map((e) => ({ ...e }));
  }
  const all = [];
  for (const dimMap of mockState.tickingAreas.values()) {
    for (const entry of dimMap.values()) {
      all.push({ ...entry });
    }
  }
  return all;
}

export function resetMockWorld() {
  mockState.currentTick = 0;
  mockState.nextRunId = 1;
  mockState.nextJobId = 1;
  mockState.nextPlayerSeq = 1;
  mockState.nextAutoAreaSeq = 1;
  mockState.dpStore.clear();
  initTickingAreaMaps();
  mockState.players.clear();
  mockState.commandLog.length = 0;
  mockState.particles.length = 0;
  mockState.unloadedChunks.clear();
  mockState.worldMessages.length = 0;
  mockState.timers.clear();
  mockState.jobs.clear();
  mockState.commandInterceptor = null;
  mockState.terrainResolver = null;
  mockState.throwOnEmptyList = false;

  worldAfterEvents.worldLoad.clear();
  worldAfterEvents.playerSpawn.clear();
  worldAfterEvents.playerLeave.clear();
  worldAfterEvents.itemUse.clear();
  worldBeforeEvents.playerLeave.clear();
  worldBeforeEvents.itemUse.clear();
  systemBeforeEvents.startup.clear();
  systemBeforeEvents.shutdown.clear();
  systemBeforeEvents.watchdogTerminate.clear();
  systemAfterEvents.scriptEventReceive.clear();
}

// Initialize maps on first import
initTickingAreaMaps();
