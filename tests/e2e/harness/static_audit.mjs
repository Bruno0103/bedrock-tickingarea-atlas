/**
 * Read-Only Opaque-Box Static Pack, Manifest, Asset, Localization, Documentation,
 * and `.mcaddon` ZIP Audit Helpers.
 *
 * Strictly uses Node built-ins (`node:fs`, `node:path`, `node:zlib`, `node:child_process`).
 * NEVER imports any addon JavaScript module under `packs/BP/scripts/**`.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HARNESS_DIR, "..", "..", "..");
export const BP_DIR = path.join(REPO_ROOT, "packs", "BP");
export const RP_DIR = path.join(REPO_ROOT, "packs", "RP");
export const DOCS_DIR = path.join(REPO_ROOT, "docs");
export const SCRIPTS_DIR = path.join(REPO_ROOT, "scripts");
export const DIST_DIR = path.join(REPO_ROOT, "dist");

export const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

export function readText(p) {
  return fs.readFileSync(p, "utf8");
}

export function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function listFilesRecursive(dir, filterFn = null) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, filterFn));
    } else if (!filterFn || filterFn(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

/**
 * Parses Bedrock `.lang` key=value files (ignoring empty lines and `##` comments).
 * @param {string} filePath
 * @returns {Map<string, string>}
 */
export function parseLangFile(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("##") || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    map.set(key, val);
  }
  return map;
}

/**
 * Parses PNG signature + IHDR chunk dimensions without external libraries.
 * @param {string} filePath
 * @returns {{ validPng: boolean, width: number, height: number, sizeBytes: number }}
 */
export function parsePngHeader(filePath) {
  const buf = fs.readFileSync(filePath);
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const validSig = buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG);
  const ihdr = buf.length >= 24 && buf.subarray(12, 16).toString("ascii") === "IHDR";
  const width = ihdr ? buf.readUInt32BE(16) : 0;
  const height = ihdr ? buf.readUInt32BE(20) : 0;
  return {
    validPng: validSig && ihdr && width > 0 && height > 0,
    width,
    height,
    sizeBytes: buf.length,
  };
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

const CONTROL_HEADER_KEYWORDS = new Set(["if", "while", "for", "with"]);

/**
 * Internal regex-aware JS lexical stripper/masker.
 * Accurately skips JS regex literals (including `[...]` character classes), single/double
 * strings, template literals (including nested `${...}` expressions), and `//` / `/* *\/` comments.
 *
 * Modes:
 * - `"comments"`: strip comments; preserve string/template/regex literals verbatim.
 * - `"strip"`: strip comments and replace string/template/regex interiors with compact stubs.
 * - `"mask_comments"`: replace comment characters with spaces (preserving `\n`) for 1:1 char offsets; keep literals verbatim.
 * - `"mask"`: replace comment characters AND string/template-text/regex interiors with spaces (preserving `\n`) for 1:1 char offsets.
 *
 * @param {string} src
 * @param {"comments"|"strip"|"mask_comments"|"mask"} mode
 * @returns {string}
 */
function stripJsInternal(src, mode) {
  const stripLiterals = mode === "strip";
  const maskMode = mode === "mask" || mode === "mask_comments";
  const maskLiterals = mode === "mask";
  let out = "";
  let i = 0;
  const n = src.length;
  /** @type {number[]} */
  const templateBraceStack = [];
  /** @type {boolean[]} */
  const parenControlStack = [];
  let lastClosedParenWasControl = false;

  const isControlParenOpen = () => {
    let j = out.length - 1;
    while (j >= 0 && /\s/.test(out[j])) j--;
    if (j < 0 || !/[\w$]/.test(out[j])) return false;
    const end = j + 1;
    while (j >= 0 && /[\w$]/.test(out[j])) j--;
    const word = out.slice(j + 1, end);

    // Handle `for await (...)` in addition to `if`/`while`/`for`/`with`
    if (word === "await") {
      let k = j;
      while (k >= 0 && /\s/.test(out[k])) k--;
      if (k < 0 || !/[\w$]/.test(out[k])) return false;
      const prevEnd = k + 1;
      while (k >= 0 && /[\w$]/.test(out[k])) k--;
      const prevWord = out.slice(k + 1, prevEnd);
      if (prevWord !== "for") return false;
      while (k >= 0 && /\s/.test(out[k])) k--;
      return !(k >= 0 && out[k] === ".");
    }

    if (!CONTROL_HEADER_KEYWORDS.has(word)) return false;
    while (j >= 0 && /\s/.test(out[j])) j--;
    return !(j >= 0 && out[j] === ".");
  };

  const canStartRegex = () => {
    let j = out.length - 1;
    while (j >= 0 && /\s/.test(out[j])) j--;
    if (j < 0) return true;
    const ch = out[j];

    // Control statement closing paren: `if (x) /re/`, `while (x) /re/`, `for (...) /re/`, `with (o) /re/`
    if (ch === ")") return lastClosedParenWasControl;

    // Postfix `++` / `--` followed by `/` is always division (e.g. `a++ / b`), never a regex literal
    if (ch === "+" || ch === "-") {
      if (j > 0 && out[j - 1] === ch) return false;
      return true;
    }

    if ("([{:;,=!?&|*%^~<>".includes(ch)) return true;

    const end = j + 1;
    while (j >= 0 && /[\w$]/.test(out[j])) j--;
    const word = out.slice(j + 1, end);
    if (!REGEX_PRECEDING_KEYWORDS.has(word)) return false;

    // Member property access (`obj.return / 2`, `obj?.return / 2`) is an expression, NOT a keyword
    let k = j;
    while (k >= 0 && /\s/.test(out[k])) k--;
    if (k >= 0 && out[k] === ".") return false;
    return true;
  };

  /**
   * Scans the static text portion of a template literal starting after `` ` `` or `}`.
   * If `${` is encountered, pushes a new brace depth `0` onto `templateBraceStack` and returns
   * to normal JS code mode so strings, comments, regexes, and nested templates inside `${...}`
   * are lexed with full fidelity.
   */
  const scanTemplateSegment = () => {
    while (i < n) {
      if (src[i] === "\\" && i + 1 < n) {
        if (maskLiterals) {
          out += src[i + 1] === "\n" ? " \n" : "  ";
        } else if (!stripLiterals) {
          out += src[i] + src[i + 1];
        } else if (src[i + 1] === "\n") {
          out += "\n";
        }
        i += 2;
        continue;
      }
      if (src[i] === "`") {
        out += "`";
        i++;
        return;
      }
      if (src[i] === "$" && src[i + 1] === "{") {
        out += "${";
        i += 2;
        templateBraceStack.push(0);
        return;
      }
      if (maskLiterals) {
        out += src[i] === "\n" ? "\n" : " ";
      } else if (!stripLiterals) {
        out += src[i];
      } else if (src[i] === "\n") {
        out += "\n";
      }
      i++;
    }
  };

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // Single-line comment
    if (ch === "/" && next === "/") {
      if (maskMode) {
        out += "  ";
        i += 2;
        while (i < n && src[i] !== "\n") {
          out += " ";
          i++;
        }
      } else {
        i += 2;
        while (i < n && src[i] !== "\n") i++;
      }
      continue;
    }

    // Multi-line block comment (preserve newlines for line numbering; emit space if single-line to keep token separation)
    if (ch === "/" && next === "*") {
      if (maskMode) {
        out += "  ";
        i += 2;
        while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
          out += src[i] === "\n" ? "\n" : " ";
          i++;
        }
        if (i + 1 < n) {
          out += "  ";
          i += 2;
        }
      } else {
        i += 2;
        let hadNewline = false;
        while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
          if (src[i] === "\n") {
            out += "\n";
            hadNewline = true;
          }
          i++;
        }
        if (!hadNewline) out += " ";
        i += 2;
      }
      continue;
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const q = ch;
      let lit = ch;
      let masked = ch;
      let newlines = "";
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === "\\" && i + 1 < n) {
          lit += src[i] + src[i + 1];
          masked += src[i + 1] === "\n" ? " \n" : "  ";
          if (src[i + 1] === "\n") newlines += "\n";
          i += 2;
        } else {
          if (src[i] === "\n") newlines += "\n";
          lit += src[i];
          masked += src[i] === "\n" ? "\n" : " ";
          i++;
        }
      }
      if (i < n) {
        lit += src[i];
        masked += src[i];
        i++;
      }
      out += maskLiterals ? masked : stripLiterals ? q + newlines + q : lit;
      continue;
    }

    // Template literal entry (hands off ${...} expressions to the main code lexer!)
    if (ch === "`") {
      out += "`";
      i++;
      scanTemplateSegment();
      continue;
    }

    // Track code-level parentheses to distinguish `if (x) /re/` from `(a + b) / 2`
    if (ch === "(") {
      parenControlStack.push(isControlParenOpen());
      out += "(";
      i++;
      continue;
    }
    if (ch === ")") {
      lastClosedParenWasControl = Boolean(parenControlStack.pop());
      out += ")";
      i++;
      continue;
    }

    // Brace tracking while inside a template literal `${...}` expression
    if (templateBraceStack.length > 0) {
      if (ch === "{") {
        templateBraceStack[templateBraceStack.length - 1]++;
        out += "{";
        i++;
        continue;
      }
      if (ch === "}") {
        if (templateBraceStack[templateBraceStack.length - 1] > 0) {
          templateBraceStack[templateBraceStack.length - 1]--;
          out += "}";
          i++;
          continue;
        }
        templateBraceStack.pop();
        out += "}";
        i++;
        scanTemplateSegment();
        continue;
      }
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      let lit = "/";
      let masked = "/";
      i++;
      let inClass = false;
      while (i < n) {
        const c = src[i];
        if (c === "\\" && i + 1 < n) {
          lit += c + src[i + 1];
          masked += src[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          lit += "/";
          masked += "/";
          i++;
          break;
        } else if (c === "\n") {
          break;
        }
        lit += c;
        masked += " ";
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) {
        lit += src[i];
        masked += src[i];
        i++;
      }
      out += maskLiterals ? masked : stripLiterals ? "/r/" : lit;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Strips single-line and multi-line JS comments while preserving strings, templates, and regexes.
 * @param {string} src
 */
export function stripJsComments(src) {
  return stripJsInternal(src, "comments");
}

/**
 * Strips JS comments AND replaces string, template, and regex literal contents with empty stubs
 * while preserving line count and syntactic structure.
 * @param {string} src
 */
export function stripJsCommentsAndLiterals(src) {
  return stripJsInternal(src, "strip");
}

/**
 * Masks JS comments with spaces (preserving `\n` and exact 1:1 character offsets with `src`),
 * keeping string, template, and regex literals intact.
 * @param {string} src
 */
export function maskJsComments(src) {
  return stripJsInternal(src, "mask_comments");
}

/**
 * Masks JS comments AND string/template-text/regex interiors with spaces (preserving `\n` and
 * exact 1:1 character offsets with `src`), while preserving code inside template `${...}` expressions.
 * @param {string} src
 */
export function maskJsCommentsAndLiterals(src) {
  return stripJsInternal(src, "mask");
}

/**
 * Scans `packs/BP/scripts/` as raw opaque text for banned/legacy Bedrock 1.x / Beta APIs.
 */
export function scanScriptsForForbiddenPatterns(scriptsRoot = path.join(BP_DIR, "scripts")) {
  const patterns = [
    { name: "beta_api_string", re: /-beta\b/i },
    { name: "runCommandAsync", re: /\brunCommandAsync\b/ },
    { name: "player_isOp", re: /\.isOp\s*\(/ },
    { name: "worldInitialize", re: /\bworldInitialize\b/ },
    { name: "tickingAreaManager", re: /\btickingAreaManager\b/ },
    { name: "execute_in_tickingarea", re: /execute\s+in\b[^"'`\n]*\btickingarea\b/i },
    { name: "leading_slash_runCommand", re: /runCommand\s*\(\s*["'`]\s*\// },
  ];

  const violations = [];
  const files = listFilesRecursive(scriptsRoot, (f) => f.endsWith(".js") || f.endsWith(".mjs"));
  for (const file of files) {
    const code = stripJsComments(readText(file));
    for (const { name, re } of patterns) {
      if (re.test(code)) {
        violations.push({ file: path.relative(REPO_ROOT, file), pattern: name });
      }
    }
  }
  return { filesScanned: files.length, violations };
}

/**
 * Pure-Node ZIP reader supporting stored (method 0) and deflate (method 8) entries.
 * Parses End of Central Directory (EOCD) + Central Directory + Local File Headers.
 * @param {string} zipPath
 * @returns {Map<string, Buffer>}
 */
export function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  // Locate EOCD signature 0x06054b50 from end
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Invalid ZIP archive (missing EOCD signature): ${zipPath}`);
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let offset = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory header at offset ${offset}`);
    }
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;

    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid Local File Header for "${name}"`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = buf.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (method === 0) {
      data = Buffer.from(rawData);
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawData);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}"`);
    }
    entries.set(name, data);
  }

  return entries;
}

/**
 * Executes a repository Node script (e.g., `scripts/validate_addon.mjs`) cleanly.
 */
export function runNodeScript(scriptRelPath, args = []) {
  const abs = path.isAbsolute(scriptRelPath)
    ? scriptRelPath
    : path.join(REPO_ROOT, scriptRelPath);
  const res = spawnSync(process.execPath, [abs, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}
