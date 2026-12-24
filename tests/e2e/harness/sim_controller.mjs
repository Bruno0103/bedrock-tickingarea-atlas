/**
 * Central E2E Bedrock Dedicated Server 1.26.70.3 Simulation Controller.
 *
 * Manages:
 * - World lifecycle: early_execution -> startup -> worldLoad -> unrestricted (+ restricted inside beforeEvents & CustomCommand callbacks)
 * - LevelDB persistent storage (TickingAreaEngine + World Dynamic Properties) surviving `restartServer()`
 * - Transitive ESM fresh-boot isolation via `?boot=<seq>` query strings
 * - Deterministic tick engine (`run`, `runTimeout`, `runInterval`, `runJob` with yield budget & watchdog, `waitTicks`)
 * - Dimensions (Overworld -64..320, Nether 0..128 with solid Y=127 bedrock roof, End 0..256 with void gaps)
 * - Players (permissions, inventory with cloned ItemStacks, tags, per-player spawnParticle, onScreenDisplay, messages)
 * - Scripted & dynamic UI form responder engine (FIFO queue, dynamic callback, UserBusy injection, deferred forms, error injection)
 * - Full telemetry & leak inspection APIs for opaque-box assertions
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import {
  TickingAreaEngine,
  CommandError,
  CommandResult,
  normalizeDimensionId,
  blockToChunk,
  MAX_WORLD_COORD,
} from "./tickingarea_engine.mjs";

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HARNESS_DIR, "..", "..", "..");
export const DEFAULT_ADDON_ENTRY_URL = pathToFileURL(
  path.join(REPO_ROOT, "packs", "BP", "scripts", "main.js")
).href;

export const MAX_DYNAMIC_PROPERTY_UTF8_BYTES = 32_767;

// ============================================================================
// Authentic Bedrock 2.3.0+ Enums & Error Classes
// ============================================================================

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
  Integer: 1,
  Float: 2,
  String: 3,
  EntitySelector: 4,
  PlayerSelector: 5,
  Location: 6,
  BlockType: 7,
  ItemType: 8,
  Enum: 9,
});

export const CustomCommandSource = Object.freeze({
  Server: "Server",
  Entity: "Entity",
  Block: "Block",
  NPCDialogue: "NPCDialogue",
});

export const FormCancelationReason = Object.freeze({
  UserBusy: "UserBusy",
  UserClosed: "UserClosed",
});

export class LocationInUnloadedChunkError extends Error {
  constructor(message = "Location is in an unloaded chunk") {
    super(message);
    this.name = "LocationInUnloadedChunkError";
  }
}

export class LocationOutOfWorldBoundariesError extends Error {
  constructor(message = "Location is out of world boundaries") {
    super(message);
    this.name = "LocationOutOfWorldBoundariesError";
  }
}

export class ArgumentOutOfBoundsError extends Error {
  constructor(message = "Argument is out of bounds") {
    super(message);
    this.name = "ArgumentOutOfBoundsError";
  }
}

export class PropertyOutOfBoundsError extends ArgumentOutOfBoundsError {
  constructor(message = "Property value is out of bounds") {
    super(message);
    this.name = "PropertyOutOfBoundsError";
  }
}

export class InvalidEntityError extends Error {
  constructor(message = "Entity is no longer valid") {
    super(message);
    this.name = "InvalidEntityError";
  }
}

export class EngineError extends Error {
  constructor(message = "Script engine execution error") {
    super(message);
    this.name = "EngineError";
  }
}

export { CommandError, CommandResult };

// ============================================================================
// RawMessage Renderer
// ============================================================================

/**
 * Flattens Bedrock `string | RawMessage` to a plain string preserving `§` formatting codes.
 * @param {string | object | null | undefined} value
 * @param {Map<string, string>} [langMap]
 * @returns {string}
 */
export function renderRawMessage(value, langMap = null) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    if (Array.isArray(value.rawtext)) {
      return value.rawtext.map((part) => renderRawMessage(part, langMap)).join("");
    }
    if (typeof value.text === "string") {
      return value.text;
    }
    if (typeof value.translate === "string") {
      let template = langMap?.get(value.translate) ?? value.translate;
      const withArgs = Array.isArray(value.with)
        ? value.with.map((w) => renderRawMessage(w, langMap))
        : value.with && Array.isArray(value.with.rawtext)
          ? value.with.rawtext.map((w) => renderRawMessage(w, langMap))
          : [];
      if (withArgs.length > 0) {
        let idx = 0;
        template = template.replace(/%(\d+)|%s/g, (m, num) => {
          if (num !== undefined) {
            const pos = Number(num) - 1;
            return pos >= 0 && pos < withArgs.length ? withArgs[pos] : m;
          }
          return idx < withArgs.length ? withArgs[idx++] : m;
        });
      }
      return template;
    }
  }
  return String(value);
}

// ============================================================================
// Bedrock Data Classes: MolangVariableMap, ItemStack, Block, Container, Entity
// ============================================================================

export class MolangVariableMap {
  constructor() {
    /** @type {Map<string, any>} */
    this._vars = new Map();
  }

  setColorRGB(variableName, color) {
    if (typeof variableName !== "string" || !variableName) {
      throw new TypeError("Molang variableName must be a non-empty string");
    }
    if (
      !color ||
      !Number.isFinite(color.red) ||
      !Number.isFinite(color.green) ||
      !Number.isFinite(color.blue)
    ) {
      throw new TypeError("setColorRGB expects finite { red, green, blue }");
    }
    this._vars.set(variableName, {
      kind: "colorRGB",
      red: Number(color.red),
      green: Number(color.green),
      blue: Number(color.blue),
    });
  }

  setColorRGBA(variableName, color) {
    if (typeof variableName !== "string" || !variableName) {
      throw new TypeError("Molang variableName must be a non-empty string");
    }
    if (
      !color ||
      !Number.isFinite(color.red) ||
      !Number.isFinite(color.green) ||
      !Number.isFinite(color.blue) ||
      !Number.isFinite(color.alpha)
    ) {
      throw new TypeError("setColorRGBA expects finite { red, green, blue, alpha }");
    }
    this._vars.set(variableName, {
      kind: "colorRGBA",
      red: Number(color.red),
      green: Number(color.green),
      blue: Number(color.blue),
      alpha: Number(color.alpha),
    });
  }

  setFloat(variableName, number) {
    if (typeof variableName !== "string" || !variableName) {
      throw new TypeError("Molang variableName must be a non-empty string");
    }
    if (!Number.isFinite(number)) {
      throw new TypeError("setFloat expects a finite number");
    }
    this._vars.set(variableName, { kind: "float", value: Number(number) });
  }

  setVector3(variableName, vector) {
    if (typeof variableName !== "string" || !variableName) {
      throw new TypeError("Molang variableName must be a non-empty string");
    }
    if (
      !vector ||
      !Number.isFinite(vector.x) ||
      !Number.isFinite(vector.y) ||
      !Number.isFinite(vector.z)
    ) {
      throw new TypeError("setVector3 expects finite { x, y, z }");
    }
    this._vars.set(variableName, {
      kind: "vector3",
      x: Number(vector.x),
      y: Number(vector.y),
      z: Number(vector.z),
    });
  }

  setSpeedAndDirection(variableName, speed, direction) {
    if (typeof variableName !== "string" || !variableName) {
      throw new TypeError("Molang variableName must be a non-empty string");
    }
    if (
      !Number.isFinite(speed) ||
      !direction ||
      !Number.isFinite(direction.x) ||
      !Number.isFinite(direction.y) ||
      !Number.isFinite(direction.z)
    ) {
      throw new TypeError("setSpeedAndDirection expects finite speed and direction");
    }
    this._vars.set(variableName, {
      kind: "speedAndDirection",
      speed: Number(speed),
      direction: { x: Number(direction.x), y: Number(direction.y), z: Number(direction.z) },
    });
  }

  _snapshot() {
    const out = {};
    for (const [k, v] of this._vars.entries()) {
      out[k] = typeof v === "object" && v !== null ? { ...v } : v;
    }
    return out;
  }
}

function validateDynamicPropertyValue(id, value) {
  if (typeof id !== "string" || id.length === 0) {
    throw new TypeError("Dynamic property identifier must be a non-empty string");
  }
  if (value === undefined) return { kind: "delete" };
  if (typeof value === "string") {
    const byteLen = Buffer.byteLength(value, "utf8");
    if (byteLen > MAX_DYNAMIC_PROPERTY_UTF8_BYTES) {
      throw new PropertyOutOfBoundsError(
        `Dynamic property "${id}" string exceeds ${MAX_DYNAMIC_PROPERTY_UTF8_BYTES} UTF-8 bytes (got ${byteLen})`
      );
    }
    return { kind: "string", value };
  }
  if (typeof value === "boolean") {
    return { kind: "boolean", value };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ArgumentOutOfBoundsError(`Dynamic property "${id}" number must be finite`);
    }
    return { kind: "number", value };
  }
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    typeof value.z === "number" &&
    Object.keys(value).every((k) => k === "x" || k === "y" || k === "z")
  ) {
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.z)) {
      throw new ArgumentOutOfBoundsError(`Dynamic property "${id}" Vector3 components must be finite`);
    }
    return { kind: "vector3", value: { x: value.x, y: value.y, z: value.z } };
  }
  throw new TypeError(`Unsupported dynamic property value type for "${id}"`);
}

function computeDynamicPropertyEntryBytes(key, val) {
  const keyBytes = Buffer.byteLength(key, "utf8");
  if (typeof val === "string") return keyBytes + Buffer.byteLength(val, "utf8");
  if (typeof val === "boolean") return keyBytes + 1;
  if (typeof val === "number") return keyBytes + 8;
  if (typeof val === "object" && val !== null) return keyBytes + 12;
  return keyBytes;
}

export class ItemStack {
  constructor(typeId, amount = 1) {
    if (typeof typeId !== "string" || !typeId) {
      throw new TypeError("ItemStack typeId must be a non-empty string");
    }
    if (!Number.isInteger(amount) || amount < 1 || amount > 255) {
      throw new ArgumentOutOfBoundsError(`Invalid ItemStack amount: ${amount}`);
    }
    this.typeId = typeId;
    this.maxAmount = typeId === "ta:control_atlas" ? 1 : 64;
    this.amount = Math.min(amount, this.maxAmount);
    this.nameTag = undefined;
    this._lore = [];
    /** @type {Map<string, any>} */
    this._dp = new Map();
  }

  getLore() {
    return [...this._lore];
  }

  setLore(loreList = []) {
    if (!Array.isArray(loreList)) throw new TypeError("setLore expects string[]");
    this._lore = loreList.map((s) => String(s));
  }

  getDynamicProperty(id) {
    const val = this._dp.get(id);
    return val && typeof val === "object" ? { ...val } : val;
  }

  setDynamicProperty(id, value) {
    const parsed = validateDynamicPropertyValue(id, value);
    if (parsed.kind === "delete") this._dp.delete(id);
    else this._dp.set(id, parsed.value);
  }

  getDynamicPropertyIds() {
    return Array.from(this._dp.keys());
  }

  clearDynamicProperties() {
    this._dp.clear();
  }

  clone() {
    const copy = new ItemStack(this.typeId, this.amount);
    copy.maxAmount = this.maxAmount;
    copy.nameTag = this.nameTag;
    copy._lore = [...this._lore];
    for (const [k, v] of this._dp.entries()) {
      copy._dp.set(k, v && typeof v === "object" ? { ...v } : v);
    }
    return copy;
  }
}

export class Block {
  constructor(typeId, location, dimension) {
    this.typeId = typeId;
    this.location = Object.freeze({
      x: Math.floor(location.x),
      y: Math.floor(location.y),
      z: Math.floor(location.z),
    });
    this.dimension = dimension;
    this.isAir = typeId === "minecraft:air" || typeId === "minecraft:cave_air";
    this.isLiquid =
      typeId === "minecraft:water" ||
      typeId === "minecraft:flowing_water" ||
      typeId === "minecraft:lava" ||
      typeId === "minecraft:flowing_lava";
    Object.freeze(this);
  }
}

export class Container {
  constructor(sim, size = 36) {
    this._sim = sim;
    this.size = size;
    /** @type {Array<ItemStack | undefined>} */
    this._slots = new Array(size).fill(undefined);
  }

  get emptySlotsCount() {
    let count = 0;
    for (let i = 0; i < this.size; i++) {
      if (this._slots[i] === undefined) count++;
    }
    return count;
  }

  getItem(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.size) {
      throw new ArgumentOutOfBoundsError(`Slot ${slot} out of bounds [0..${this.size - 1}]`);
    }
    const item = this._slots[slot];
    return item ? item.clone() : undefined;
  }

  setItem(slot, itemStack) {
    this._sim._assertUnrestricted("Container.setItem");
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.size) {
      throw new ArgumentOutOfBoundsError(`Slot ${slot} out of bounds [0..${this.size - 1}]`);
    }
    if (itemStack === undefined || itemStack === null) {
      this._slots[slot] = undefined;
      return;
    }
    if (!(itemStack instanceof ItemStack)) {
      throw new TypeError("setItem expects an ItemStack or undefined");
    }
    this._slots[slot] = itemStack.clone();
  }

  addItem(itemStack) {
    this._sim._assertUnrestricted("Container.addItem");
    if (!(itemStack instanceof ItemStack)) {
      throw new TypeError("addItem expects an ItemStack");
    }
    let remaining = itemStack.amount;
    // 1. Merge into existing compatible stacks
    for (let i = 0; i < this.size && remaining > 0; i++) {
      const existing = this._slots[i];
      if (
        existing &&
        existing.typeId === itemStack.typeId &&
        existing.nameTag === itemStack.nameTag &&
        existing.amount < existing.maxAmount
      ) {
        const space = existing.maxAmount - existing.amount;
        const move = Math.min(space, remaining);
        existing.amount += move;
        remaining -= move;
      }
    }
    // 2. Fill empty slots
    for (let i = 0; i < this.size && remaining > 0; i++) {
      if (this._slots[i] === undefined) {
        const move = Math.min(itemStack.maxAmount, remaining);
        const placed = itemStack.clone();
        placed.amount = move;
        this._slots[i] = placed;
        remaining -= move;
      }
    }
    if (remaining > 0) {
      const leftover = itemStack.clone();
      leftover.amount = remaining;
      return leftover;
    }
    return undefined;
  }

  clearAll() {
    this._sim._assertUnrestricted("Container.clearAll");
    this._slots.fill(undefined);
  }

  swapItems(slot, otherSlot, otherContainer) {
    this._sim._assertUnrestricted("Container.swapItems");
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.size) {
      throw new ArgumentOutOfBoundsError(`Slot ${slot} out of bounds`);
    }
    if (!Number.isInteger(otherSlot) || otherSlot < 0 || otherSlot >= otherContainer.size) {
      throw new ArgumentOutOfBoundsError(`Other slot ${otherSlot} out of bounds`);
    }
    const tmp = this._slots[slot];
    this._slots[slot] = otherContainer._slots[otherSlot];
    otherContainer._slots[otherSlot] = tmp;
  }
}

export class EntityInventoryComponent {
  constructor(container) {
    this.typeId = "minecraft:inventory";
    this.container = container;
  }
}

export class Entity {
  constructor(sim, opts) {
    this._sim = sim;
    this.id = opts.id;
    this.typeId = opts.typeId ?? "minecraft:entity";
    this._dimensionId = normalizeDimensionId(opts.dimensionId ?? "minecraft:overworld");
    this._location = {
      x: opts.location?.x ?? 0,
      y: opts.location?.y ?? 64,
      z: opts.location?.z ?? 0,
    };
    this._valid = true;
    /** @type {Set<string>} */
    this._tags = new Set(opts.tags ?? []);
  }

  get isValid() {
    return this._valid;
  }

  get dimension() {
    this._assertValid();
    return this._sim._dimensions.get(this._dimensionId);
  }

  get location() {
    this._assertValid();
    return { x: this._location.x, y: this._location.y, z: this._location.z };
  }

  _assertValid() {
    if (!this._valid) {
      throw new InvalidEntityError(`Entity "${this.id}" is no longer valid`);
    }
  }

  hasTag(tag) {
    this._assertValid();
    return this._tags.has(String(tag));
  }

  addTag(tag) {
    this._assertValid();
    this._sim._assertUnrestricted("Entity.addTag");
    const s = String(tag);
    if (s.length >= 256) {
      throw new ArgumentOutOfBoundsError(`Tag length ${s.length} exceeds 255 characters`);
    }
    if (this._tags.has(s)) return false;
    this._tags.add(s);
    return true;
  }

  removeTag(tag) {
    this._assertValid();
    this._sim._assertUnrestricted("Entity.removeTag");
    return this._tags.delete(String(tag));
  }

  getTags() {
    this._assertValid();
    return Array.from(this._tags);
  }

  teleport(location, options = {}) {
    this._assertValid();
    this._sim._assertUnrestricted("Entity.teleport");
    if (options?.dimension) {
      const targetDim =
        typeof options.dimension === "string"
          ? normalizeDimensionId(options.dimension)
          : normalizeDimensionId(options.dimension.id);
      if (!targetDim) throw new EngineError("Invalid target dimension for teleport");
      this._dimensionId = targetDim;
    }
    this._location = {
      x: Number(location.x),
      y: Number(location.y),
      z: Number(location.z),
    };
  }
}

export class Player extends Entity {
  constructor(sim, opts) {
    super(sim, { ...opts, typeId: "minecraft:player" });
    this.name = opts.name ?? opts.id;
    this.playerPermissionLevel = opts.playerPermissionLevel ?? PlayerPermissionLevel.Member;
    this.commandPermissionLevel = opts.commandPermissionLevel ?? CommandPermissionLevel.Any;
    this._inventory = new Container(sim, 36);
    this._rotation = { x: 0, y: 0 };
    /** @type {Array<{ tick: number, raw: any, text: string }>} */
    this.messages = [];
    /** @type {Array<{ tick: number, raw: any, text: string }>} */
    this.actionBarLog = [];
    /** @type {Array<{ tick: number, raw: any, text: string, options?: object }>} */
    this.titleLog = [];
    /** @type {Array<{ tick: number, raw: any, text: string }>} */
    this.subtitleLog = [];

    this.onScreenDisplay = {
      setActionBar: (text) => {
        this._assertValid();
        this._sim._assertUnrestricted("ScreenDisplay.setActionBar");
        this.actionBarLog.push({
          tick: this._sim.currentTick,
          raw: text,
          text: renderRawMessage(text),
        });
      },
      setTitle: (title, options) => {
        this._assertValid();
        this._sim._assertUnrestricted("ScreenDisplay.setTitle");
        this.titleLog.push({
          tick: this._sim.currentTick,
          raw: title,
          text: renderRawMessage(title),
          options: options ? { ...options } : undefined,
        });
      },
      updateSubtitle: (subtitle) => {
        this._assertValid();
        this._sim._assertUnrestricted("ScreenDisplay.updateSubtitle");
        this.subtitleLog.push({
          tick: this._sim.currentTick,
          raw: subtitle,
          text: renderRawMessage(subtitle),
        });
      },
    };

    // Per-player spawnParticle is toggleable via sim.config.enablePlayerSpawnParticle
    if (sim.config.enablePlayerSpawnParticle) {
      this.spawnParticle = (effectName, location, molangVariables) => {
        this._assertValid();
        this._sim._assertUnrestricted("Player.spawnParticle");
        return this._sim._recordParticle({
          scope: "player",
          targetPlayerId: this.id,
          dimensionId: this._dimensionId,
          effectName,
          location,
          molangVariables,
        });
      };
    }
  }

  // Deliberately NO isOp() and NO runCommandAsync()!

  sendMessage(message) {
    this._assertValid();
    this._sim._assertUnrestricted("Player.sendMessage");
    this.messages.push({
      tick: this._sim.currentTick,
      raw: message,
      text: renderRawMessage(message),
    });
  }

  runCommand(commandString) {
    this._assertValid();
    this._sim._assertUnrestricted("Player.runCommand");
    return this._sim._executeDimensionCommand(this._dimensionId, commandString, {
      source: `player:${this.id}`,
      originLocation: { ...this._location },
    });
  }

  getComponent(componentId) {
    this._assertValid();
    if (componentId === "minecraft:inventory" || componentId === "inventory") {
      return new EntityInventoryComponent(this._inventory);
    }
    return undefined;
  }

  getRotation() {
    this._assertValid();
    return { ...this._rotation };
  }

  getViewDirection() {
    this._assertValid();
    const yawRad = (this._rotation.y * Math.PI) / 180;
    const pitchRad = (this._rotation.x * Math.PI) / 180;
    return {
      x: -Math.sin(yawRad) * Math.cos(pitchRad),
      y: -Math.sin(pitchRad),
      z: Math.cos(yawRad) * Math.cos(pitchRad),
    };
  }
}

// ============================================================================
// Deterministic Terrain Generation (Overworld, Nether Y=127 Roof, End Void)
// ============================================================================

const DIMENSION_HEIGHT_RANGES = Object.freeze({
  "minecraft:overworld": Object.freeze({ min: -64, max: 320 }),
  "minecraft:nether": Object.freeze({ min: 0, max: 128 }),
  "minecraft:the_end": Object.freeze({ min: 0, max: 256 }),
});

function deterministicHash2D(x, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) % 1000;
}

function defaultColumnTop(dimensionId, x, z, maxY) {
  const cx = blockToChunk(x);
  const cz = blockToChunk(z);
  const h = deterministicHash2D(cx, cz);

  if (dimensionId === "minecraft:nether") {
    // Authentic Bedrock Nether: SOLID minecraft:bedrock ceiling at Y=127!
    if (maxY >= 127) {
      return { typeId: "minecraft:bedrock", y: 127 };
    }
    // Below ceiling (minHeight <= 120): varied authentic Nether terrain
    const palette = [
      { typeId: "minecraft:netherrack", y: 64 },
      { typeId: "minecraft:lava", y: 31 },
      { typeId: "minecraft:crimson_nylium", y: 72 },
      { typeId: "minecraft:warped_nylium", y: 68 },
      { typeId: "minecraft:soul_sand", y: 40 },
      { typeId: "minecraft:basalt", y: 58 },
      { typeId: "minecraft:blackstone", y: 52 },
      { typeId: "minecraft:nether_quartz_ore", y: 60 },
    ];
    const pick = palette[h % palette.length];
    if (pick.y <= maxY) return pick;
    return { typeId: "minecraft:netherrack", y: Math.max(1, maxY) };
  }

  if (dimensionId === "minecraft:the_end") {
    // Central island within radius ~6 chunks of (0,0) + occasional outer islands; void elsewhere!
    const distSq = cx * cx + cz * cz;
    if (distSq <= 16) {
      const isPillar = distSq >= 4 && distSq <= 9 && h % 5 === 0;
      const top = isPillar
        ? { typeId: "minecraft:obsidian", y: 80 }
        : { typeId: "minecraft:end_stone", y: 60 };
      return top.y <= maxY ? top : { typeId: "minecraft:end_stone", y: maxY };
    }
    if (h % 7 === 0) {
      return { typeId: "minecraft:end_stone", y: Math.min(58, maxY) };
    }
    // Void gap!
    return undefined;
  }

  // Overworld: varied 26.70 biomes including water, grass, sand, stone, pale_oak, snow, birch, copper
  const overworldPalette = [
    { typeId: "minecraft:grass_block", y: 66 },
    { typeId: "minecraft:water", y: 62 },
    { typeId: "minecraft:sand", y: 64 },
    { typeId: "minecraft:stone", y: 78 },
    { typeId: "minecraft:oak_leaves", y: 72 },
    { typeId: "minecraft:snow", y: 84 },
    { typeId: "minecraft:pale_oak_leaves", y: 74 },
    { typeId: "minecraft:deepslate", y: 70 },
    { typeId: "minecraft:terracotta", y: 75 },
    { typeId: "minecraft:birch_leaves", y: 71 },
  ];
  const pick = overworldPalette[h % overworldPalette.length];
  if (pick.y <= maxY) return pick;
  return { typeId: "minecraft:stone", y: Math.max(-64, maxY) };
}

export class Dimension {
  constructor(sim, id) {
    this._sim = sim;
    this.id = id;
    this.heightRange = DIMENSION_HEIGHT_RANGES[id];
  }

  // Deliberately NO runCommandAsync()!

  runCommand(commandString) {
    this._sim._assertUnrestricted("Dimension.runCommand");
    return this._sim._executeDimensionCommand(this.id, commandString, {
      source: "dimension",
      originLocation: null,
    });
  }

  isChunkLoaded(location) {
    if (!location || !Number.isFinite(location.x) || !Number.isFinite(location.z)) {
      throw new TypeError("isChunkLoaded expects a Vector3 with finite x, z");
    }
    return this._sim._isChunkLoaded(this.id, blockToChunk(location.x), blockToChunk(location.z));
  }

  getTopmostBlock(locationXZ, minHeight = undefined) {
    if (!locationXZ || !Number.isFinite(locationXZ.x) || !Number.isFinite(locationXZ.z)) {
      throw new TypeError("getTopmostBlock expects { x, z } with finite coordinates");
    }
    const bx = Math.floor(locationXZ.x);
    const bz = Math.floor(locationXZ.z);
    const cx = blockToChunk(bx);
    const cz = blockToChunk(bz);

    this._sim.blockQueryLog.push({
      tick: this._sim.currentTick,
      method: "getTopmostBlock",
      dimensionId: this.id,
      x: bx,
      z: bz,
      cx,
      cz,
      minHeight,
    });

    if (minHeight !== undefined) {
      if (!Number.isFinite(minHeight) || minHeight < this.heightRange.min || minHeight >= this.heightRange.max) {
        throw new LocationOutOfWorldBoundariesError(
          `minHeight ${minHeight} out of bounds [${this.heightRange.min}..${this.heightRange.max - 1}] for ${this.id}`
        );
      }
    }

    if (!this._sim._isChunkLoaded(this.id, cx, cz)) {
      throw new LocationInUnloadedChunkError(
        `Chunk (${cx}, ${cz}) in ${this.id} is not loaded`
      );
    }

    const startY = minHeight !== undefined ? Math.floor(minHeight) : this.heightRange.max - 1;
    const top = this._sim._resolveColumnTop(this.id, bx, bz, startY);
    if (!top) return undefined;
    return new Block(top.typeId, { x: bx, y: top.y, z: bz }, this);
  }

  getBlock(location) {
    if (
      !location ||
      !Number.isFinite(location.x) ||
      !Number.isFinite(location.y) ||
      !Number.isFinite(location.z)
    ) {
      throw new TypeError("getBlock expects Vector3 with finite x, y, z");
    }
    const bx = Math.floor(location.x);
    const by = Math.floor(location.y);
    const bz = Math.floor(location.z);
    const cx = blockToChunk(bx);
    const cz = blockToChunk(bz);

    this._sim.blockQueryLog.push({
      tick: this._sim.currentTick,
      method: "getBlock",
      dimensionId: this.id,
      x: bx,
      y: by,
      z: bz,
      cx,
      cz,
    });

    if (by < this.heightRange.min || by >= this.heightRange.max) {
      throw new LocationOutOfWorldBoundariesError(
        `Y=${by} out of bounds [${this.heightRange.min}..${this.heightRange.max - 1}] for ${this.id}`
      );
    }
    if (!this._sim._isChunkLoaded(this.id, cx, cz)) {
      throw new LocationInUnloadedChunkError(`Chunk (${cx}, ${cz}) in ${this.id} is not loaded`);
    }

    const override = this._sim._blockOverrides.get(`${this.id}::${bx}::${by}::${bz}`);
    if (override) {
      return new Block(override, { x: bx, y: by, z: bz }, this);
    }

    if (this.id === "minecraft:nether" && by === 127) {
      return new Block("minecraft:bedrock", { x: bx, y: by, z: bz }, this);
    }

    const maxScanY =
      this.id === "minecraft:nether" && by < 127 ? 126 : this.heightRange.max - 1;
    const top = this._sim._resolveColumnTop(this.id, bx, bz, maxScanY);
    if (!top || by > top.y) {
      return new Block("minecraft:air", { x: bx, y: by, z: bz }, this);
    }
    if (by === top.y) {
      return new Block(top.typeId, { x: bx, y: by, z: bz }, this);
    }
    const fill =
      this.id === "minecraft:nether"
        ? "minecraft:netherrack"
        : this.id === "minecraft:the_end"
          ? "minecraft:end_stone"
          : "minecraft:stone";
    return new Block(fill, { x: bx, y: by, z: bz }, this);
  }

  spawnParticle(effectName, location, molangVariables) {
    this._sim._assertUnrestricted("Dimension.spawnParticle");
    return this._sim._recordParticle({
      scope: "dimension",
      targetPlayerId: null,
      dimensionId: this.id,
      effectName,
      location,
      molangVariables,
    });
  }

  spawnEntity(identifier, location) {
    this._sim._assertUnrestricted("Dimension.spawnEntity");
    const entity = new Entity(this._sim, {
      id: `entity_${++this._sim._entitySeq}`,
      typeId: String(identifier),
      dimensionId: this.id,
      location,
    });
    this._sim.entitySpawnLog.push({
      tick: this._sim.currentTick,
      dimensionId: this.id,
      identifier: String(identifier),
      location: { x: location.x, y: location.y, z: location.z },
    });
    this._sim._entities.set(entity.id, entity);
    return entity;
  }

  getEntities(options = {}) {
    const out = [];
    for (const e of this._sim._entities.values()) {
      if (!e.isValid || e._dimensionId !== this.id) continue;
      if (options?.type && e.typeId !== options.type) continue;
      out.push(e);
    }
    return out;
  }
}

// ============================================================================
// Event Signal Helper
// ============================================================================

class EventSignal {
  constructor() {
    /** @type {Set<Function>} */
    this._listeners = new Set();
  }

  subscribe(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("Event subscribe callback must be a function");
    }
    this._listeners.add(callback);
    return callback;
  }

  unsubscribe(callback) {
    this._listeners.delete(callback);
  }

  _clear() {
    this._listeners.clear();
  }

  get _size() {
    return this._listeners.size;
  }

  _emit(eventArg) {
    for (const cb of Array.from(this._listeners)) {
      cb(eventArg);
    }
  }
}

// ============================================================================
// Central E2EBdsSimulation Controller
// ============================================================================

export class E2EBdsSimulation {
  /**
   * @param {object} [options]
   */
  constructor(options = {}) {
    this.config = {
      allowCheats: options.allowCheats ?? false,
      simulationDistanceChunks: options.simulationDistanceChunks ?? 4,
      enablePlayerSpawnParticle: options.enablePlayerSpawnParticle ?? true,
      strictCustomCommandRestrictedMode: options.strictCustomCommandRestrictedMode ?? true,
      jobYieldBudgetPerTick: options.jobYieldBudgetPerTick ?? 1,
      jobMaxStepMs: options.jobMaxStepMs ?? 2000,
      jobMaxTotalYields: options.jobMaxTotalYields ?? 10000,
      throwOnUnhandledForm: options.throwOnUnhandledForm ?? false,
      persistentTickingAreaMaxCount: options.persistentTickingAreaMaxCount ?? 10,
      persistentTickingAreaMaxChunks: options.persistentTickingAreaMaxChunks ?? 100,
      circleRadiusMin: options.circleRadiusMin ?? 0,
      circleRadiusMax: options.circleRadiusMax ?? 4,
      throwOnEmptyList: options.throwOnEmptyList ?? true,
    };

    // Persistent LevelDB state (survives restartServer!)
    this.tickingEngine = new TickingAreaEngine({
      persistentTickingAreaMaxCount: this.config.persistentTickingAreaMaxCount,
      persistentTickingAreaMaxChunks: this.config.persistentTickingAreaMaxChunks,
      circleRadiusMin: this.config.circleRadiusMin,
      circleRadiusMax: this.config.circleRadiusMax,
      throwOnEmptyList: this.config.throwOnEmptyList,
    });
    /** @type {Map<string, any>} */
    this._dynamicProperties = new Map();

    // Terrain overrides (world chunks persist across restart)
    /** @type {Map<string, boolean>} */
    this._chunkOverrides = new Map();
    /** @type {Map<string, { typeId: string, y: number } | undefined>} */
    this._columnOverrides = new Map();
    /** @type {Map<string, string>} */
    this._blockOverrides = new Map();

    // Fault injection queues (for Tier 2 error recovery tests)
    this._injectedCommandErrors = [];
    this._injectedParticleErrors = [];
    this._failCustomParticleEffect = null;
    this._formErrorQueue = new Map();

    this._initRuntimeState();
  }

  _initRuntimeState() {
    this.currentTick = 0;
    this.executionMode = "unrestricted"; // "early_execution" | "restricted" | "unrestricted"
    this._startupActive = false;
    this._bootedEntryUrl = null;
    this._runtimeGen = (this._runtimeGen ?? 0) + 1;

    // Dimensions
    this._dimensions = new Map([
      ["minecraft:overworld", new Dimension(this, "minecraft:overworld")],
      ["minecraft:nether", new Dimension(this, "minecraft:nether")],
      ["minecraft:the_end", new Dimension(this, "minecraft:the_end")],
    ]);

    // Entities & players
    this._entitySeq = 0;
    /** @type {Map<string, Entity>} */
    this._entities = new Map();
    /** @type {Map<string, Player>} */
    this._players = new Map();

    // Signals
    this.worldAfterEvents = {
      worldLoad: new EventSignal(),
      itemUse: new EventSignal(),
      playerSpawn: new EventSignal(),
      playerLeave: new EventSignal(),
      chatSend: new EventSignal(),
    };
    this.worldBeforeEvents = {
      itemUse: new EventSignal(),
      chatSend: new EventSignal(),
      playerLeave: new EventSignal(),
    };
    this.systemBeforeEvents = {
      startup: new EventSignal(),
      shutdown: new EventSignal(),
      watchdogTerminate: new EventSignal(),
    };

    // Registries populated during startup
    /** @type {Map<string, { def: object, callback: Function }>} */
    this._customCommands = new Map();
    /** @type {Map<string, string[]>} */
    this._customCommandEnums = new Map();
    /** @type {Map<string, object>} */
    this._itemCustomComponents = new Map();
    /** @type {Map<string, object>} */
    this._blockCustomComponents = new Map();

    // Timers & Jobs
    this._runSeq = 0;
    /** @type {Map<number, { id: number, kind: "run"|"timeout"|"interval", cb: Function, nextTick: number, interval: number }>} */
    this._timers = new Map();
    this._jobSeq = 0;
    /** @type {Map<number, { id: number, gen: Generator, yields: number }>} */
    this._jobs = new Map();
    this.jobStats = {
      jobsStarted: 0,
      jobsCompleted: 0,
      jobsCleared: 0,
      totalYields: 0,
      watchdogViolations: [],
    };
    this._waiters = [];

    // UI State
    this._formSeq = 0;
    /** @type {Map<string, { snapshot: object, resolve: Function, reject: Function }>} */
    this.activeForms = new Map();
    /** @type {Set<string>} */
    this.busyPlayers = new Set();
    /** @type {Map<string, number>} */
    this._busyOnceCounts = new Map();
    /** @type {Map<string, Array<any>>} */
    this._formQueues = new Map();
    /** @type {Map<string, Function>} */
    this._formResponders = new Map();
    /** @type {Array<object>} */
    this.formHistory = [];

    // Telemetry logs
    this.broadcastMessages = [];
    this.particleLog = [];
    this.entitySpawnLog = [];
    this.blockQueryLog = [];
    this._tickCallbackExecutions = [];
    this._idleWorkBaseline = 0;
  }

  // --------------------------------------------------------------------------
  // Privilege Enforcement
  // --------------------------------------------------------------------------

  _assertNotEarlyExecution(apiName) {
    if (this.executionMode === "early_execution") {
      throw new EngineError(
        `${apiName} cannot be called during early_execution (before worldLoad)`
      );
    }
  }

  _assertUnrestricted(apiName) {
    if (this.executionMode === "early_execution") {
      throw new EngineError(
        `${apiName} cannot be called during early_execution (before worldLoad)`
      );
    }
    if (this.executionMode === "restricted") {
      throw new EngineError(
        `${apiName} cannot be called in restricted execution mode (inside beforeEvents or CustomCommand callback); defer via system.run()`
      );
    }
  }

  // --------------------------------------------------------------------------
  // World Lifecycle: bootAddon, shutdown, restartServer
  // --------------------------------------------------------------------------

  /**
   * Boots the addon from `entryUrl` (default: `packs/BP/scripts/main.js`) with a fresh `?boot=N`
   * module graph, executing authentic Bedrock 26.70 lifecycle:
   *   1. Top-level ESM evaluation in `early_execution` mode
   *   2. `system.beforeEvents.startup` in `early_execution` mode (with registries open)
   *   3. Switch to `unrestricted` mode
   *   4. Fire `world.afterEvents.worldLoad`
   *   5. Advance 1 tick to drain startup `system.run()` callbacks & microtasks
   *
   * @param {string} [entryUrl]
   */
  async bootAddon(entryUrl = DEFAULT_ADDON_ENTRY_URL) {
    setActiveSimulation(this);
    this._bootedEntryUrl = entryUrl;
    globalThis.__E2E_BOOT_SEQ__ = (globalThis.__E2E_BOOT_SEQ__ ?? 0) + 1;
    const bootSeq = globalThis.__E2E_BOOT_SEQ__;

    const url = entryUrl.startsWith("file://") ? entryUrl : pathToFileURL(entryUrl).href;
    const sep = url.includes("?") ? "&" : "?";
    const bootUrl = `${url}${sep}boot=${bootSeq}`;

    this.executionMode = "early_execution";
    try {
      await import(bootUrl);
      this._fireStartup();
    } finally {
      this._startupActive = false;
      this.executionMode = "unrestricted";
    }

    this.worldAfterEvents.worldLoad._emit({});
    await this._flushMicrotasks();
    await this.tick(2);
    return bootSeq;
  }

  _fireStartup() {
    this._startupActive = true;
    const assertStartupOpen = (name) => {
      if (!this._startupActive) {
        throw new EngineError(`${name} may only be called inside system.beforeEvents.startup`);
      }
    };

    const customCommandRegistry = {
      registerCommand: (def, callback) => {
        assertStartupOpen("customCommandRegistry.registerCommand");
        if (!def || typeof def !== "object") {
          throw new TypeError("registerCommand requires a command definition object");
        }
        if (typeof def.name !== "string" || !/^[a-z0-9_]+:[a-z0-9_]+$/.test(def.name)) {
          throw new TypeError(
            `Custom command name must be namespaced (namespace:name), got "${def.name}"`
          );
        }
        if (typeof def.description !== "string" || def.description.length === 0) {
          throw new TypeError("Custom command requires a non-empty description");
        }
        if (typeof def.permissionLevel !== "number") {
          throw new TypeError("Custom command requires a numeric CommandPermissionLevel");
        }
        if (typeof callback !== "function") {
          throw new TypeError("Custom command requires a callback function");
        }
        const normalized = {
          ...def,
          name: def.name.toLowerCase(),
          // Authentic BDS 1.26.70.3 default: cheatsRequired defaults to TRUE!
          cheatsRequired: def.cheatsRequired === undefined ? true : Boolean(def.cheatsRequired),
        };
        this._customCommands.set(normalized.name, { def: normalized, callback });
      },
      registerEnum: (name, values) => {
        assertStartupOpen("customCommandRegistry.registerEnum");
        if (typeof name !== "string" || !Array.isArray(values)) {
          throw new TypeError("registerEnum expects (name: string, values: string[])");
        }
        this._customCommandEnums.set(name, values.map(String));
      },
    };

    const itemComponentRegistry = {
      registerCustomComponent: (name, handlers) => {
        assertStartupOpen("itemComponentRegistry.registerCustomComponent");
        if (typeof name !== "string" || !handlers || typeof handlers !== "object") {
          throw new TypeError("registerCustomComponent expects (name, handlers)");
        }
        this._itemCustomComponents.set(name, handlers);
      },
    };

    const blockComponentRegistry = {
      registerCustomComponent: (name, handlers) => {
        assertStartupOpen("blockComponentRegistry.registerCustomComponent");
        if (typeof name !== "string" || !handlers || typeof handlers !== "object") {
          throw new TypeError("registerCustomComponent expects (name, handlers)");
        }
        this._blockCustomComponents.set(name, handlers);
      },
    };

    this.systemBeforeEvents.startup._emit({
      customCommandRegistry,
      itemComponentRegistry,
      blockComponentRegistry,
    });
    this._startupActive = false;
  }

  /**
   * Cleanly fires `system.beforeEvents.shutdown` and destroys all volatile JS runtime state
   * (timers, jobs, listeners, active forms, custom commands) while leaving LevelDB intact.
   */
  shutdown() {
    this.executionMode = "unrestricted";
    try {
      this.systemBeforeEvents.shutdown._emit({});
    } finally {
      for (const [, pending] of this.activeForms.entries()) {
        pending.resolve({
          canceled: true,
          cancelationReason: FormCancelationReason.UserClosed,
        });
      }
      this.activeForms.clear();
      this._timers.clear();
      for (const job of this._jobs.values()) {
        try {
          job.gen.return?.();
        } catch {
          // ignore generator cleanup error
        }
      }
      this._jobs.clear();
      this._waiters = [];
      for (const sig of Object.values(this.worldAfterEvents)) sig._clear();
      for (const sig of Object.values(this.worldBeforeEvents)) sig._clear();
      for (const sig of Object.values(this.systemBeforeEvents)) sig._clear();
      this._customCommands.clear();
      this._customCommandEnums.clear();
      this._itemCustomComponents.clear();
      this._blockCustomComponents.clear();
      for (const p of this._players.values()) p._valid = false;
      this._players.clear();
      this._entities.clear();
      if (globalThis.__E2E_BDS_SIM__ === this) {
        globalThis.__E2E_BDS_SIM__ = null;
      }
    }
  }

  /**
   * Simulates a complete BDS restart:
   * - Fires `shutdown`, wipes JS runtime state, timers, jobs, listeners, and players
   * - Preserves LevelDB (`tickingEngine` + `_dynamicProperties` + terrain)
   * - Resets `currentTick = 0`
   * - Increments `?boot=N` and re-imports addon cleanly, firing `startup` -> `worldLoad`
   *
   * @param {string} [entryUrl]
   */
  async restartServer(entryUrl) {
    const targetUrl = entryUrl ?? this._bootedEntryUrl ?? DEFAULT_ADDON_ENTRY_URL;
    const tickingSnapshot = this.tickingEngine.exportSnapshot();
    const dpBackup = new Map(this._dynamicProperties);

    this.shutdown();
    this._initRuntimeState();

    // Restore LevelDB persistent storage
    this.tickingEngine.importSnapshot(tickingSnapshot);
    this._dynamicProperties = dpBackup;

    return this.bootAddon(targetUrl);
  }

  // --------------------------------------------------------------------------
  // Deterministic Tick Clock & Cooperative Job Engine
  // --------------------------------------------------------------------------

  async _flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  /**
   * Advances simulation by `count` ticks, executing scheduled timers, intervals,
   * `waitTicks` promises, and cooperative `runJob` steps deterministically.
   * @param {number} [count=1]
   */
  async tick(count = 1) {
    for (let step = 0; step < count; step++) {
      this.currentTick++;
      const now = this.currentTick;
      let callbacksThisTick = 0;

      // 1. Resolve waitTicks waiters due on or before `now`
      const stillWaiting = [];
      const dueWaiters = [];
      for (const w of this._waiters) {
        if (w.targetTick <= now) dueWaiters.push(w);
        else stillWaiting.push(w);
      }
      this._waiters = stillWaiting;
      for (const w of dueWaiters) w.resolve();

      // 2. Execute due timers snapshot (new timers scheduled during this tick wait for next tick unless target <= now)
      const dueTimers = [];
      for (const timer of this._timers.values()) {
        if (timer.nextTick <= now) dueTimers.push(timer);
      }
      for (const timer of dueTimers) {
        if (!this._timers.has(timer.id)) continue; // cleared by earlier callback
        if (timer.kind === "interval") {
          timer.nextTick = now + timer.interval;
        } else {
          this._timers.delete(timer.id);
        }
        callbacksThisTick++;
        timer.cb();
      }

      // 3. Advance active cooperative runJobs up to jobYieldBudgetPerTick yields each
      for (const job of Array.from(this._jobs.values())) {
        if (!this._jobs.has(job.id)) continue;
        let stepYields = 0;
        while (stepYields < this.config.jobYieldBudgetPerTick && this._jobs.has(job.id)) {
          const t0 = performance.now();
          let res;
          try {
            callbacksThisTick++;
            res = job.gen.next();
          } catch (err) {
            this._jobs.delete(job.id);
            throw err;
          }
          const elapsedMs = performance.now() - t0;
          job.yields++;
          stepYields++;
          this.jobStats.totalYields++;

          if (elapsedMs > this.config.jobMaxStepMs || job.yields > this.config.jobMaxTotalYields) {
            const reason =
              elapsedMs > this.config.jobMaxStepMs ? "Hang" : "YieldLimitExceeded";
            this.jobStats.watchdogViolations.push({
              tick: now,
              jobId: job.id,
              reason,
              elapsedMs,
              yields: job.yields,
            });
            this._jobs.delete(job.id);
            const ev = { cancel: false, terminateReason: reason };
            this.systemBeforeEvents.watchdogTerminate._emit(ev);
            try {
              job.gen.return?.();
            } catch {
              // ignore
            }
            break;
          }

          if (res.done) {
            this._jobs.delete(job.id);
            this.jobStats.jobsCompleted++;
            break;
          }
        }
      }

      this._tickCallbackExecutions.push({ tick: now, callbacks: callbacksThisTick });
      await this._flushMicrotasks();
    }
  }

  async advanceTicks(n = 1) {
    return this.tick(n);
  }

  async flushTicks(n = 5) {
    return this.tick(n);
  }

  // --------------------------------------------------------------------------
  // System Timer & Job Scheduling APIs (delegated from mc_server_sim.mjs)
  // --------------------------------------------------------------------------

  _scheduleRun(cb) {
    if (typeof cb !== "function") throw new TypeError("system.run expects a function");
    const id = ++this._runSeq;
    this._timers.set(id, { id, kind: "run", cb, nextTick: this.currentTick + 1, interval: 0 });
    return id;
  }

  _scheduleTimeout(cb, tickDelay = 1) {
    if (typeof cb !== "function") throw new TypeError("system.runTimeout expects a function");
    const delay = Math.max(1, Math.floor(Number(tickDelay) || 1));
    const id = ++this._runSeq;
    this._timers.set(id, {
      id,
      kind: "timeout",
      cb,
      nextTick: this.currentTick + delay,
      interval: 0,
    });
    return id;
  }

  _scheduleInterval(cb, tickInterval = 1) {
    if (typeof cb !== "function") throw new TypeError("system.runInterval expects a function");
    const interval = Math.max(1, Math.floor(Number(tickInterval) || 1));
    const id = ++this._runSeq;
    this._timers.set(id, {
      id,
      kind: "interval",
      cb,
      nextTick: this.currentTick + interval,
      interval,
    });
    return id;
  }

  _clearRun(runId) {
    this._timers.delete(runId);
  }

  _waitTicks(ticks) {
    const n = Math.floor(Number(ticks) || 0);
    if (n <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      this._waiters.push({ targetTick: this.currentTick + n, resolve });
    });
  }

  _runJob(generator) {
    if (!generator || typeof generator.next !== "function") {
      throw new TypeError("system.runJob expects a Generator with a .next() method");
    }
    const id = ++this._jobSeq;
    this._jobs.set(id, { id, gen: generator, yields: 0 });
    this.jobStats.jobsStarted++;
    return id;
  }

  _clearJob(jobId) {
    const job = this._jobs.get(jobId);
    if (!job) return;
    this._jobs.delete(jobId);
    this.jobStats.jobsCleared++;
    try {
      job.gen.return?.();
    } catch {
      // ignore
    }
  }

  // --------------------------------------------------------------------------
  // Dynamic Properties (LevelDB-persistent, 32,767 UTF-8 byte cap)
  // --------------------------------------------------------------------------

  _getDynamicProperty(id) {
    this._assertNotEarlyExecution("world.getDynamicProperty");
    const val = this._dynamicProperties.get(id);
    return val && typeof val === "object" ? { ...val } : val;
  }

  _setDynamicProperty(id, value) {
    this._assertUnrestricted("world.setDynamicProperty");
    const parsed = validateDynamicPropertyValue(id, value);
    if (parsed.kind === "delete") {
      this._dynamicProperties.delete(id);
    } else {
      this._dynamicProperties.set(id, parsed.value);
    }
  }

  _setDynamicProperties(record) {
    this._assertUnrestricted("world.setDynamicProperties");
    if (!record || typeof record !== "object") {
      throw new TypeError("setDynamicProperties expects a key/value object");
    }
    // Atomic validation: validate ALL entries before mutating ANY entry
    const parsed = [];
    for (const [k, v] of Object.entries(record)) {
      parsed.push([k, validateDynamicPropertyValue(k, v)]);
    }
    for (const [k, p] of parsed) {
      if (p.kind === "delete") this._dynamicProperties.delete(k);
      else this._dynamicProperties.set(k, p.value);
    }
  }

  _getDynamicPropertyIds() {
    this._assertNotEarlyExecution("world.getDynamicPropertyIds");
    return Array.from(this._dynamicProperties.keys());
  }

  _getDynamicPropertyTotalByteCount() {
    this._assertNotEarlyExecution("world.getDynamicPropertyTotalByteCount");
    let total = 0;
    for (const [k, v] of this._dynamicProperties.entries()) {
      total += computeDynamicPropertyEntryBytes(k, v);
    }
    return total;
  }

  _clearDynamicProperties() {
    this._assertUnrestricted("world.clearDynamicProperties");
    this._dynamicProperties.clear();
  }

  /**
   * Direct LevelDB DynamicProperty injection for corrupt-JSON / migration tests.
   * Bypasses executionMode checks cleanly.
   */
  injectRawDynamicProperty(key, val) {
    if (val === undefined) this._dynamicProperties.delete(key);
    else this._dynamicProperties.set(key, val);
  }

  corruptDynamicProperty(key, rawString) {
    this.injectRawDynamicProperty(key, String(rawString));
  }

  getDynamicPropertySnapshot() {
    const out = {};
    for (const [k, v] of this._dynamicProperties.entries()) {
      out[k] = v && typeof v === "object" ? { ...v } : v;
    }
    return out;
  }

  // --------------------------------------------------------------------------
  // Dimensions, Terrain, Commands & Particles
  // --------------------------------------------------------------------------

  _getDimension(id) {
    this._assertNotEarlyExecution("world.getDimension");
    const norm = normalizeDimensionId(id);
    if (!norm) {
      throw new EngineError(`Unknown dimension identifier "${id}"`);
    }
    return this._dimensions.get(norm);
  }

  setChunkLoaded(dimensionId, cx, cz, loaded) {
    const norm = normalizeDimensionId(dimensionId);
    if (!norm) throw new Error(`Invalid dimension: ${dimensionId}`);
    const key = `${norm}::${cx}::${cz}`;
    if (loaded === null || loaded === undefined) this._chunkOverrides.delete(key);
    else this._chunkOverrides.set(key, Boolean(loaded));
  }

  setColumnTop(dimensionId, x, z, typeId, y = 64) {
    const norm = normalizeDimensionId(dimensionId);
    if (!norm) throw new Error(`Invalid dimension: ${dimensionId}`);
    const key = `${norm}::${Math.floor(x)}::${Math.floor(z)}`;
    if (typeId === undefined || typeId === null) {
      this._columnOverrides.set(key, undefined);
    } else {
      this._columnOverrides.set(key, { typeId: String(typeId), y: Math.floor(y) });
    }
  }

  setBlock(dimensionId, x, y, z, typeId) {
    const norm = normalizeDimensionId(dimensionId);
    if (!norm) throw new Error(`Invalid dimension: ${dimensionId}`);
    const key = `${norm}::${Math.floor(x)}::${Math.floor(y)}::${Math.floor(z)}`;
    if (typeId === undefined) this._blockOverrides.delete(key);
    else this._blockOverrides.set(key, String(typeId));
  }

  _resolveColumnTop(dimensionId, bx, bz, maxY) {
    const key = `${dimensionId}::${bx}::${bz}`;
    if (this._columnOverrides.has(key)) {
      const ov = this._columnOverrides.get(key);
      if (!ov) return undefined;
      return ov.y <= maxY ? ov : undefined;
    }
    return defaultColumnTop(dimensionId, bx, bz, maxY);
  }

  _isChunkLoaded(dimensionId, cx, cz) {
    const key = `${dimensionId}::${cx}::${cz}`;
    if (this._chunkOverrides.has(key)) {
      return this._chunkOverrides.get(key);
    }
    // Loaded if within simulationDistanceChunks of any valid player in dimensionId
    let hasPlayerInDim = false;
    for (const p of this._players.values()) {
      if (!p.isValid || p._dimensionId !== dimensionId) continue;
      hasPlayerInDim = true;
      const pcx = blockToChunk(p._location.x);
      const pcz = blockToChunk(p._location.z);
      if (
        Math.max(Math.abs(cx - pcx), Math.abs(cz - pcz)) <=
        this.config.simulationDistanceChunks
      ) {
        return true;
      }
    }
    // Or covered by an active tickingarea in dimensionId (with player in dim OR preload=true)
    if (this.tickingEngine.isChunkCovered(dimensionId, cx, cz, { requirePreload: !hasPlayerInDim })) {
      return true;
    }
    return false;
  }

  injectCommandErrorOnce(predicateOrSubstr, error = new CommandError("Injected engine failure", "INJECTED")) {
    this._injectedCommandErrors.push({ predicateOrSubstr, error });
  }

  _executeDimensionCommand(dimensionId, rawCommand, ctx) {
    const norm = normalizeDimensionId(dimensionId);
    // Check injected command faults first
    if (this._injectedCommandErrors.length > 0) {
      const idx = this._injectedCommandErrors.findIndex(({ predicateOrSubstr }) => {
        if (typeof predicateOrSubstr === "function") return predicateOrSubstr(rawCommand, norm);
        if (predicateOrSubstr instanceof RegExp) return predicateOrSubstr.test(rawCommand);
        return String(rawCommand).includes(String(predicateOrSubstr));
      });
      if (idx !== -1) {
        const [{ error }] = this._injectedCommandErrors.splice(idx, 1);
        this.tickingEngine.commandLog.push({
          tick: this.currentTick,
          dimensionId: norm ?? dimensionId,
          source: ctx.source ?? "dimension",
          command: String(rawCommand),
          ok: false,
          successCount: 0,
          errorCode: error.code ?? error.name,
          errorMessage: error.message,
        });
        throw error;
      }
    }

    const trimmed = String(rawCommand ?? "").trim();
    // Safe non-tickingarea commands that addon might optionally run (e.g. playsound / tellraw)
    if (/^(playsound|tellraw)\b/i.test(trimmed)) {
      this.tickingEngine.commandLog.push({
        tick: this.currentTick,
        dimensionId: norm,
        source: ctx.source ?? "dimension",
        command: rawCommand,
        ok: true,
        successCount: 1,
        errorCode: null,
        errorMessage: null,
      });
      return new CommandResult(1);
    }
    if (/^summon\b/i.test(trimmed)) {
      this.entitySpawnLog.push({
        tick: this.currentTick,
        dimensionId: norm,
        identifier: trimmed,
        location: ctx.originLocation ?? { x: 0, y: 0, z: 0 },
      });
      return new CommandResult(1);
    }

    return this.tickingEngine.execute(norm, rawCommand, {
      tick: this.currentTick,
      source: ctx.source ?? "dimension",
      originLocation: ctx.originLocation ?? null,
    });
  }

  /**
   * Simulates an external BDS server console command (e.g., for drift/tamper tests).
   */
  consoleRunCommand(dimensionId, commandString) {
    const norm = normalizeDimensionId(dimensionId);
    return this.tickingEngine.execute(norm, commandString, {
      tick: this.currentTick,
      source: "console",
      originLocation: null,
    });
  }

  setFailCustomParticleEffect(effectName) {
    this._failCustomParticleEffect = effectName;
  }

  injectParticleErrorOnce(error) {
    this._injectedParticleErrors.push(error);
  }

  _recordParticle({ scope, targetPlayerId, dimensionId, effectName, location, molangVariables }) {
    if (this._injectedParticleErrors.length > 0) {
      throw this._injectedParticleErrors.shift();
    }
    if (this._failCustomParticleEffect && effectName === this._failCustomParticleEffect) {
      throw new EngineError(`Unknown particle effect "${effectName}"`);
    }
    if (
      !location ||
      !Number.isFinite(location.x) ||
      !Number.isFinite(location.y) ||
      !Number.isFinite(location.z)
    ) {
      throw new TypeError("spawnParticle expects finite { x, y, z } location");
    }
    const range = DIMENSION_HEIGHT_RANGES[dimensionId];
    if (location.y < range.min || location.y >= range.max) {
      throw new LocationOutOfWorldBoundariesError(
        `Particle Y=${location.y} out of bounds [${range.min}..${range.max - 1}] for ${dimensionId}`
      );
    }
    const cx = blockToChunk(location.x);
    const cz = blockToChunk(location.z);
    if (!this._isChunkLoaded(dimensionId, cx, cz)) {
      throw new LocationInUnloadedChunkError(
        `Cannot spawn particle in unloaded chunk (${cx}, ${cz}) of ${dimensionId}`
      );
    }

    const entry = {
      tick: this.currentTick,
      scope,
      targetPlayerId,
      dimensionId,
      effectName: String(effectName),
      location: { x: Number(location.x), y: Number(location.y), z: Number(location.z) },
      molang: molangVariables instanceof MolangVariableMap ? molangVariables._snapshot() : null,
    };
    this.particleLog.push(entry);
  }

  // --------------------------------------------------------------------------
  // Players & Simulation Input Actions
  // --------------------------------------------------------------------------

  addPlayer(opts = {}) {
    const id = opts.id ?? `player_${this._players.size + 1}`;
    const player = new Player(this, {
      id,
      name: opts.name ?? id,
      dimensionId: opts.dimensionId ?? "minecraft:overworld",
      location: opts.location ?? { x: 8, y: 66, z: 8 },
      playerPermissionLevel: opts.playerPermissionLevel ?? PlayerPermissionLevel.Member,
      commandPermissionLevel: opts.commandPermissionLevel ?? CommandPermissionLevel.Any,
      tags: opts.tags ?? [],
    });
    this._players.set(id, player);
    this._entities.set(id, player);

    if (opts.fireSpawn !== false) {
      this.worldAfterEvents.playerSpawn._emit({
        player,
        initialSpawn: opts.initialSpawn !== undefined ? Boolean(opts.initialSpawn) : true,
      });
    }
    return player;
  }

  spawnPlayer(opts = {}) {
    return this.addPlayer(opts);
  }

  respawnPlayer(player) {
    player._assertValid();
    this.worldAfterEvents.playerSpawn._emit({
      player,
      initialSpawn: false,
    });
  }

  removePlayer(playerOrId) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    const player = this._players.get(id);
    if (!player) return;

    // 1. beforeEvents.playerLeave in restricted mode (player still valid)
    const prevMode = this.executionMode;
    this.executionMode = "restricted";
    try {
      this.worldBeforeEvents.playerLeave._emit({ player });
    } finally {
      this.executionMode = prevMode;
    }

    // 2. Cancel any active form for leaving player
    const pending = this.activeForms.get(id);
    if (pending) {
      this.activeForms.delete(id);
      pending.resolve({
        canceled: true,
        cancelationReason: FormCancelationReason.UserClosed,
      });
    }

    // 3. Mark player invalid and remove from active rosters
    const playerName = player.name;
    player._valid = false;
    this._players.delete(id);
    this._entities.delete(id);

    // 4. afterEvents.playerLeave (receives { playerId, playerName } in Bedrock 2.x!)
    this.worldAfterEvents.playerLeave._emit({ playerId: id, playerName });
  }

  setPermission(player, { playerPermissionLevel, commandPermissionLevel } = {}) {
    if (playerPermissionLevel !== undefined) player.playerPermissionLevel = playerPermissionLevel;
    if (commandPermissionLevel !== undefined) player.commandPermissionLevel = commandPermissionLevel;
  }

  movePlayer(player, location, dimensionId = undefined) {
    if (dimensionId) {
      const norm = normalizeDimensionId(dimensionId);
      if (!norm) throw new Error(`Invalid dimension: ${dimensionId}`);
      player._dimensionId = norm;
    }
    player._location = {
      x: Number(location.x),
      y: Number(location.y),
      z: Number(location.z),
    };
  }

  /**
   * Simulates a player using an item (`beforeEvents.itemUse` in restricted mode -> `afterEvents.itemUse`).
   */
  useItem(player, itemOrTypeId = "ta:control_atlas") {
    player._assertValid();
    const itemStack =
      itemOrTypeId instanceof ItemStack ? itemOrTypeId.clone() : new ItemStack(String(itemOrTypeId), 1);

    const beforeEv = { cancel: false, itemStack, source: player };
    const prevMode = this.executionMode;
    this.executionMode = "restricted";
    try {
      this.worldBeforeEvents.itemUse._emit(beforeEv);
    } finally {
      this.executionMode = prevMode;
    }

    if (beforeEv.cancel) return { canceled: true };

    this.worldAfterEvents.itemUse._emit({ itemStack, source: player });
    return { canceled: false };
  }

  /**
   * Simulates player sending a chat message (`beforeEvents.chatSend` in restricted mode -> `afterEvents.chatSend`).
   */
  sendChat(player, message) {
    player._assertValid();
    const beforeEv = { cancel: false, message: String(message), sender: player };
    const prevMode = this.executionMode;
    this.executionMode = "restricted";
    try {
      this.worldBeforeEvents.chatSend._emit(beforeEv);
    } finally {
      this.executionMode = prevMode;
    }
    if (beforeEv.cancel) return { canceled: true };
    this.worldAfterEvents.chatSend._emit({ message: String(message), sender: player });
    return { canceled: false };
  }

  /**
   * Invokes a registered CustomCommand (`CustomCommandRegistry`) enforcing authentic BDS 1.26.70.3
   * `cheatsRequired`, `permissionLevel`, and restricted-execution rules!
   */
  invokeCustomCommand(player, rawCommandName, args = []) {
    player._assertValid();
    const cleanName = String(rawCommandName).replace(/^\//, "").trim().toLowerCase();
    const entry = this._customCommands.get(cleanName);
    if (!entry) {
      throw new CommandError(`Unknown custom command "${cleanName}"`, "UNKNOWN_CUSTOM_COMMAND");
    }
    const { def, callback } = entry;
    if (def.cheatsRequired && !this.config.allowCheats) {
      throw new CommandError(
        `Command "${cleanName}" requires cheats (allow-cheats=false)`,
        "CHEATS_REQUIRED"
      );
    }
    if (player.commandPermissionLevel < def.permissionLevel) {
      throw new CommandError(
        `Player "${player.name}" lacks permission for "${cleanName}"`,
        "INSUFFICIENT_PERMISSION"
      );
    }

    const origin = {
      sourceType: CustomCommandSource.Entity,
      sourceEntity: player,
    };

    const prevMode = this.executionMode;
    if (this.config.strictCustomCommandRestrictedMode) {
      this.executionMode = "restricted";
    }
    try {
      return callback(origin, ...args);
    } finally {
      this.executionMode = prevMode;
    }
  }

  // --------------------------------------------------------------------------
  // UI Form Response Orchestration
  // --------------------------------------------------------------------------

  setPlayerBusy(playerOrId, isBusy) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    if (isBusy) this.busyPlayers.add(id);
    else this.busyPlayers.delete(id);
  }

  setPlayerBusyOnce(playerOrId, count = 1) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    this._busyOnceCounts.set(id, Math.max(0, Math.floor(count)));
  }

  injectFormErrorOnce(playerOrId, error = new EngineError("Injected form.show() failure")) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    const q = this._formErrorQueue.get(id) ?? [];
    q.push(error);
    this._formErrorQueue.set(id, q);
  }

  queueFormResponse(playerOrId, spec) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    const q = this._formQueues.get(id) ?? [];
    q.push(spec);
    this._formQueues.set(id, q);
  }

  setFormResponder(playerOrId, fn) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    if (!fn) this._formResponders.delete(id);
    else this._formResponders.set(id, fn);
  }

  getPendingForm(playerOrId) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    return this.activeForms.get(id)?.snapshot ?? null;
  }

  resolvePendingForm(playerOrId, rawSpec) {
    const id = typeof playerOrId === "string" ? playerOrId : playerOrId.id;
    const pending = this.activeForms.get(id);
    if (!pending) {
      throw new Error(`No pending active form for player "${id}"`);
    }
    this.activeForms.delete(id);
    const response = this._materializeFormResponse(pending.snapshot, rawSpec);
    pending.historyEntry.response = response;
    pending.resolve(response);
    return response;
  }

  _closeAllForms(player) {
    this._assertUnrestricted("uiManager.closeAllForms");
    player._assertValid();
    const pending = this.activeForms.get(player.id);
    const closed = Boolean(pending);
    if (pending) {
      this.activeForms.delete(player.id);
      const resp = {
        canceled: true,
        cancelationReason: FormCancelationReason.UserClosed,
      };
      pending.historyEntry.response = resp;
      pending.resolve(resp);
    }
    this.formHistory.push({
      id: ++this._formSeq,
      tick: this.currentTick,
      playerId: player.id,
      playerName: player.name,
      kind: "closeAllForms",
      closed,
    });
  }

  /**
   * Internal hook invoked by `ActionFormData`/`ModalFormData`/`MessageFormData` `.show(player)`.
   */
  _showForm(player, descriptor) {
    this._assertUnrestricted(`${descriptor.formType}.show`);
    player._assertValid();

    const errQueue = this._formErrorQueue.get(player.id);
    if (errQueue && errQueue.length > 0) {
      return Promise.reject(errQueue.shift());
    }

    const historyEntry = {
      id: ++this._formSeq,
      tick: this.currentTick,
      playerId: player.id,
      playerName: player.name,
      descriptor,
      response: null,
    };
    this.formHistory.push(historyEntry);

    // Check UserBusy (active form already open, persistent busy flag, or busyOnce counter)
    const busyOnce = this._busyOnceCounts.get(player.id) ?? 0;
    if (this.activeForms.has(player.id) || this.busyPlayers.has(player.id) || busyOnce > 0) {
      if (busyOnce > 0) {
        if (busyOnce === 1) this._busyOnceCounts.delete(player.id);
        else this._busyOnceCounts.set(player.id, busyOnce - 1);
      }
      const busyResp = {
        canceled: true,
        cancelationReason: FormCancelationReason.UserBusy,
      };
      historyEntry.response = busyResp;
      return Promise.resolve(busyResp);
    }

    // Resolve via per-player FIFO queue or dynamic responder
    let spec;
    const queue = this._formQueues.get(player.id);
    if (queue && queue.length > 0) {
      spec = queue.shift();
    } else if (this._formResponders.has(player.id)) {
      spec = this._formResponders.get(player.id);
    }

    if (typeof spec === "function") {
      spec = spec(descriptor, player);
    }

    if (spec && spec.defer === true) {
      return new Promise((resolve, reject) => {
        this.activeForms.set(player.id, {
          snapshot: descriptor,
          resolve,
          reject,
          historyEntry,
        });
      });
    }

    if (spec === undefined) {
      if (this.config.throwOnUnhandledForm) {
        return Promise.reject(
          new Error(`Unhandled ${descriptor.formType} ("${descriptor.plainTitle}") for ${player.name}`)
        );
      }
      const closed = {
        canceled: true,
        cancelationReason: FormCancelationReason.UserClosed,
      };
      historyEntry.response = closed;
      return Promise.resolve(closed);
    }

    const response = this._materializeFormResponse(descriptor, spec);
    historyEntry.response = response;
    return Promise.resolve(response);
  }

  _materializeFormResponse(descriptor, spec) {
    if (!spec || spec.canceled) {
      return {
        canceled: true,
        cancelationReason: spec?.cancelationReason ?? FormCancelationReason.UserClosed,
      };
    }

    if (descriptor.kind === "action") {
      let selection = spec.selection;
      if (selection === undefined && spec.buttonMatch) {
        const re =
          spec.buttonMatch instanceof RegExp
            ? spec.buttonMatch
            : new RegExp(String(spec.buttonMatch), "i");
        const hit = descriptor.buttons.find((b) => re.test(b.plainText) || re.test(b.text));
        if (!hit) {
          throw new Error(
            `No button matching ${spec.buttonMatch} in ActionFormData "${descriptor.plainTitle}". Buttons: ${JSON.stringify(descriptor.buttons.map((b) => b.plainText))}`
          );
        }
        selection = hit.index;
      }
      if (
        !Number.isInteger(selection) ||
        selection < 0 ||
        selection >= descriptor.buttons.length
      ) {
        throw new RangeError(
          `Invalid ActionFormData selection ${selection} for ${descriptor.buttons.length} buttons`
        );
      }
      return { canceled: false, cancelationReason: undefined, selection };
    }

    if (descriptor.kind === "message") {
      let selection = spec.selection;
      if (selection === undefined && spec.buttonMatch) {
        const re =
          spec.buttonMatch instanceof RegExp
            ? spec.buttonMatch
            : new RegExp(String(spec.buttonMatch), "i");
        if (re.test(descriptor.button1.plainText)) selection = 0;
        else if (re.test(descriptor.button2.plainText)) selection = 1;
      }
      if (selection !== 0 && selection !== 1) {
        throw new RangeError(`Invalid MessageFormData selection: ${selection}`);
      }
      return { canceled: false, cancelationReason: undefined, selection };
    }

    if (descriptor.kind === "modal") {
      const controls = descriptor.controls;
      let formValues;
      if (Array.isArray(spec.formValues)) {
        if (spec.formValues.length !== controls.length) {
          throw new RangeError(
            `ModalFormData formValues length ${spec.formValues.length} !== controls length ${controls.length}`
          );
        }
        formValues = controls.map((c, idx) => (c.decorative ? undefined : spec.formValues[idx]));
      } else if (Array.isArray(spec.inputs)) {
        let inputIdx = 0;
        formValues = controls.map((c) => {
          if (c.decorative) return undefined;
          if (inputIdx < spec.inputs.length && spec.inputs[inputIdx] !== undefined) {
            return spec.inputs[inputIdx++];
          }
          inputIdx++;
          return c.type === "dropdown" ? c.defaultValueIndex : c.defaultValue;
        });
      } else if (spec.byLabel && typeof spec.byLabel === "object") {
        formValues = controls.map((c) => {
          if (c.decorative) return undefined;
          for (const [pattern, val] of Object.entries(spec.byLabel)) {
            if (new RegExp(pattern, "i").test(c.plainLabel ?? "")) {
              return val;
            }
          }
          return c.type === "dropdown" ? c.defaultValueIndex : c.defaultValue;
        });
      } else {
        formValues = controls.map((c) =>
          c.decorative ? undefined : c.type === "dropdown" ? c.defaultValueIndex : c.defaultValue
        );
      }
      return { canceled: false, cancelationReason: undefined, formValues };
    }

    throw new Error(`Unsupported form descriptor kind: ${descriptor.kind}`);
  }

  // --------------------------------------------------------------------------
  // Telemetry & Inspection APIs
  // --------------------------------------------------------------------------

  getActiveTimers() {
    return Array.from(this._timers.values()).map((t) => ({
      id: t.id,
      kind: t.kind,
      nextTick: t.nextTick,
      interval: t.interval,
    }));
  }

  getActiveIntervalCount() {
    let n = 0;
    for (const t of this._timers.values()) {
      if (t.kind === "interval") n++;
    }
    return n;
  }

  getActiveJobs() {
    return Array.from(this._jobs.values()).map((j) => ({ id: j.id, yields: j.yields }));
  }

  getParticleLog() {
    return [...this.particleLog];
  }

  clearParticleLog() {
    this.particleLog.length = 0;
  }

  getCommandLog() {
    return [...this.tickingEngine.commandLog];
  }

  getSpawnedEntities() {
    return [...this.entitySpawnLog];
  }

  getFormHistory() {
    return [...this.formHistory];
  }

  getBlockQueryLog() {
    return [...this.blockQueryLog];
  }

  clearBlockQueryLog() {
    this.blockQueryLog.length = 0;
  }

  getRegisteredCommands() {
    const out = {};
    for (const [name, { def }] of this._customCommands.entries()) {
      out[name] = { ...def };
    }
    return out;
  }

  getAllTickingAreas() {
    return this.tickingEngine.getAllAreas();
  }

  getTickingAreasInDimension(dimensionId) {
    return this.tickingEngine.getAreasInDimension(dimensionId);
  }

  getTickingArea(dimensionId, name) {
    return this.tickingEngine.getArea(dimensionId, name);
  }

  markIdleBaseline() {
    this._idleWorkBaseline = this._tickCallbackExecutions.length;
  }

  getIdleTickWorkCount() {
    let work = 0;
    for (let i = this._idleWorkBaseline; i < this._tickCallbackExecutions.length; i++) {
      work += this._tickCallbackExecutions[i].callbacks;
    }
    return work;
  }

  getTimerStats() {
    return {
      totalActive: this._timers.size,
      intervals: this.getActiveIntervalCount(),
      activeJobs: this._jobs.size,
      jobStats: { ...this.jobStats },
    };
  }
}

// ============================================================================
// Active Simulation Registry & Shared Invariant Assertions
// ============================================================================

export function createSimulation(options = {}) {
  const sim = new E2EBdsSimulation(options);
  setActiveSimulation(sim);
  return sim;
}

export function setActiveSimulation(sim) {
  globalThis.__E2E_BDS_SIM__ = sim;
}

export function getActiveSimulation() {
  const sim = globalThis.__E2E_BDS_SIM__;
  if (!sim) {
    throw new Error(
      "No active E2E BDS simulation — call createSimulation() / setActiveSimulation() first"
    );
  }
  return sim;
}

/**
 * Shared opaque-box invariant assertions.
 */
export function assertZeroEntitySpawns(sim) {
  const spawns = sim.getSpawnedEntities();
  assert.strictEqual(
    spawns.length,
    0,
    `Expected 0 entity spawns (exclusive /tickingarea invariant), got ${spawns.length}: ${JSON.stringify(spawns)}`
  );
}

export function assertNoLeadingSlashCommands(sim) {
  const log = sim.getCommandLog().filter((e) => e.source !== "console");
  for (const entry of log) {
    assert.doesNotMatch(
      entry.command,
      /^\s*\//,
      `Forbidden leading slash in runCommand: "${entry.command}"`
    );
    assert.doesNotMatch(
      entry.command,
      /^\s*execute\b.*\bin\b.*\btickingarea\b/i,
      `Forbidden execute-in tickingarea command: "${entry.command}"`
    );
  }
}

export function assertAllDpKeysUnder(sim, maxBytes = 16_384) {
  const snap = sim.getDynamicPropertySnapshot();
  for (const [k, v] of Object.entries(snap)) {
    if (typeof v === "string") {
      const len = Buffer.byteLength(v, "utf8");
      assert.ok(
        len < maxBytes,
        `DynamicProperty "${k}" UTF-8 byte length ${len} >= cap ${maxBytes}`
      );
    }
  }
}

export function assertMaxParticlesPerTick(sim, playerId = null, maxPerBurst = 48) {
  const counts = new Map();
  for (const p of sim.getParticleLog()) {
    if (playerId && p.targetPlayerId && p.targetPlayerId !== playerId) continue;
    const key = `${p.tick}::${p.targetPlayerId ?? "dimension"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [key, count] of counts.entries()) {
    assert.ok(
      count <= maxPerBurst,
      `Particle burst ${key} emitted ${count} particles, exceeding Galaxy A03s cap ${maxPerBurst}`
    );
  }
}
