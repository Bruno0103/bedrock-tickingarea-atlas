#!/usr/bin/env node
/**
 * Bedrock TickingArea Atlas — Structural, Manifest, Script API, i18n, PNG & .mcaddon Validator
 * Pure Node.js 22 ESM, zero external dependencies.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".tga",
  ".jpg",
  ".jpeg",
  ".ogg",
  ".fsb",
  ".wav",
  ".mp3",
  ".bin",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
]);

const BANNED_JS_PATTERNS = [
  {
    id: "banned-api:runCommandAsync",
    re: /\brunCommandAsync\b/g,
    reason: "runCommandAsync was removed in @minecraft/server 2.0.0; use synchronous runCommand()",
  },
  {
    id: "banned-api:isOp-call",
    re: /\bisOp\s*\(/g,
    reason: "player.isOp() was removed in @minecraft/server 2.0.0; use playerPermissionLevel / commandPermissionLevel",
  },
  {
    id: "banned-api:isOp-prop",
    re: /\.isOp\b/g,
    reason: "player.isOp was removed in @minecraft/server 2.0.0; use playerPermissionLevel / commandPermissionLevel",
  },
  {
    id: "banned-api:worldInitialize",
    re: /\bworldInitialize\b/g,
    reason: "worldInitialize was removed in @minecraft/server 2.0.0; use system.beforeEvents.startup + world.afterEvents.worldLoad",
  },
  {
    id: "banned-api:system-events",
    re: /\bsystem\.events\b/g,
    reason: "system.events is a removed 1.x legacy namespace",
  },
  {
    id: "banned-api:tickingAreaManager",
    re: /\btickingAreaManager\b/g,
    reason: "world.tickingAreaManager is forbidden by exclusive-/tickingarea architecture",
  },
  {
    id: "banned-api:leading-slash-runCommand",
    re: /\.runCommand\s*\(\s*["'`]\s*\//g,
    reason: "Leading slash in runCommand(\"/...\") throws CommandError on Bedrock 26.70",
  },
];

const FORBIDDEN_UI_FILES = new Set([
  "rp/ui/hud_screen.json",
  "rp/ui/server_form.json",
]);

/**
 * Check if a relative path contains junk/hidden/unsafe segments.
 * @param {string} relPath
 * @returns {string | null} reason or null if clean
 */
function checkPathHygiene(relPath) {
  if (!relPath || typeof relPath !== "string") return "Empty path";
  if (relPath.includes("\\")) return "Backslash separator forbidden";
  if (relPath.startsWith("/") || relPath.startsWith("./")) {
    return "Leading '/' or './' forbidden";
  }
  const trimmed = relPath.endsWith("/") ? relPath.slice(0, -1) : relPath;
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      return `Unsafe path segment '${seg}'`;
    }
    const lower = seg.toLowerCase();
    if (seg.startsWith(".")) {
      return `Hidden file/folder '${seg}' forbidden`;
    }
    if (
      lower === "__macosx" ||
      lower === "thumbs.db" ||
      lower === "desktop.ini" ||
      lower.endsWith(".bak") ||
      lower.endsWith(".tmp") ||
      seg.endsWith("~")
    ) {
      return `Junk entry '${seg}' forbidden`;
    }
  }
  return null;
}

/**
 * Pure Node PKZIP Central-Directory parser.
 * Verifies EOCD, Central Directory, Local Headers, compression methods (0/8), sizes, and CRC-32.
 * @param {Buffer} buf
 * @returns {{ files: Map<string, Buffer>, errors: Array<{check:string, file?:string, message:string}>, entryCount: number }}
 */
export function parseZipBuffer(buf) {
  const files = new Map();
  const errors = [];

  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    errors.push({ check: "mcaddon-zip", message: "Archive is smaller than 22 bytes (not a valid ZIP)" });
    return { files, errors, entryCount: 0 };
  }

  // Locate EOCD backwards (signature 0x06054b50)
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let pos = buf.length - 22; pos >= minPos; pos--) {
    if (buf.readUInt32LE(pos) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (commentLen === buf.length - (pos + 22)) {
        eocd = pos;
        break;
      }
    }
  }
  if (eocd < 0) {
    errors.push({ check: "mcaddon-zip", message: "End of Central Directory (EOCD) signature not found" });
    return { files, errors, entryCount: 0 };
  }

  const diskNum = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  if (diskNum !== 0 || cdDisk !== 0) {
    errors.push({ check: "mcaddon-zip", message: "Multi-disk ZIP archives are not supported" });
    return { files, errors, entryCount: 0 };
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    errors.push({ check: "mcaddon-zip", message: "ZIP64 sentinel detected; standard PKZIP 2.0 archive required" });
    return { files, errors, entryCount: 0 };
  }
  if (cdOffset + cdSize > eocd) {
    errors.push({
      check: "mcaddon-zip",
      message: `Central Directory range [${cdOffset}, ${cdOffset + cdSize}) exceeds EOCD offset ${eocd}`,
    });
    return { files, errors, entryCount: 0 };
  }

  const seenNames = new Set();
  let off = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (off + 46 > cdOffset + cdSize) {
      errors.push({ check: "mcaddon-zip", message: `Truncated Central Directory entry #${i}` });
      break;
    }
    const sig = buf.readUInt32LE(off);
    if (sig !== 0x02014b50) {
      errors.push({ check: "mcaddon-zip", message: `Invalid Central Directory signature 0x${sig.toString(16)} at offset ${off}` });
      break;
    }
    const method = buf.readUInt16LE(off + 10);
    const expectedCrc = buf.readUInt32LE(off + 16) >>> 0;
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localHeaderOffset = buf.readUInt32LE(off + 42);

    if (off + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      errors.push({ check: "mcaddon-zip", message: `Entry #${i} metadata exceeds Central Directory bounds` });
      break;
    }
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    off += 46 + nameLen + extraLen + commentLen;

    const hygieneErr = checkPathHygiene(name);
    if (hygieneErr) {
      errors.push({ check: "mcaddon-path", file: name, message: hygieneErr });
      continue;
    }
    if (seenNames.has(name)) {
      errors.push({ check: "mcaddon-path", file: name, message: "Duplicate ZIP entry name" });
      continue;
    }
    seenNames.add(name);

    if (!name.startsWith("BP/") && !name.startsWith("RP/")) {
      errors.push({
        check: "mcaddon-layout",
        file: name,
        message: "Stray entry outside BP/ or RP/ root folders",
      });
      continue;
    }

    if (name.endsWith("/")) {
      continue;
    }

    if (localHeaderOffset + 30 > buf.length) {
      errors.push({ check: "mcaddon-zip", file: name, message: "Local File Header offset out of bounds" });
      continue;
    }
    const lhSig = buf.readUInt32LE(localHeaderOffset);
    if (lhSig !== 0x04034b50) {
      errors.push({
        check: "mcaddon-zip",
        file: name,
        message: `Invalid Local File Header signature 0x${lhSig.toString(16)}`,
      });
      continue;
    }
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > buf.length) {
      errors.push({ check: "mcaddon-zip", file: name, message: "Compressed data exceeds archive length" });
      continue;
    }
    const compBuf = buf.subarray(dataStart, dataEnd);
    let raw;
    try {
      if (method === 0) {
        raw = Buffer.from(compBuf);
      } else if (method === 8) {
        raw = zlib.inflateRawSync(compBuf);
      } else {
        errors.push({
          check: "mcaddon-zip",
          file: name,
          message: `Unsupported ZIP compression method ${method} (only 0=STORE and 8=DEFLATE supported)`,
        });
        continue;
      }
    } catch (err) {
      errors.push({
        check: "mcaddon-zip",
        file: name,
        message: `Failed to decompress entry: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (raw.length !== uncompSize) {
      errors.push({
        check: "mcaddon-zip",
        file: name,
        message: `Decompressed size mismatch: got ${raw.length}, expected ${uncompSize}`,
      });
      continue;
    }
    const actualCrc = zlib.crc32(raw) >>> 0;
    if (actualCrc !== expectedCrc) {
      errors.push({
        check: "mcaddon-zip",
        file: name,
        message: `CRC-32 mismatch: got 0x${actualCrc.toString(16)}, expected 0x${expectedCrc.toString(16)}`,
      });
      continue;
    }

    files.set(name, raw);
  }

  return { files, errors, entryCount: totalEntries };
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "yield",
  "await",
  "new",
  "else",
  "do",
  "export",
  "default",
  "instanceof",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

function isIdentStart(ch) {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

function isIdentPart(ch) {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

/**
 * Strip JS single-line and block comments while preserving string literals,
 * RegExp literals (with character classes & escapes), nested template literal
 * `${...}` expressions, and exact line numbers.
 * @param {string} source
 * @returns {string}
 */
export function stripJsComments(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  // States: 'code' | 'single' | 'double' | 'template' | 'regex' | 'line_comment' | 'block_comment'
  let state = "code";
  let inCharClass = false;
  // Tracks whether a `/` (not `//` or `/*`) in `code` state begins a RegExp literal
  let canStartRegex = true;
  let prevWasDot = false;
  let lastControlKeyword = false;
  /** @type {boolean[]} */
  const parenStack = [];
  /** @type {number[]} */
  const templateStack = [];

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : "";

    if (state === "code") {
      // Comments (always take precedence over regex/division)
      if (ch === "/" && next === "/") {
        state = "line_comment";
        out += "  ";
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        state = "block_comment";
        out += "  ";
        i += 2;
        continue;
      }

      // Whitespace preserves token context
      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v") {
        out += ch;
        i++;
        continue;
      }

      // String & template literals
      if (ch === "'") {
        state = "single";
        out += ch;
        i++;
        continue;
      }
      if (ch === '"') {
        state = "double";
        out += ch;
        i++;
        continue;
      }
      if (ch === "`") {
        state = "template";
        out += ch;
        i++;
        continue;
      }

      // RegExp literal vs division operator
      if (ch === "/") {
        out += ch;
        i++;
        if (canStartRegex) {
          state = "regex";
          inCharClass = false;
          prevWasDot = false;
          lastControlKeyword = false;
        } else {
          canStartRegex = true;
          prevWasDot = false;
          lastControlKeyword = false;
        }
        continue;
      }

      // Identifiers & keywords
      if (isIdentStart(ch)) {
        const start = i;
        i++;
        while (i < n && isIdentPart(source[i])) i++;
        const word = source.slice(start, i);
        out += word;
        if (!prevWasDot && REGEX_PREFIX_KEYWORDS.has(word)) {
          canStartRegex = true;
          lastControlKeyword = false;
        } else if (!prevWasDot && CONTROL_PAREN_KEYWORDS.has(word)) {
          canStartRegex = false;
          lastControlKeyword = true;
        } else {
          canStartRegex = false;
          lastControlKeyword = false;
        }
        prevWasDot = false;
        continue;
      }

      // Numeric literals
      if (ch >= "0" && ch <= "9") {
        const start = i;
        i++;
        while (i < n && isIdentPart(source[i])) {
          // Handle scientific notation exponent sign (e.g. 1e+5, 1E-3)
          if (
            (source[i] === "e" || source[i] === "E") &&
            i + 1 < n &&
            (source[i + 1] === "+" || source[i + 1] === "-")
          ) {
            i += 2;
            continue;
          }
          i++;
        }
        out += source.slice(start, i);
        canStartRegex = false;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }

      // Multi-char operators that affect regex/division disambiguation
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
        out += ch + next;
        i += 2;
        // Postfix ++/-- keeps canStartRegex=false (e.g., x++ / 2); prefix keeps true
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === "=" && next === ">") {
        out += "=>";
        i += 2;
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }

      // Grouping & template interpolation braces
      if (ch === "(") {
        parenStack.push(lastControlKeyword);
        out += ch;
        i++;
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === ")") {
        const isControlParen = parenStack.length > 0 ? parenStack.pop() : false;
        out += ch;
        i++;
        canStartRegex = Boolean(isControlParen);
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === "{") {
        if (templateStack.length > 0) {
          templateStack[templateStack.length - 1]++;
        }
        out += ch;
        i++;
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === "}") {
        out += ch;
        i++;
        if (templateStack.length > 0) {
          if (templateStack[templateStack.length - 1] === 0) {
            templateStack.pop();
            state = "template";
            prevWasDot = false;
            lastControlKeyword = false;
            continue;
          }
          templateStack[templateStack.length - 1]--;
        }
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === "[") {
        out += ch;
        i++;
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === "]") {
        out += ch;
        i++;
        canStartRegex = false;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === ".") {
        out += ch;
        i++;
        canStartRegex = false;
        prevWasDot = true;
        lastControlKeyword = false;
        continue;
      }

      // Remaining punctuation/operators that can precede a regex literal
      if (",;:?=!&|^~+-*%<>".includes(ch)) {
        out += ch;
        i++;
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }

      out += ch;
      i++;
      prevWasDot = false;
      lastControlKeyword = false;
    } else if (state === "line_comment") {
      if (ch === "\n") {
        state = "code";
        out += "\n";
      } else if (ch === "\r") {
        out += "\r";
      } else {
        out += " ";
      }
      i++;
    } else if (state === "block_comment") {
      if (ch === "*" && next === "/") {
        state = "code";
        out += "  ";
        i += 2;
        continue;
      }
      out += ch === "\n" || ch === "\r" ? ch : " ";
      i++;
    } else if (state === "single" || state === "double") {
      const quote = state === "single" ? "'" : '"';
      if (ch === "\\" && i + 1 < n) {
        out += ch + next;
        i += 2;
        continue;
      }
      out += ch;
      i++;
      if (ch === quote) {
        state = "code";
        canStartRegex = false;
        prevWasDot = false;
        lastControlKeyword = false;
      }
    } else if (state === "template") {
      if (ch === "\\" && i + 1 < n) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === "$" && next === "{") {
        templateStack.push(0);
        out += "${";
        i += 2;
        state = "code";
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      out += ch;
      i++;
      if (ch === "`") {
        state = "code";
        canStartRegex = false;
        prevWasDot = false;
        lastControlKeyword = false;
      }
    } else if (state === "regex") {
      if (ch === "\n" || ch === "\r") {
        // Defensive recovery: JS RegExp literals cannot span newlines
        out += ch;
        i++;
        state = "code";
        inCharClass = false;
        canStartRegex = true;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      if (ch === "\\" && i + 1 < n) {
        if (next === "\n" || next === "\r") {
          out += ch;
          i++;
          continue;
        }
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === "[" && !inCharClass) {
        inCharClass = true;
        out += ch;
        i++;
        continue;
      }
      if (ch === "]" && inCharClass) {
        inCharClass = false;
        out += ch;
        i++;
        continue;
      }
      if (ch === "/" && !inCharClass) {
        out += ch;
        i++;
        // Consume optional RegExp flags
        while (i < n && ((source[i] >= "a" && source[i] <= "z") || (source[i] >= "A" && source[i] <= "Z"))) {
          out += source[i];
          i++;
        }
        state = "code";
        canStartRegex = false;
        prevWasDot = false;
        lastControlKeyword = false;
        continue;
      }
      out += ch;
      i++;
    }
  }
  return out;
}

/**
 * Pure Node PNG IHDR/IEND header parser.
 * @param {Buffer} buf
 * @returns {{ valid: boolean, width?: number, height?: number, bitDepth?: number, colorType?: number, error?: string }}
 */
export function parsePngHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) {
    return { valid: false, error: "File too small to be a valid PNG (<33 bytes)" };
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) {
    return { valid: false, error: "Invalid PNG magic signature" };
  }
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrType = buf.subarray(12, 16).toString("ascii");
  if (ihdrLen !== 13 || ihdrType !== "IHDR") {
    return { valid: false, error: `Invalid IHDR chunk (len=${ihdrLen}, type=${ihdrType})` };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (width === 0 || height === 0) {
    return { valid: false, error: `Invalid PNG dimensions ${width}x${height}` };
  }
  // Verify trailing IEND chunk (last 12 bytes: 0x00000000 + "IEND" + CRC)
  if (buf.length < 45) {
    return { valid: false, error: "PNG missing IEND chunk" };
  }
  const iendType = buf.subarray(buf.length - 8, buf.length - 4).toString("ascii");
  if (iendType !== "IEND") {
    return { valid: false, error: `Missing trailing IEND chunk (found '${iendType}')` };
  }
  return { valid: true, width, height, bitDepth, colorType };
}

/**
 * Parse a Bedrock .lang file.
 * @param {string} text
 * @returns {{ keys: Map<string, string>, errors: Array<{ line: number, message: string }>, warnings: Array<{ line: number, message: string }> }}
 */
export function parseLangFile(text) {
  const keys = new Map();
  const errors = [];
  const warnings = [];
  const lines = text.split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    let raw = lines[idx];
    if (idx === 0 && raw.startsWith("\uFEFF")) {
      errors.push({ line: 1, message: "UTF-8 BOM is not allowed in .lang files" });
      raw = raw.slice(1);
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("##") || trimmed.startsWith("#")) {
      continue;
    }
    // Strip inline Bedrock comment (## ...)
    const commentIdx = raw.indexOf("##");
    const effective = commentIdx >= 0 ? raw.slice(0, commentIdx) : raw;
    if (!effective.trim()) continue;

    const eqIdx = effective.indexOf("=");
    if (eqIdx <= 0) {
      errors.push({ line: lineNo, message: `Malformed .lang line (missing key=value): '${trimmed}'` });
      continue;
    }
    const key = effective.slice(0, eqIdx).trim();
    const value = effective.slice(eqIdx + 1).trim();
    if (!key) {
      errors.push({ line: lineNo, message: "Empty translation key" });
      continue;
    }
    if (keys.has(key)) {
      errors.push({ line: lineNo, message: `Duplicate translation key '${key}'` });
      continue;
    }
    if (!value) {
      warnings.push({ line: lineNo, message: `Empty translation value for key '${key}'` });
    }
    keys.set(key, value);
  }

  return { keys, errors, warnings };
}

function isVersionTuple(val) {
  return (
    Array.isArray(val) &&
    val.length === 3 &&
    val.every((n) => Number.isInteger(n) && n >= 0)
  );
}

function versionTuplesEqual(a, b) {
  return isVersionTuple(a) && isVersionTuple(b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Validate a VirtualPackFS Map<string, Buffer> (keys starting with "BP/" or "RP/").
 * @param {Map<string, Buffer>} files
 * @param {{ mode?: 'workspace'|'mcaddon', strict?: boolean, allowIncomplete?: boolean, preErrors?: Array<any>, preWarnings?: Array<any> }} [options]
 */
export function validateVirtualPack(files, options = {}) {
  const mode = options.mode ?? "workspace";
  const strict = Boolean(options.strict);
  const allowIncomplete = Boolean(options.allowIncomplete);
  const errors = [...(options.preErrors ?? [])];
  const warnings = [...(options.preWarnings ?? [])];

  const addError = (check, message, file, line) => {
    const issue = { check, message };
    if (file !== undefined) issue.file = file;
    if (line !== undefined) issue.line = line;
    errors.push(issue);
  };
  const addWarn = (check, message, file, line) => {
    const issue = { check, message };
    if (file !== undefined) issue.file = file;
    if (line !== undefined) issue.line = line;
    warnings.push(issue);
  };
  const addStageIssue = (isError, check, message, file) => {
    if (isError) addError(check, message, file);
    else addWarn(check, message, file);
  };

  // --- Check (f): Parse every .json file (reject BOM) ---
  const parsedJson = new Map();
  for (const [rel, buf] of files.entries()) {
    if (!rel.toLowerCase().endsWith(".json")) continue;
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      addError("json-bom", "UTF-8 BOM is forbidden in JSON files", rel, 1);
      continue;
    }
    try {
      parsedJson.set(rel, JSON.parse(buf.toString("utf8")));
    } catch (err) {
      addError(
        "json-parse",
        `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        rel
      );
    }
  }

  // --- Check (a): BP & RP manifest.json presence & schema ---
  const bpManifestPath = "BP/manifest.json";
  const rpManifestPath = "RP/manifest.json";
  const bp = parsedJson.get(bpManifestPath);
  const rp = parsedJson.get(rpManifestPath);

  if (!files.has(bpManifestPath)) {
    addError("manifest-presence", "Missing required Behavior Pack manifest.json", bpManifestPath);
  } else if (!bp || typeof bp !== "object" || Array.isArray(bp)) {
    addError("manifest-schema", "BP/manifest.json must parse to a JSON object", bpManifestPath);
  }

  if (!files.has(rpManifestPath)) {
    addError("manifest-presence", "Missing required Resource Pack manifest.json", rpManifestPath);
  } else if (!rp || typeof rp !== "object" || Array.isArray(rp)) {
    addError("manifest-schema", "RP/manifest.json must parse to a JSON object", rpManifestPath);
  }

  const validateManifestCommon = (m, filePath, label) => {
    if (!m || typeof m !== "object" || Array.isArray(m)) return;
    if (m.format_version !== 2) {
      addError("manifest-schema", `${label} format_version must be integer 2 (got ${JSON.stringify(m.format_version)})`, filePath);
    }
    const hdr = m.header;
    if (!hdr || typeof hdr !== "object" || Array.isArray(hdr)) {
      addError("manifest-schema", `${label} header object is missing`, filePath);
    } else {
      if (typeof hdr.name !== "string" || hdr.name.trim().length === 0) {
        addError("manifest-schema", `${label} header.name must be a non-empty string`, filePath);
      }
      if (typeof hdr.description !== "string" || hdr.description.trim().length === 0) {
        addError("manifest-schema", `${label} header.description must be a non-empty string`, filePath);
      }
      if (typeof hdr.uuid !== "string" || !UUID_V4_RE.test(hdr.uuid)) {
        addError("uuid-v4", `${label} header.uuid must be a valid RFC 4122 UUIDv4 (got ${JSON.stringify(hdr.uuid)})`, filePath);
      }
      if (!isVersionTuple(hdr.version)) {
        addError("manifest-schema", `${label} header.version must be a 3-integer array [major, minor, patch]`, filePath);
      }
      if (!versionTuplesEqual(hdr.min_engine_version, [1, 26, 70])) {
        addError(
          "manifest-engine",
          `${label} header.min_engine_version must equal [1, 26, 70] (got ${JSON.stringify(hdr.min_engine_version)})`,
          filePath
        );
      }
    }

    const meta = m.metadata;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      addError("manifest-metadata", `${label} metadata object is required`, filePath);
    } else {
      if (meta.product_type !== "addon") {
        addError("manifest-metadata", `${label} metadata.product_type must be "addon"`, filePath);
      }
      if (
        !Array.isArray(meta.authors) ||
        meta.authors.length === 0 ||
        !meta.authors.every((a) => typeof a === "string" && a.trim().length > 0)
      ) {
        addError("manifest-metadata", `${label} metadata.authors must be a non-empty array of strings`, filePath);
      }
      if (typeof meta.url !== "string" || meta.url.trim().length === 0) {
        addError("manifest-metadata", `${label} metadata.url must be a non-empty string`, filePath);
      }
    }

    if (
      m.capabilities !== undefined &&
      (!Array.isArray(m.capabilities) || m.capabilities.length > 0)
    ) {
      addError(
        "manifest-capabilities",
        `${label} capabilities must be omitted or an empty array (got ${JSON.stringify(m.capabilities)})`,
        filePath
      );
    }
  };

  validateManifestCommon(bp, bpManifestPath, "BP");
  validateManifestCommon(rp, rpManifestPath, "RP");

  // --- Check (b) & (c): UUID uniqueness, required modules, mutual BP<->RP dependencies ---
  const uuidRegistry = new Map(); // lowerUuid -> location
  const registerUniqueUuid = (uuid, location, filePath) => {
    if (typeof uuid !== "string" || !UUID_V4_RE.test(uuid)) {
      addError("uuid-v4", `Invalid UUIDv4 at ${location}: ${JSON.stringify(uuid)}`, filePath);
      return;
    }
    const lower = uuid.toLowerCase();
    if (uuidRegistry.has(lower)) {
      addError(
        "uuid-unique",
        `Duplicate UUID ${uuid} at ${location} (already used at ${uuidRegistry.get(lower)})`,
        filePath
      );
    } else {
      uuidRegistry.set(lower, location);
    }
  };

  let declaredScriptEntry = null;

  if (bp && typeof bp === "object" && !Array.isArray(bp)) {
    if (bp.header?.uuid) registerUniqueUuid(bp.header.uuid, "BP.header.uuid", bpManifestPath);

    if (!Array.isArray(bp.modules) || bp.modules.length === 0) {
      addError("manifest-modules", "BP.modules must be a non-empty array", bpManifestPath);
    } else {
      let dataCount = 0;
      let scriptCount = 0;
      bp.modules.forEach((mod, idx) => {
        const loc = `BP.modules[${idx}]`;
        if (!mod || typeof mod !== "object") {
          addError("manifest-modules", `${loc} must be an object`, bpManifestPath);
          return;
        }
        registerUniqueUuid(mod.uuid, `${loc}.uuid`, bpManifestPath);
        if (!isVersionTuple(mod.version)) {
          addError("manifest-modules", `${loc}.version must be a 3-integer array`, bpManifestPath);
        }
        if (mod.type === "data") dataCount++;
        if (mod.type === "script") {
          scriptCount++;
          if (mod.language !== "javascript") {
            addError("manifest-modules", `${loc}.language must be "javascript"`, bpManifestPath);
          }
          if (mod.entry !== "scripts/main.js") {
            addError("manifest-modules", `${loc}.entry must be "scripts/main.js" (got ${JSON.stringify(mod.entry)})`, bpManifestPath);
          }
          declaredScriptEntry = typeof mod.entry === "string" ? mod.entry : null;
        }
      });
      if (dataCount < 1) {
        addError("manifest-modules", "BP.modules must declare a 'data' module", bpManifestPath);
      }
      if (scriptCount !== 1) {
        addError("manifest-modules", `BP.modules must declare exactly 1 'script' module (found ${scriptCount})`, bpManifestPath);
      }
    }
  }

  if (rp && typeof rp === "object" && !Array.isArray(rp)) {
    if (rp.header?.uuid) registerUniqueUuid(rp.header.uuid, "RP.header.uuid", rpManifestPath);

    if (!Array.isArray(rp.modules) || rp.modules.length === 0) {
      addError("manifest-modules", "RP.modules must be a non-empty array", rpManifestPath);
    } else {
      let resCount = 0;
      rp.modules.forEach((mod, idx) => {
        const loc = `RP.modules[${idx}]`;
        if (!mod || typeof mod !== "object") {
          addError("manifest-modules", `${loc} must be an object`, rpManifestPath);
          return;
        }
        registerUniqueUuid(mod.uuid, `${loc}.uuid`, rpManifestPath);
        if (!isVersionTuple(mod.version)) {
          addError("manifest-modules", `${loc}.version must be a 3-integer array`, rpManifestPath);
        }
        if (mod.type === "resources") resCount++;
      });
      if (resCount < 1) {
        addError("manifest-modules", "RP.modules must declare a 'resources' module", rpManifestPath);
      }
    }
  }

  // --- Check (d): Dependencies & Zero prerelease policy ---
  const checkDepPrerelease = (ver, loc, filePath) => {
    if (typeof ver === "string" && /-(beta|alpha|rc)\b/i.test(ver)) {
      addError("zero-beta", `Prerelease dependency version forbidden at ${loc}: "${ver}"`, filePath);
    }
  };

  if (bp && typeof bp === "object" && !Array.isArray(bp)) {
    const deps = Array.isArray(bp.dependencies) ? bp.dependencies : [];
    let hasServer = false;
    let hasServerUi = false;
    let linksRp = false;

    deps.forEach((dep, idx) => {
      const loc = `BP.dependencies[${idx}]`;
      if (!dep || typeof dep !== "object") {
        addError("manifest-deps", `${loc} must be an object`, bpManifestPath);
        return;
      }
      checkDepPrerelease(dep.version, loc, bpManifestPath);
      if (dep.uuid !== undefined) {
        if (typeof dep.uuid !== "string" || !UUID_V4_RE.test(dep.uuid)) {
          addError("uuid-v4", `Invalid dependency UUIDv4 at ${loc}`, bpManifestPath);
        } else if (
          rp?.header?.uuid &&
          dep.uuid.toLowerCase() === rp.header.uuid.toLowerCase() &&
          versionTuplesEqual(dep.version, rp.header.version)
        ) {
          linksRp = true;
        }
      }
      if (dep.module_name === "@minecraft/server") {
        if (dep.version === "2.3.0") hasServer = true;
        else addError("script-api-version", `@minecraft/server must be pinned to "2.3.0" (got ${JSON.stringify(dep.version)})`, bpManifestPath);
      }
      if (dep.module_name === "@minecraft/server-ui") {
        if (dep.version === "2.0.0") hasServerUi = true;
        else addError("script-api-version", `@minecraft/server-ui must be pinned to "2.0.0" (got ${JSON.stringify(dep.version)})`, bpManifestPath);
      }
    });

    if (!hasServer) {
      addError("script-api-version", 'BP.dependencies must include { module_name: "@minecraft/server", version: "2.3.0" }', bpManifestPath);
    }
    if (!hasServerUi) {
      addError("script-api-version", 'BP.dependencies must include { module_name: "@minecraft/server-ui", version: "2.0.0" }', bpManifestPath);
    }
    if (rp?.header?.uuid && !linksRp) {
      addError("pack-linkage", "BP.dependencies must reference RP.header.uuid with matching RP.header.version", bpManifestPath);
    }
  }

  if (rp && typeof rp === "object" && !Array.isArray(rp)) {
    const deps = Array.isArray(rp.dependencies) ? rp.dependencies : [];
    let linksBp = false;
    deps.forEach((dep, idx) => {
      const loc = `RP.dependencies[${idx}]`;
      if (!dep || typeof dep !== "object") {
        addError("manifest-deps", `${loc} must be an object`, rpManifestPath);
        return;
      }
      checkDepPrerelease(dep.version, loc, rpManifestPath);
      if (dep.module_name !== undefined) {
        addError("manifest-deps", `RP.dependencies must not declare script module '${dep.module_name}'`, rpManifestPath);
      }
      if (dep.uuid !== undefined) {
        if (typeof dep.uuid !== "string" || !UUID_V4_RE.test(dep.uuid)) {
          addError("uuid-v4", `Invalid dependency UUIDv4 at ${loc}`, rpManifestPath);
        } else if (
          bp?.header?.uuid &&
          dep.uuid.toLowerCase() === bp.header.uuid.toLowerCase() &&
          versionTuplesEqual(dep.version, bp.header.version)
        ) {
          linksBp = true;
        }
      }
    });
    if (bp?.header?.uuid && !linksBp) {
      addError("pack-linkage", "RP.dependencies must reference BP.header.uuid with matching BP.header.version", rpManifestPath);
    }
  }

  // Global zero prerelease (-beta / -alpha / -rc) scan across all text files in packs/
  const betaTokenRe = /-beta/gi;
  const prereleaseTokenRe = /(?:^|[\s"'`:,\[(\d.])-(alpha|rc)(?=$|[^a-zA-Z_])/gi;
  for (const [rel, buf] of files.entries()) {
    const ext = path.extname(rel).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) continue;
    const text = buf.toString("utf8");
    betaTokenRe.lastIndex = 0;
    const betaMatch = betaTokenRe.exec(text);
    if (betaMatch) {
      addError(
        "zero-beta",
        `Forbidden '-beta' token found in pack file`,
        rel,
        lineNumberAt(text, betaMatch.index)
      );
    }
    prereleaseTokenRe.lastIndex = 0;
    const preMatch = prereleaseTokenRe.exec(text);
    if (preMatch) {
      const dashOffset = preMatch.index + preMatch[0].indexOf("-");
      const token = `-${preMatch[1].toLowerCase()}`;
      addError(
        "zero-beta",
        `Forbidden '${token}' prerelease token found in pack file`,
        rel,
        lineNumberAt(text, dashOffset)
      );
    }
  }

  // --- Check (e) & (g): Banned JS APIs, Zero JSON UI overrides, ESM syntax check ---
  for (const rel of files.keys()) {
    if (FORBIDDEN_UI_FILES.has(rel.toLowerCase())) {
      addError("zero-json-ui", `Forbidden JSON UI override detected: ${rel}`, rel);
    }
  }

  const entryPath = declaredScriptEntry ? `BP/${declaredScriptEntry}` : "BP/scripts/main.js";
  const requireEntry = strict || (mode === "mcaddon" && !allowIncomplete);
  if (!files.has(entryPath)) {
    addStageIssue(
      requireEntry,
      "script-entry",
      `Declared script entry '${entryPath}' is missing`,
      entryPath
    );
  }

  let jsChecked = 0;
  for (const [rel, buf] of files.entries()) {
    if (!rel.startsWith("BP/scripts/")) continue;
    const lower = rel.toLowerCase();
    if (!lower.endsWith(".js") && !lower.endsWith(".mjs")) continue;
    jsChecked++;

    const rawText = buf.toString("utf8");
    const stripped = stripJsComments(rawText);

    for (const rule of BANNED_JS_PATTERNS) {
      rule.re.lastIndex = 0;
      let match;
      while ((match = rule.re.exec(stripped)) !== null) {
        addError(rule.id, rule.reason, rel, lineNumberAt(stripped, match.index));
      }
    }

    const res = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: rawText,
      encoding: "utf8",
    });
    if (res.status !== 0) {
      addError("js-syntax", `ESM syntax error: ${(res.stderr || "unknown syntax error").trim()}`, rel);
    }
  }

  // --- Check (h): i18n .lang key parity & languages.json ---
  const checkPackTexts = (packName, manifestObj) => {
    const prefix = `${packName}/texts/`;
    const hasAnyText = [...files.keys()].some((k) => k.startsWith(prefix));
    if (!hasAnyText) {
      addStageIssue(
        strict,
        "i18n-presence",
        `Missing ${prefix} localization directory (languages.json, en_US.lang, pt_BR.lang)`,
        prefix
      );
      return;
    }

    const langsPath = `${prefix}languages.json`;
    if (!files.has(langsPath)) {
      addError("i18n-languages", `Missing ${langsPath}`, langsPath);
      return;
    }
    const langs = parsedJson.get(langsPath);
    if (!Array.isArray(langs) || !langs.every((l) => typeof l === "string")) {
      addError("i18n-languages", `${langsPath} must be a JSON array of locale strings`, langsPath);
      return;
    }
    for (const requiredLocale of ["en_US", "pt_BR"]) {
      if (!langs.includes(requiredLocale)) {
        addError("i18n-languages", `${langsPath} must include "${requiredLocale}"`, langsPath);
      }
    }

    const parsedLocales = new Map();
    for (const locale of langs) {
      const langFile = `${prefix}${locale}.lang`;
      if (!files.has(langFile)) {
        addError("i18n-file", `Missing locale file '${langFile}' listed in languages.json`, langFile);
        continue;
      }
      const parsed = parseLangFile(files.get(langFile).toString("utf8"));
      for (const e of parsed.errors) addError("i18n-syntax", e.message, langFile, e.line);
      for (const w of parsed.warnings) addWarn("i18n-empty", w.message, langFile, w.line);
      parsedLocales.set(locale, parsed.keys);

      if (manifestObj?.header?.name === "pack.name" && !parsed.keys.has("pack.name")) {
        addError("i18n-manifest-key", `Manifest references "pack.name" but key is missing in ${langFile}`, langFile);
      }
      if (manifestObj?.header?.description === "pack.description" && !parsed.keys.has("pack.description")) {
        addError("i18n-manifest-key", `Manifest references "pack.description" but key is missing in ${langFile}`, langFile);
      }
    }

    if (parsedLocales.has("en_US") && parsedLocales.has("pt_BR")) {
      const enKeys = parsedLocales.get("en_US");
      const ptKeys = parsedLocales.get("pt_BR");
      const missingInPt = [...enKeys.keys()].filter((k) => !ptKeys.has(k));
      const missingInEn = [...ptKeys.keys()].filter((k) => !enKeys.has(k));
      if (missingInPt.length > 0) {
        addError(
          "i18n-parity",
          `Keys in en_US.lang missing from pt_BR.lang: ${missingInPt.join(", ")}`,
          `${prefix}pt_BR.lang`
        );
      }
      if (missingInEn.length > 0) {
        addError(
          "i18n-parity",
          `Keys in pt_BR.lang missing from en_US.lang: ${missingInEn.join(", ")}`,
          `${prefix}en_US.lang`
        );
      }
    }
  };

  checkPackTexts("BP", bp);
  checkPackTexts("RP", rp);

  // --- Check (i): PNG validity, exact expected dimensions & item_texture cross-reference ---
  let pngChecked = 0;
  for (const [rel, buf] of files.entries()) {
    if (!rel.toLowerCase().endsWith(".png")) continue;
    pngChecked++;
    const info = parsePngHeader(buf);
    if (!info.valid) {
      addError("png-valid", info.error ?? "Invalid PNG", rel);
      continue;
    }
    if (rel === "BP/pack_icon.png" || rel === "RP/pack_icon.png") {
      if (info.width !== 128 || info.height !== 128) {
        addError("png-dims", `${rel} must be 128x128 (got ${info.width}x${info.height})`, rel);
      }
    } else if (rel === "RP/textures/items/control_atlas.png") {
      if (info.width !== 16 || info.height !== 16) {
        addError("png-dims", `${rel} must be 16x16 (got ${info.width}x${info.height})`, rel);
      }
    }
  }

  for (const iconPath of ["BP/pack_icon.png", "RP/pack_icon.png"]) {
    if (!files.has(iconPath)) {
      addStageIssue(strict, "png-presence", `Missing pack icon '${iconPath}'`, iconPath);
    }
  }

  const itemTexJsonPath = "RP/textures/item_texture.json";
  const controlAtlasPng = "RP/textures/items/control_atlas.png";
  if (files.has(itemTexJsonPath)) {
    const texObj = parsedJson.get(itemTexJsonPath);
    const texData = texObj?.texture_data;
    if (texData && typeof texData === "object") {
      for (const [texKey, def] of Object.entries(texData)) {
        const rawList = Array.isArray(def?.textures)
          ? def.textures
          : typeof def?.textures === "string"
            ? [def.textures]
            : [];
        for (const tpath of rawList) {
          if (typeof tpath !== "string") continue;
          const normalized = tpath.endsWith(".png") ? `RP/${tpath}` : `RP/${tpath}.png`;
          if (!files.has(normalized)) {
            addError(
              "texture-ref",
              `item_texture.json key '${texKey}' references missing file '${normalized}'`,
              itemTexJsonPath
            );
          }
        }
      }
    }
  } else if (!files.has(controlAtlasPng)) {
    addStageIssue(strict, "png-presence", `Missing item texture '${controlAtlasPng}'`, controlAtlasPng);
  }

  return {
    ok: errors.length === 0,
    mode,
    strict,
    allowIncomplete,
    stats: {
      totalFiles: files.size,
      jsonFiles: parsedJson.size,
      jsFiles: jsChecked,
      pngFiles: pngChecked,
      errorCount: errors.length,
      warningCount: warnings.length,
    },
    errors,
    warnings,
  };
}

/**
 * Recursively collect files from packs/BP and packs/RP into a VirtualPackFS.
 * @param {string} rootDir
 */
export function validateWorkspace(rootDir, options = {}) {
  const files = new Map();
  const preErrors = [];
  const preWarnings = [];
  const packsDir = path.join(rootDir, "packs");

  const walk = (diskDir, prefix) => {
    if (!fs.existsSync(diskDir)) return;
    const entries = fs.readdirSync(diskDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const fullPath = path.join(diskDir, ent.name);
      const rel = `${prefix}/${ent.name}`;
      const hygieneErr = checkPathHygiene(rel);
      if (hygieneErr) {
        preErrors.push({ check: "workspace-hygiene", file: rel, message: hygieneErr });
        continue;
      }
      if (ent.isDirectory()) {
        walk(fullPath, rel);
      } else if (ent.isFile()) {
        files.set(rel, fs.readFileSync(fullPath));
      }
    }
  };

  walk(path.join(packsDir, "BP"), "BP");
  walk(path.join(packsDir, "RP"), "RP");

  return validateVirtualPack(files, {
    mode: "workspace",
    strict: Boolean(options.strict),
    allowIncomplete: Boolean(options.allowIncomplete),
    preErrors,
    preWarnings,
  });
}

/**
 * Validate a packaged .mcaddon archive via pure Node ZIP parsing.
 * @param {string} archivePath
 */
export function validateMcaddon(archivePath, options = {}) {
  if (!fs.existsSync(archivePath)) {
    return {
      ok: false,
      mode: "mcaddon",
      strict: Boolean(options.strict),
      allowIncomplete: Boolean(options.allowIncomplete),
      stats: { totalFiles: 0, jsonFiles: 0, jsFiles: 0, pngFiles: 0, errorCount: 1, warningCount: 0 },
      errors: [{ check: "mcaddon-io", file: archivePath, message: `Archive not found: ${archivePath}` }],
      warnings: [],
    };
  }
  const buf = fs.readFileSync(archivePath);
  const { files, errors: zipErrors } = parseZipBuffer(buf);
  return validateVirtualPack(files, {
    mode: "mcaddon",
    strict: Boolean(options.strict),
    allowIncomplete: Boolean(options.allowIncomplete),
    preErrors: zipErrors,
  });
}

function parseCliArgs(argv) {
  const args = {
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    mcaddon: null,
    strict: false,
    allowIncomplete: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") args.strict = true;
    else if (a === "--allow-incomplete") args.allowIncomplete = true;
    else if (a === "--json") args.json = true;
    else if (a === "--root") {
      if (i + 1 >= argv.length) throw new Error("--root requires a directory argument");
      args.root = path.resolve(argv[++i]);
    } else if (a === "--mcaddon") {
      if (i + 1 >= argv.length) throw new Error("--mcaddon requires a file path argument");
      args.mcaddon = path.resolve(argv[++i]);
    } else if (a === "-h" || a === "--help") {
      console.log(
        "Usage:\n" +
          "  node scripts/validate_addon.mjs [--root <dir>] [--strict] [--json]\n" +
          "  node scripts/validate_addon.mjs --mcaddon <file.mcaddon> [--strict] [--allow-incomplete] [--json]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return args;
}

function main() {
  let cli;
  try {
    cli = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const result = cli.mcaddon
    ? validateMcaddon(cli.mcaddon, cli)
    : validateWorkspace(cli.root, cli);

  if (cli.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const target = cli.mcaddon ?? cli.root;
    console.log(
      `[validate_addon] mode=${result.mode} strict=${result.strict} allowIncomplete=${result.allowIncomplete} target=${target}`
    );
    console.log(
      `[validate_addon] files=${result.stats.totalFiles} json=${result.stats.jsonFiles} js=${result.stats.jsFiles} png=${result.stats.pngFiles}`
    );
    for (const w of result.warnings) {
      const loc = w.file ? `${w.file}${w.line ? `:${w.line}` : ""} ` : "";
      console.log(`  [WARN]  [${w.check}] ${loc}${w.message}`);
    }
    for (const e of result.errors) {
      const loc = e.file ? `${e.file}${e.line ? `:${e.line}` : ""} ` : "";
      console.log(`  [ERROR] [${e.check}] ${loc}${e.message}`);
    }
    console.log(
      result.ok
        ? `PASS (${result.stats.errorCount} errors, ${result.stats.warningCount} warnings)`
        : `FAIL (${result.stats.errorCount} errors, ${result.stats.warningCount} warnings)`
    );
  }

  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
