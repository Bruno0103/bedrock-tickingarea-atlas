/**
 * Faithful Minecraft: Bedrock Dedicated Server 1.26.70.3 `/tickingarea` command parser & engine.
 *
 * Enforces authentic BDS semantics:
 * - Rejects leading `/` with CommandError
 * - Rejects `execute in ... tickingarea ...` with CommandError
 * - Rejects control characters (\n, \r, \0) with CommandError
 * - Supports all 8 official overloads (add rect, add circle, remove name, remove pos,
 *   remove_all, preload name [bool], preload pos [bool], list [all-dimensions])
 * - Enforces persistent-ticking-area-max-count (default 10) and persistent-ticking-area-max-chunks (default 100)
 * - Enforces circle radius bounds (default 0..4, configurable 1..4) and (2r+1)^2 chunk footprint
 * - Uses exact floor-division chunk alignment: Math.floor(coord / 16)
 * - Non-mutating `preload <name>` query mode vs mutating `preload <name> <true|false>`
 * - Returns authentic CommandResult { successCount } with NO stdout string
 * - Full LevelDB snapshot export/import for restart persistence
 */

export const MAX_WORLD_COORD = 30_000_000;

export const VALID_DIMENSIONS = Object.freeze([
  "minecraft:overworld",
  "minecraft:nether",
  "minecraft:the_end",
]);

/**
 * Normalizes Bedrock dimension identifiers ("overworld" -> "minecraft:overworld", etc.).
 * Returns null if invalid.
 * @param {string} id
 * @returns {string | null}
 */
export function normalizeDimensionId(id) {
  if (typeof id !== "string") return null;
  const trimmed = id.trim().toLowerCase();
  if (trimmed === "overworld" || trimmed === "minecraft:overworld") return "minecraft:overworld";
  if (trimmed === "nether" || trimmed === "minecraft:nether") return "minecraft:nether";
  if (trimmed === "the_end" || trimmed === "minecraft:the_end") return "minecraft:the_end";
  return null;
}

/**
 * Exact Bedrock floor-division chunk coordinate.
 * @param {number} coord
 * @returns {number}
 */
export function blockToChunk(coord) {
  return Math.floor(coord / 16);
}

/**
 * Authentic Bedrock `@minecraft/server` CommandError.
 */
export class CommandError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = "COMMAND_ERROR") {
    super(message);
    this.name = "CommandError";
    this.code = code;
  }
}

/**
 * Authentic Bedrock `@minecraft/server` CommandResult (contains ONLY `successCount`, no stdout!).
 */
export class CommandResult {
  /**
   * @param {number} successCount
   */
  constructor(successCount) {
    Object.defineProperty(this, "successCount", {
      value: successCount,
      enumerable: true,
      writable: false,
      configurable: false,
    });
    Object.freeze(this);
  }
}

/**
 * Tokenizes a BDS command string supporting balanced double-quoted tokens while rejecting
 * unclosed quotes and control characters.
 * @param {string} raw
 * @returns {Array<{ value: string, quoted: boolean }>}
 */
function tokenizeCommand(raw) {
  if (/[\n\r\0]/.test(raw)) {
    throw new CommandError("Syntax error: Unexpected control character in command", "CONTROL_CHAR");
  }
  const tokens = [];
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && (raw[i] === " " || raw[i] === "\t")) i++;
    if (i >= len) break;

    if (raw[i] === '"') {
      i++;
      let buf = "";
      let closed = false;
      while (i < len) {
        if (raw[i] === '"') {
          closed = true;
          i++;
          break;
        }
        buf += raw[i];
        i++;
      }
      if (!closed) {
        throw new CommandError("Syntax error: Unterminated quoted string", "UNTERMINATED_QUOTE");
      }
      if (i < len && raw[i] !== " " && raw[i] !== "\t") {
        throw new CommandError("Syntax error: Unexpected character after closing quote", "QUOTE_SYNTAX");
      }
      tokens.push({ value: buf, quoted: true });
    } else {
      let buf = "";
      while (i < len && raw[i] !== " " && raw[i] !== "\t") {
        if (raw[i] === '"') {
          throw new CommandError("Syntax error: Unexpected quote inside unquoted token", "UNEXPECTED_QUOTE");
        }
        buf += raw[i];
        i++;
      }
      tokens.push({ value: buf, quoted: false });
    }
  }
  return tokens;
}

/**
 * Parses a coordinate token (absolute number or relative `~` / `~offset` when origin exists).
 * @param {{ value: string, quoted: boolean }} token
 * @param {number | null} originAxis
 * @param {"x" | "y" | "z"} axis
 * @returns {number}
 */
function parseCoordToken(token, originAxis, axis) {
  if (!token || token.quoted) {
    throw new CommandError(`Syntax error: Expected coordinate for ${axis}`, "INVALID_COORD");
  }
  const str = token.value;
  let value;
  if (str.startsWith("~")) {
    if (originAxis === null || originAxis === undefined) {
      throw new CommandError(
        `Syntax error: Relative coordinate "${str}" requires a positioned command source`,
        "RELATIVE_NO_ORIGIN"
      );
    }
    const offsetStr = str.slice(1);
    const offset = offsetStr === "" ? 0 : Number(offsetStr);
    if (!Number.isFinite(offset)) {
      throw new CommandError(`Syntax error: Invalid relative coordinate "${str}"`, "INVALID_COORD");
    }
    value = originAxis + offset;
  } else {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(str)) {
      throw new CommandError(`Syntax error: Invalid coordinate "${str}"`, "INVALID_COORD");
    }
    value = Number(str);
  }
  if (!Number.isFinite(value)) {
    throw new CommandError(`Syntax error: Non-finite coordinate "${str}"`, "INVALID_COORD");
  }
  if (axis !== "y" && Math.abs(value) > MAX_WORLD_COORD) {
    throw new CommandError(
      `Coordinate ${axis}=${value} exceeds Bedrock world border ±${MAX_WORLD_COORD}`,
      "COORD_OUT_OF_BOUNDS"
    );
  }
  return value;
}

/**
 * Parses a strict Bedrock boolean token ("true" | "false").
 * @param {{ value: string, quoted: boolean }} token
 * @returns {boolean}
 */
function parseBooleanToken(token) {
  if (!token || token.quoted) {
    throw new CommandError("Syntax error: Expected boolean true|false", "INVALID_BOOLEAN");
  }
  const lower = token.value.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  throw new CommandError(`Syntax error: Invalid boolean "${token.value}"`, "INVALID_BOOLEAN");
}

/**
 * Validates tickingarea name token.
 * @param {{ value: string, quoted: boolean }} token
 * @returns {string}
 */
function parseNameToken(token) {
  if (!token || token.value.length === 0) {
    throw new CommandError("Syntax error: Empty ticking area name", "INVALID_NAME");
  }
  if (token.value.length > 64) {
    throw new CommandError("Ticking area name exceeds maximum length", "INVALID_NAME");
  }
  if (!token.quoted) {
    if (!/^[A-Za-z0-9_.\-]+$/.test(token.value)) {
      throw new CommandError(
        `Syntax error: Invalid unquoted ticking area name "${token.value}"`,
        "INVALID_NAME"
      );
    }
  } else if (/[\n\r\0";]/.test(token.value)) {
    throw new CommandError(`Syntax error: Illegal character in ticking area name`, "INVALID_NAME");
  }
  return token.value;
}

/**
 * Checks whether a token looks like a coordinate (number or ~offset).
 * @param {{ value: string, quoted: boolean } | undefined} token
 * @returns {boolean}
 */
function looksLikeCoord(token) {
  if (!token || token.quoted) return false;
  return /^(?:~(?:[+-]?(?:\d+\.?\d*|\.\d+))?|[+-]?(?:\d+\.?\d*|\.\d+))$/.test(token.value);
}

/**
 * Standalone BDS 1.26.70.3 `/tickingarea` engine.
 */
export class TickingAreaEngine {
  /**
   * @param {object} [options]
   * @param {number} [options.persistentTickingAreaMaxCount=10]
   * @param {number} [options.persistentTickingAreaMaxChunks=100]
   * @param {number} [options.circleRadiusMin=0]
   * @param {number} [options.circleRadiusMax=4]
   * @param {boolean} [options.throwOnEmptyList=true]
   */
  constructor(options = {}) {
    this.config = {
      persistentTickingAreaMaxCount: options.persistentTickingAreaMaxCount ?? 10,
      persistentTickingAreaMaxChunks: options.persistentTickingAreaMaxChunks ?? 100,
      circleRadiusMin: options.circleRadiusMin ?? 0,
      circleRadiusMax: options.circleRadiusMax ?? 4,
      throwOnEmptyList: options.throwOnEmptyList ?? true,
    };
    /** @type {Map<string, object>} key = `${dimensionId}::${name.toLowerCase()}` */
    this._areas = new Map();
    this._autoSeq = 1;
    /** @type {Array<object>} */
    this.commandLog = [];
  }

  /**
   * Exports LevelDB-persistent tickingarea table snapshot (for BDS restart simulation).
   */
  exportSnapshot() {
    return {
      autoSeq: this._autoSeq,
      areas: Array.from(this._areas.values()).map((a) => ({ ...a })),
    };
  }

  /**
   * Restores LevelDB-persistent tickingarea table snapshot.
   * @param {{ autoSeq: number, areas: Array<object> }} snapshot
   */
  importSnapshot(snapshot) {
    this._areas.clear();
    this._autoSeq = snapshot?.autoSeq ?? 1;
    for (const area of snapshot?.areas ?? []) {
      const key = this._makeKey(area.dimensionId, area.name);
      this._areas.set(key, { ...area });
    }
  }

  /**
   * @param {string} dimensionId
   * @param {string} name
   * @returns {string}
   */
  _makeKey(dimensionId, name) {
    return `${dimensionId}::${name.toLowerCase()}`;
  }

  /**
   * Returns cloned array of all active ticking areas across all dimensions.
   */
  getAllAreas() {
    return Array.from(this._areas.values()).map((a) => ({ ...a }));
  }

  /**
   * Returns cloned array of active ticking areas in a specific dimension.
   * @param {string} dimensionId
   */
  getAreasInDimension(dimensionId) {
    const dim = normalizeDimensionId(dimensionId);
    if (!dim) return [];
    const out = [];
    for (const a of this._areas.values()) {
      if (a.dimensionId === dim) out.push({ ...a });
    }
    return out;
  }

  /**
   * Returns cloned record for a named ticking area in a dimension (case-insensitive).
   * @param {string} dimensionId
   * @param {string} name
   */
  getArea(dimensionId, name) {
    const dim = normalizeDimensionId(dimensionId);
    if (!dim || typeof name !== "string") return undefined;
    const hit = this._areas.get(this._makeKey(dim, name));
    return hit ? { ...hit } : undefined;
  }

  /**
   * Returns total active ticking areas globally across all dimensions.
   */
  getGlobalCount() {
    return this._areas.size;
  }

  /**
   * Checks whether chunk (cx, cz) in `dimensionId` is covered by any ticking area.
   * @param {string} dimensionId
   * @param {number} cx
   * @param {number} cz
   * @param {{ requirePreload?: boolean }} [opts]
   */
  isChunkCovered(dimensionId, cx, cz, opts = {}) {
    const dim = normalizeDimensionId(dimensionId);
    if (!dim) return false;
    for (const a of this._areas.values()) {
      if (a.dimensionId !== dim) continue;
      if (opts.requirePreload && !a.preload) continue;
      if (cx >= a.minCx && cx <= a.maxCx && cz >= a.minCz && cz <= a.maxCz) {
        return true;
      }
    }
    return false;
  }

  /**
   * Validates pre-dispatch command bans (leading slash, execute in, control chars)
   * and executes `/tickingarea` subcommands.
   *
   * @param {string} dimensionId
   * @param {string} rawCommand
   * @param {{ tick?: number, source?: string, originLocation?: {x:number,y:number,z:number} | null }} [ctx]
   * @returns {CommandResult}
   */
  execute(dimensionId, rawCommand, ctx = {}) {
    const tick = ctx.tick ?? 0;
    const source = ctx.source ?? "dimension";
    const originLocation = ctx.originLocation ?? null;
    const dim = normalizeDimensionId(dimensionId);

    const record = (ok, successCount, err) => {
      this.commandLog.push({
        tick,
        dimensionId: dim ?? String(dimensionId),
        source,
        command: String(rawCommand),
        ok,
        successCount,
        errorCode: err ? err.code ?? err.name : null,
        errorMessage: err ? err.message : null,
      });
    };

    try {
      if (!dim) {
        throw new CommandError(`Invalid dimension "${dimensionId}"`, "INVALID_DIMENSION");
      }
      if (typeof rawCommand !== "string" || rawCommand.trim().length === 0) {
        throw new CommandError("Syntax error: Empty command", "EMPTY_COMMAND");
      }

      // Ban leading slash (Bedrock 2.x Dimension.runCommand rule)
      if (/^\s*\//.test(rawCommand)) {
        throw new CommandError(
          'Syntax error: Unexpected "/" — Dimension.runCommand must not start with "/"',
          "LEADING_SLASH"
        );
      }

      // Ban control characters early
      if (/[\n\r\0]/.test(rawCommand)) {
        throw new CommandError("Syntax error: Unexpected control character in command", "CONTROL_CHAR");
      }

      // Ban cross-dimension `execute in ... tickingarea ...`
      if (/^\s*execute\b.*\bin\b.*\btickingarea\b/i.test(rawCommand)) {
        throw new CommandError(
          "Cross-dimension execute in ... tickingarea is not supported; invoke runCommand on the target Dimension directly",
          "EXECUTE_IN_FORBIDDEN"
        );
      }

      const tokens = tokenizeCommand(rawCommand);
      if (tokens.length === 0) {
        throw new CommandError("Syntax error: Empty command", "EMPTY_COMMAND");
      }

      const root = tokens[0].value.toLowerCase();
      if (root !== "tickingarea") {
        throw new CommandError(`Unknown command "${tokens[0].value}"`, "UNKNOWN_COMMAND");
      }

      if (tokens.length < 2) {
        throw new CommandError("Syntax error: Missing tickingarea subcommand", "MISSING_SUBCOMMAND");
      }

      const sub = tokens[1].value.toLowerCase();
      let result;
      switch (sub) {
        case "add":
          result = this._handleAdd(dim, tokens.slice(2), tick, originLocation);
          break;
        case "remove":
          result = this._handleRemove(dim, tokens.slice(2), originLocation);
          break;
        case "remove_all":
          result = this._handleRemoveAll(dim, tokens.slice(2));
          break;
        case "preload":
          result = this._handlePreload(dim, tokens.slice(2), originLocation);
          break;
        case "list":
          result = this._handleList(dim, tokens.slice(2));
          break;
        default:
          throw new CommandError(`Syntax error: Unknown tickingarea subcommand "${tokens[1].value}"`, "UNKNOWN_SUBCOMMAND");
      }

      record(true, result.successCount, null);
      return result;
    } catch (err) {
      record(false, 0, err);
      throw err;
    }
  }

  /**
   * Handles both `add <x1> <y1> <z1> <x2> <y2> <z2> [name] [preload]`
   * and `add circle <cx> <cy> <cz> <radius> [name] [preload]`.
   */
  _handleAdd(dim, args, tick, originLocation) {
    if (args.length === 0) {
      throw new CommandError("Syntax error: Missing arguments for tickingarea add", "MISSING_ARGS");
    }

    if (args[0].value.toLowerCase() === "circle" && !args[0].quoted) {
      // Overload 2: add circle <cx> <cy> <cz> <radius> [name] [preload]
      const rest = args.slice(1);
      if (rest.length < 4 || rest.length > 6) {
        throw new CommandError(
          "Syntax error: tickingarea add circle expects <cx> <cy> <cz> <radius> [name] [preload]",
          "ARG_COUNT"
        );
      }
      const cxBlock = parseCoordToken(rest[0], originLocation?.x ?? null, "x");
      parseCoordToken(rest[1], originLocation?.y ?? null, "y");
      const czBlock = parseCoordToken(rest[2], originLocation?.z ?? null, "z");

      if (rest[3].quoted || !/^[+-]?\d+$/.test(rest[3].value)) {
        throw new CommandError(`Syntax error: Circle radius must be an integer, got "${rest[3].value}"`, "INVALID_RADIUS");
      }
      const radius = Number(rest[3].value);
      if (
        !Number.isInteger(radius) ||
        radius < this.config.circleRadiusMin ||
        radius > this.config.circleRadiusMax
      ) {
        throw new CommandError(
          `Circle radius ${radius} out of bounds [${this.config.circleRadiusMin}..${this.config.circleRadiusMax}]`,
          "RADIUS_OUT_OF_BOUNDS"
        );
      }

      const name = rest[4] ? parseNameToken(rest[4]) : this._generateAutoName(dim);
      const preload = rest[5] ? parseBooleanToken(rest[5]) : false;

      const centerCx = blockToChunk(cxBlock);
      const centerCz = blockToChunk(czBlock);
      const minCx = centerCx - radius;
      const maxCx = centerCx + radius;
      const minCz = centerCz - radius;
      const maxCz = centerCz + radius;
      const chunkCount = (2 * radius + 1) * (2 * radius + 1);

      return this._commitNewArea({
        name,
        dimensionId: dim,
        type: "circle",
        minCx,
        maxCx,
        minCz,
        maxCz,
        centerCx,
        centerCz,
        radius,
        chunkCount,
        preload,
        createdAtTick: tick,
      });
    }

    // Overload 1: add <x1> <y1> <z1> <x2> <y2> <z2> [name] [preload]
    if (args.length < 6 || args.length > 8) {
      throw new CommandError(
        "Syntax error: tickingarea add expects <x1> <y1> <z1> <x2> <y2> <z2> [name] [preload]",
        "ARG_COUNT"
      );
    }

    const x1 = parseCoordToken(args[0], originLocation?.x ?? null, "x");
    parseCoordToken(args[1], originLocation?.y ?? null, "y");
    const z1 = parseCoordToken(args[2], originLocation?.z ?? null, "z");
    const x2 = parseCoordToken(args[3], originLocation?.x ?? null, "x");
    parseCoordToken(args[4], originLocation?.y ?? null, "y");
    const z2 = parseCoordToken(args[5], originLocation?.z ?? null, "z");

    const name = args[6] ? parseNameToken(args[6]) : this._generateAutoName(dim);
    const preload = args[7] ? parseBooleanToken(args[7]) : false;

    const minCx = blockToChunk(Math.min(x1, x2));
    const maxCx = blockToChunk(Math.max(x1, x2));
    const minCz = blockToChunk(Math.min(z1, z2));
    const maxCz = blockToChunk(Math.max(z1, z2));
    const chunkCount = (maxCx - minCx + 1) * (maxCz - minCz + 1);

    return this._commitNewArea({
      name,
      dimensionId: dim,
      type: "rect",
      minCx,
      maxCx,
      minCz,
      maxCz,
      chunkCount,
      preload,
      createdAtTick: tick,
    });
  }

  _commitNewArea(record) {
    if (record.chunkCount > this.config.persistentTickingAreaMaxChunks) {
      throw new CommandError(
        `Ticking area chunk count ${record.chunkCount} exceeds maximum ${this.config.persistentTickingAreaMaxChunks}`,
        "MAX_CHUNKS_EXCEEDED"
      );
    }
    if (this._areas.size >= this.config.persistentTickingAreaMaxCount) {
      throw new CommandError(
        `Maximum number of ticking areas (${this.config.persistentTickingAreaMaxCount}) already reached`,
        "MAX_AREAS_EXCEEDED"
      );
    }
    const key = this._makeKey(record.dimensionId, record.name);
    if (this._areas.has(key)) {
      throw new CommandError(
        `A ticking area named "${record.name}" already exists in ${record.dimensionId}`,
        "DUPLICATE_NAME"
      );
    }
    this._areas.set(key, record);
    return new CommandResult(1);
  }

  _generateAutoName(dim) {
    while (true) {
      const candidate = `area_${this._autoSeq++}`;
      if (!this._areas.has(this._makeKey(dim, candidate))) {
        return candidate;
      }
    }
  }

  /**
   * Overload 3: `remove <name>`
   * Overload 4: `remove <x> <y> <z>`
   */
  _handleRemove(dim, args, originLocation) {
    if (args.length === 1) {
      const name = parseNameToken(args[0]);
      const key = this._makeKey(dim, name);
      if (!this._areas.has(key)) {
        throw new CommandError(
          `No ticking area named "${name}" found in ${dim}`,
          "AREA_NOT_FOUND"
        );
      }
      this._areas.delete(key);
      return new CommandResult(1);
    }

    if (args.length === 3 && looksLikeCoord(args[0]) && looksLikeCoord(args[1]) && looksLikeCoord(args[2])) {
      const x = parseCoordToken(args[0], originLocation?.x ?? null, "x");
      parseCoordToken(args[1], originLocation?.y ?? null, "y");
      const z = parseCoordToken(args[2], originLocation?.z ?? null, "z");
      const cx = blockToChunk(x);
      const cz = blockToChunk(z);

      let removed = 0;
      for (const [key, area] of Array.from(this._areas.entries())) {
        if (
          area.dimensionId === dim &&
          cx >= area.minCx &&
          cx <= area.maxCx &&
          cz >= area.minCz &&
          cz <= area.maxCz
        ) {
          this._areas.delete(key);
          removed++;
        }
      }
      if (removed === 0) {
        throw new CommandError(`No ticking areas found at chunk (${cx}, ${cz}) in ${dim}`, "AREA_NOT_FOUND");
      }
      return new CommandResult(removed);
    }

    throw new CommandError("Syntax error: tickingarea remove expects <name> or <x> <y> <z>", "ARG_COUNT");
  }

  /**
   * Overload 5: `remove_all` (scoped strictly to target dimension).
   */
  _handleRemoveAll(dim, args) {
    if (args.length !== 0) {
      throw new CommandError("Syntax error: tickingarea remove_all accepts no arguments", "ARG_COUNT");
    }
    let removed = 0;
    for (const [key, area] of Array.from(this._areas.entries())) {
      if (area.dimensionId === dim) {
        this._areas.delete(key);
        removed++;
      }
    }
    if (removed === 0) {
      throw new CommandError(`No ticking areas exist in ${dim}`, "NO_AREAS_IN_DIMENSION");
    }
    return new CommandResult(removed);
  }

  /**
   * Overload 6: `preload <name> [true|false]` (omitting bool = NON-MUTATING QUERY MODE)
   * Overload 7: `preload <x> <y> <z> [true|false]`
   */
  _handlePreload(dim, args, originLocation) {
    if (args.length === 1 || args.length === 2) {
      const name = parseNameToken(args[0]);
      const key = this._makeKey(dim, name);
      const area = this._areas.get(key);
      if (!area) {
        throw new CommandError(`No ticking area named "${name}" found in ${dim}`, "AREA_NOT_FOUND");
      }
      if (args.length === 2) {
        area.preload = parseBooleanToken(args[1]);
      }
      return new CommandResult(1);
    }

    if (
      (args.length === 3 || args.length === 4) &&
      looksLikeCoord(args[0]) &&
      looksLikeCoord(args[1]) &&
      looksLikeCoord(args[2])
    ) {
      const x = parseCoordToken(args[0], originLocation?.x ?? null, "x");
      parseCoordToken(args[1], originLocation?.y ?? null, "y");
      const z = parseCoordToken(args[2], originLocation?.z ?? null, "z");
      const hasBool = args.length === 4;
      const newVal = hasBool ? parseBooleanToken(args[3]) : null;
      const cx = blockToChunk(x);
      const cz = blockToChunk(z);

      let matched = 0;
      for (const area of this._areas.values()) {
        if (
          area.dimensionId === dim &&
          cx >= area.minCx &&
          cx <= area.maxCx &&
          cz >= area.minCz &&
          cz <= area.maxCz
        ) {
          if (hasBool) area.preload = newVal;
          matched++;
        }
      }
      if (matched === 0) {
        throw new CommandError(`No ticking areas found at chunk (${cx}, ${cz}) in ${dim}`, "AREA_NOT_FOUND");
      }
      return new CommandResult(matched);
    }

    throw new CommandError(
      "Syntax error: tickingarea preload expects <name> [true|false] or <x> <y> <z> [true|false]",
      "ARG_COUNT"
    );
  }

  /**
   * Overload 8: `list` or `list all-dimensions`.
   * Returns CommandResult { successCount: N } with NO stdout string.
   */
  _handleList(dim, args) {
    let count = 0;
    if (args.length === 0) {
      for (const area of this._areas.values()) {
        if (area.dimensionId === dim) count++;
      }
    } else if (args.length === 1 && !args[0].quoted && args[0].value.toLowerCase() === "all-dimensions") {
      count = this._areas.size;
    } else {
      throw new CommandError("Syntax error: tickingarea list expects optional 'all-dimensions'", "ARG_COUNT");
    }

    if (count === 0 && this.config.throwOnEmptyList) {
      throw new CommandError("No ticking areas are currently being used", "NO_TICKING_AREAS");
    }
    return new CommandResult(count);
  }
}
