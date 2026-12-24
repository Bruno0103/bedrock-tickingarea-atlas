#!/usr/bin/env node
/**
 * Bedrock TickingArea Atlas — Deterministic Pure-Node PKZIP 2.0 .mcaddon Builder
 * Uses Node.js 22 built-ins (zlib.crc32 + zlib.deflateRawSync), zero external dependencies.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const DOS_TIME_FIXED = 0x0000; // 00:00:00
const DOS_DATE_FIXED = 0x0021; // 1980-01-01
const UTF8_FLAG = 0x0800;

function isJunkSegment(name) {
  const lower = name.toLowerCase();
  return (
    name.startsWith(".") ||
    lower === "__macosx" ||
    lower === "thumbs.db" ||
    lower === "desktop.ini" ||
    lower.endsWith(".bak") ||
    lower.endsWith(".tmp") ||
    name.endsWith("~")
  );
}

/**
 * Collect pack files recursively under BP/ and RP/, sorted deterministically.
 * @param {string} rootDir
 * @returns {Array<{ zipPath: string, data: Buffer }>}
 */
export function collectPackEntries(rootDir) {
  const packsDir = path.join(rootDir, "packs");
  const bpManifest = path.join(packsDir, "BP", "manifest.json");
  const rpManifest = path.join(packsDir, "RP", "manifest.json");
  if (!fs.existsSync(bpManifest)) {
    throw new Error(`Missing required file: ${bpManifest}`);
  }
  if (!fs.existsSync(rpManifest)) {
    throw new Error(`Missing required file: ${rpManifest}`);
  }

  const entries = [];
  const walk = (diskDir, zipPrefix) => {
    const dirents = fs.readdirSync(diskDir, { withFileTypes: true });
    for (const ent of dirents) {
      if (isJunkSegment(ent.name)) continue;
      const fullPath = path.join(diskDir, ent.name);
      const zipPath = `${zipPrefix}/${ent.name}`;
      if (ent.isDirectory()) {
        walk(fullPath, zipPath);
      } else if (ent.isFile()) {
        entries.push({ zipPath, data: fs.readFileSync(fullPath) });
      }
    }
  };

  walk(path.join(packsDir, "BP"), "BP");
  walk(path.join(packsDir, "RP"), "RP");

  entries.sort((a, b) => (a.zipPath < b.zipPath ? -1 : a.zipPath > b.zipPath ? 1 : 0));
  return entries;
}

/**
 * Create a byte-deterministic PKZIP 2.0 archive buffer.
 * @param {Array<{ zipPath: string, data: Buffer }>} entries
 * @returns {Buffer}
 */
export function createZipBuffer(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { zipPath, data } of entries) {
    const nameBuf = Buffer.from(zipPath, "utf8");
    const crc = zlib.crc32(data) >>> 0;
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : data;

    // Local File Header (30 bytes + name)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(UTF8_FLAG, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(DOS_TIME_FIXED, 10);
    lh.writeUInt16LE(DOS_DATE_FIXED, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    const localHeaderOffset = offset;
    localParts.push(lh, nameBuf, payload);
    offset += lh.length + nameBuf.length + payload.length;

    // Central Directory File Header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(UTF8_FLAG, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(DOS_TIME_FIXED, 12);
    cd.writeUInt16LE(DOS_DATE_FIXED, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(localHeaderOffset, 42);

    cdParts.push(cd, nameBuf);
  }

  const cdBuf = Buffer.concat(cdParts);
  const cdOffset = offset;
  const cdSize = cdBuf.length;

  // End of Central Directory (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function resolveVersion(rootDir) {
  let pkgVer = null;
  let bpVer = null;

  const pkgPath = path.join(rootDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (typeof pkg.version === "string" && /^\d+\.\d+\.\d+$/.test(pkg.version)) {
        pkgVer = pkg.version;
      }
    } catch {
      // ignore; validator handles JSON errors
    }
  }

  const bpPath = path.join(rootDir, "packs", "BP", "manifest.json");
  if (fs.existsSync(bpPath)) {
    try {
      const bp = JSON.parse(fs.readFileSync(bpPath, "utf8"));
      if (Array.isArray(bp?.header?.version) && bp.header.version.length === 3) {
        bpVer = bp.header.version.join(".");
      }
    } catch {
      // ignore
    }
  }

  if (pkgVer && bpVer && pkgVer !== bpVer) {
    console.error(
      `[WARN] Version mismatch: package.json (${pkgVer}) != packs/BP/manifest.json (${bpVer}); using ${pkgVer}`
    );
  }
  return pkgVer ?? bpVer ?? "1.0.0";
}

function parseCliArgs(argv) {
  const args = {
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    out: null,
    strict: false,
    allowIncomplete: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") args.strict = true;
    else if (a === "--allow-incomplete") args.allowIncomplete = true;
    else if (a === "--root") {
      if (i + 1 >= argv.length) throw new Error("--root requires a directory argument");
      args.root = path.resolve(argv[++i]);
    } else if (a === "--out") {
      if (i + 1 >= argv.length) throw new Error("--out requires a file path argument");
      args.out = path.resolve(argv[++i]);
    } else if (a === "-h" || a === "--help") {
      console.log(
        "Usage:\n  node scripts/build_mcaddon.mjs [--root <dir>] [--out <path>] [--strict] [--allow-incomplete]"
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

  const version = resolveVersion(cli.root);
  const outPath =
    cli.out ?? path.join(cli.root, "dist", `bedrock-tickingarea-atlas-v${version}.mcaddon`);

  let entries;
  try {
    entries = collectPackEntries(cli.root);
  } catch (err) {
    console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const zipBuf = createZipBuffer(entries);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpPath = `${outPath}.tmp.${process.pid}.${Date.now()}`;

  try {
    fs.writeFileSync(tmpPath, zipBuf);

    // Mandatory post-build archive validation against temp archive before publishing
    const validatorPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "validate_addon.mjs");
    const valArgs = [validatorPath, "--mcaddon", tmpPath];
    if (cli.strict) valArgs.push("--strict");
    if (cli.allowIncomplete) valArgs.push("--allow-incomplete");

    const res = spawnSync(process.execPath, valArgs, { stdio: "inherit" });
    if (res.error) {
      throw res.error;
    }
    if (res.status !== 0) {
      fs.rmSync(tmpPath, { force: true });
      console.error(
        `[build_mcaddon] Post-build validation FAILED; removed temporary archive and did not write ${outPath}`
      );
      process.exit(res.status ?? 1);
    }

    fs.renameSync(tmpPath, outPath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");
  console.log(
    `[build_mcaddon] Built ${outPath} (${entries.length} entries, ${zipBuf.length} bytes, sha256=${sha256})`
  );
  console.log(`[build_mcaddon] OK: ${outPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
