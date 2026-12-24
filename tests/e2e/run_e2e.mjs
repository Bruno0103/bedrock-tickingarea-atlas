#!/usr/bin/env node
/**
 * Independent Opaque-Box 4-Tier E2E Test Runner & 5-Gate Integrity Verifier
 * for `bedrock-tickingarea-atlas` (Bedrock Edition 26.70 / BDS 1.26.70.3).
 *
 * Usage:
 *   node tests/e2e/run_e2e.mjs --self-test [--verbose] [--json]
 *   node tests/e2e/run_e2e.mjs --tier 1|2|3|4|all [--reporter spec|tap|dot] [--timeout 30000] [--concurrency 1] [--filter <pattern>]
 *
 * Exit codes:
 *   0 — All selected tiers or all 5 --self-test gates passed
 *   1 — One or more tests or --self-test integrity gates failed
 *   2 — Invalid CLI arguments or missing test prerequisites
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  listFilesRecursive,
  stripJsComments,
  stripJsCommentsAndLiterals,
  maskJsComments,
  maskJsCommentsAndLiterals,
} from "./harness/static_audit.mjs";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(E2E_DIR, "..", "..");
const HARNESS_DIR = path.join(E2E_DIR, "harness");
const REGISTER_URL = pathToFileURL(path.join(HARNESS_DIR, "register.mjs")).href;
const SELF_TEST_FILE = path.join(HARNESS_DIR, "harness.self.test.mjs");

const TIER_CONFIG = Object.freeze({
  1: { name: "Tier 1 (Features)", dir: "tier1_features", minTests: 60 },
  2: { name: "Tier 2 (Boundaries)", dir: "tier2_boundaries", minTests: 60 },
  3: { name: "Tier 3 (Interactions)", dir: "tier3_interactions", minTests: 15 },
  4: { name: "Tier 4 (Workloads)", dir: "tier4_workloads", minTests: 8 },
});

const FORBIDDEN_IMPORT_PATTERNS = [
  { label: "packs/BP/scripts/modules/", re: /packs\/BP\/scripts\/modules(?:\/|$)/i },
  { label: "tests/harness/", re: /(?:^|\/|\.\.\/)tests\/harness(?:\/|$)/i },
  { label: "tests/unit/", re: /(?:^|\/|\.\.\/)tests\/unit(?:\/|$)/i },
  { label: "direct packs/BP/scripts/main.js", re: /packs\/BP\/scripts\/main(?:\.m?js)?/i },
];

const SUBSTANTIVE_ASSERTION_RE =
  /\bassert\.(?:strictEqual|notStrictEqual|deepStrictEqual|notDeepStrictEqual|equal|notEqual|ok|match|doesNotMatch|throws|doesNotThrow|rejects|doesNotReject|fail|ifError)\s*\(|\bassert[A-Z][A-Za-z0-9_]*\s*\(/;

const TAUTOLOGY_PATTERNS = [
  {
    label: "assert.ok(<constant truthy>)",
    re: /\bassert\.ok\s*\(\s*(?:true|!\s*false\b|1|"[^"]+"|'[^']+')\s*(?:,|\))/g,
  },
  {
    label: "assert.(strictEqual|equal)(<identical literals>)",
    re: /\bassert\.(?:strictEqual|equal)\s*\(\s*(?:true\s*,\s*true|false\s*,\s*false|(-?\d+(?:\.\d+)?)\s*,\s*\1|"([^"]*)"\s*,\s*"\2"|'([^']*)'\s*,\s*'\3')\s*(?:,|\))/g,
  },
];

// ============================================================================
// CLI Argument Parsing
// ============================================================================

function printHelp() {
  console.log(`bedrock-tickingarea-atlas E2E Test Runner (Node ${process.version})

Usage:
  node tests/e2e/run_e2e.mjs --self-test [options]
  node tests/e2e/run_e2e.mjs --tier <1|2|3|4|all> [options]

Options:
  --tier <1|2|3|4|all>     Run specified E2E tier(s)
  --self-test              Run all 5 mandatory harness & suite integrity gates
  --reporter <spec|tap|dot> Node test reporter (default: spec)
  --timeout <ms>           Per-test timeout in milliseconds (default: 30000)
  --concurrency <n>        Test file concurrency (default: 1)
  --filter <pattern>       Filter test names (--test-name-pattern) or filenames
  --verbose                Print detailed per-file diagnostics
  --json                   Emit machine-readable JSON summary
  -h, --help               Show this help message`);
}

function parseArgs(argv) {
  const opts = {
    mode: null, // "self-test" | "tier"
    tier: null,
    reporter: "spec",
    timeout: 30_000,
    concurrency: 1,
    filter: null,
    verbose: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--self-test") {
      opts.mode = "self-test";
    } else if (arg === "--tier") {
      const val = argv[++i];
      if (!val || !["1", "2", "3", "4", "all"].includes(val)) {
        throw new Error(`Invalid --tier value "${val ?? ""}". Expected 1, 2, 3, 4, or all.`);
      }
      opts.mode = "tier";
      opts.tier = val;
    } else if (arg.startsWith("--tier=")) {
      const val = arg.slice("--tier=".length);
      if (!["1", "2", "3", "4", "all"].includes(val)) {
        throw new Error(`Invalid --tier value "${val}". Expected 1, 2, 3, 4, or all.`);
      }
      opts.mode = "tier";
      opts.tier = val;
    } else if (arg === "--reporter") {
      opts.reporter = argv[++i] ?? "spec";
    } else if (arg.startsWith("--reporter=")) {
      opts.reporter = arg.slice("--reporter=".length);
    } else if (arg === "--timeout") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("--timeout must be a positive number");
      opts.timeout = Math.floor(n);
    } else if (arg.startsWith("--timeout=")) {
      const n = Number(arg.slice("--timeout=".length));
      if (!Number.isFinite(n) || n <= 0) throw new Error("--timeout must be a positive number");
      opts.timeout = Math.floor(n);
    } else if (arg === "--concurrency") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error("--concurrency must be an integer >= 1");
      opts.concurrency = n;
    } else if (arg.startsWith("--concurrency=")) {
      const n = Number(arg.slice("--concurrency=".length));
      if (!Number.isInteger(n) || n < 1) throw new Error("--concurrency must be an integer >= 1");
      opts.concurrency = n;
    } else if (arg === "--filter") {
      opts.filter = argv[++i] ?? null;
    } else if (arg.startsWith("--filter=")) {
      opts.filter = arg.slice("--filter=".length);
    } else if (arg === "--verbose") {
      opts.verbose = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return opts;
}

// ============================================================================
// Discovery & Static Inspection Helpers
// ============================================================================

function discoverTierFiles(tierNum) {
  const cfg = TIER_CONFIG[tierNum];
  const dir = path.join(E2E_DIR, cfg.dir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".test.mjs"))
    .sort()
    .map((f) => path.join(dir, f));
}

function getAllTierFiles() {
  const all = [];
  for (const t of [1, 2, 3, 4]) {
    for (const file of discoverTierFiles(t)) {
      all.push({ tier: t, file });
    }
  }
  return all;
}

/**
 * Extracts each `test(...)` / `it(...)` callback block body using brace-depth scanning
 * over comment+literal-stripped source (while returning both stripped and comment-only views
 * aligned by index so tautology regexes see exact string literals!).
 */
function extractTestBodies(rawSrc) {
  const noComments = stripJsComments(rawSrc);
  const stripped = stripJsCommentsAndLiterals(rawSrc);
  const bodies = [];

  // Scan stripped source for standalone test( or it( calls
  const callRe = /(?<![.\w$])(?:test|it)\s*\(/g;
  let m;
  while ((m = callRe.exec(stripped)) !== null) {
    const startIdx = m.index;
    const parenOpen = stripped.indexOf("(", startIdx);
    // Find matching closing paren of the test(...) call
    let pDepth = 0;
    let callEnd = -1;
    for (let i = parenOpen; i < stripped.length; i++) {
      if (stripped[i] === "(") pDepth++;
      else if (stripped[i] === ")") {
        pDepth--;
        if (pDepth === 0) {
          callEnd = i;
          break;
        }
      }
    }
    if (callEnd === -1) continue;

    // Locate callback body `{ ... }` inside the call arguments (after `=>` or `function`)
    const callSlice = stripped.slice(parenOpen + 1, callEnd);
    const arrowIdx = callSlice.indexOf("=>");
    const fnIdx = callSlice.indexOf("function");
    const cbAnchor =
      arrowIdx !== -1 && (fnIdx === -1 || arrowIdx < fnIdx) ? arrowIdx : fnIdx;

    if (cbAnchor === -1) {
      bodies.push({ callIndex: startIdx, bodyStripped: "", hasBlock: false });
      continue;
    }

    const braceStartInSlice = callSlice.indexOf("{", cbAnchor);
    if (braceStartInSlice === -1) {
      // Expression-bodied arrow function: () => assert.ok(...)
      const exprBody = callSlice.slice(arrowIdx + 2).trim();
      bodies.push({ callIndex: startIdx, bodyStripped: exprBody, hasBlock: false });
      continue;
    }

    let bDepth = 0;
    let braceEndInSlice = -1;
    for (let i = braceStartInSlice; i < callSlice.length; i++) {
      if (callSlice[i] === "{") bDepth++;
      else if (callSlice[i] === "}") {
        bDepth--;
        if (bDepth === 0) {
          braceEndInSlice = i;
          break;
        }
      }
    }
    const bodyStripped =
      braceEndInSlice !== -1
        ? callSlice.slice(braceStartInSlice + 1, braceEndInSlice)
        : "";
    bodies.push({ callIndex: startIdx, bodyStripped, hasBlock: true });
  }

  return { bodies, noComments, stripped };
}

// ============================================================================
// 5 Mandatory --self-test Integrity Gates
// ============================================================================

function runGate1SelfTest(verbose) {
  if (!fs.existsSync(SELF_TEST_FILE)) {
    return {
      gate: 1,
      name: "Harness Self-Verification (harness.self.test.mjs)",
      ok: false,
      summary: `Missing ${SELF_TEST_FILE}`,
    };
  }

  const res = spawnSync(
    process.execPath,
    ["--import", REGISTER_URL, "--test", "--test-reporter", "tap", SELF_TEST_FILE],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 }
  );

  const output = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
  if (verbose) {
    process.stdout.write(output);
  }

  const parseMetric = (label) => {
    const match = new RegExp(`^#\\s*${label}\\s+(\\d+)\\s*$`, "m").exec(output);
    return match ? Number(match[1]) : -1;
  };

  const total = parseMetric("tests");
  const pass = parseMetric("pass");
  const fail = parseMetric("fail");
  const skipped = parseMetric("skipped");
  const todo = parseMetric("todo");

  const ok =
    res.status === 0 &&
    total >= 20 &&
    pass === total &&
    fail === 0 &&
    skipped === 0 &&
    todo === 0;

  return {
    gate: 1,
    name: "Harness Self-Verification (harness.self.test.mjs)",
    ok,
    metrics: { exitCode: res.status ?? -1, total, pass, fail, skipped, todo, requiredMin: 20 },
    summary: ok
      ? `${pass}/${total} self-tests passed (>= 20 required, 0 failed/skipped/todo)`
      : `Self-test failed (exit=${res.status}, pass=${pass}, total=${total}, fail=${fail}, skipped=${skipped}, todo=${todo})`,
    details: ok ? undefined : output.trim(),
  };
}

function runGate2SyntaxCheck() {
  const mjsFiles = listFilesRecursive(E2E_DIR, (f) => f.endsWith(".mjs"));
  const failures = [];

  for (const file of mjsFiles) {
    const res = spawnSync(process.execPath, ["--check", file], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 15_000,
    });
    if (res.status !== 0) {
      failures.push({
        file: path.relative(REPO_ROOT, file),
        error: (res.stderr || res.stdout || "Syntax error").trim(),
      });
    }
  }

  const ok = mjsFiles.length > 0 && failures.length === 0;
  return {
    gate: 2,
    name: "JavaScript Syntax Check (node --check)",
    ok,
    metrics: { filesChecked: mjsFiles.length, failures: failures.length },
    summary: ok
      ? `${mjsFiles.length}/${mjsFiles.length} .mjs files passed node --check`
      : `${failures.length} syntax failure(s) across ${mjsFiles.length} files`,
    failures,
  };
}

function readStringLiteralAt(src, quoteIdx) {
  const quote = src[quoteIdx];
  if (quote !== '"' && quote !== "'") return null;
  let i = quoteIdx + 1;
  let val = "";
  while (i < src.length && src[i] !== quote) {
    if (src[i] === "\\" && i + 1 < src.length) {
      val += src[i + 1];
      i += 2;
    } else {
      val += src[i++];
    }
  }
  return i < src.length ? val : null;
}

function runGate3TestCountsAndSkipBan() {
  const tierStats = {};
  const violations = [];
  let grandTotal = 0;

  // Matches option-object skip/todo/only keys (unquoted, single/double quoted, or computed string key),
  // flagging anything other than a literal `false` terminated by `,` or `}`
  const propKeySkipRe =
    /^\s*(?:(?:\[\s*)?["'](?:skip|todo|only)["'](?:\s*\])?|(?:skip|todo|only))\s*(?::(?!\s*false\s*[,}])|(?=[,}]))/;
  // Matches Node TestContext runtime skip/todo calls inside test bodies: `t.skip(...)`, `ctx.todo(...)`
  const contextSkipRe =
    /\b(?!(?:test|it)\b)[A-Za-z_$][A-Za-z0-9_$]*\s*(?:\?\.|\.)\s*(?:skip|todo)\s*\(/g;

  for (const t of [1, 2, 3, 4]) {
    const cfg = TIER_CONFIG[t];
    const files = discoverTierFiles(t);
    let tierCount = 0;
    const perFile = [];

    for (const file of files) {
      const raw = fs.readFileSync(file, "utf8");
      const masked = maskJsCommentsAndLiterals(raw);
      const commentsMasked = maskJsComments(raw);
      const testCalls = [...masked.matchAll(/(?<![.\w$])(?:test|it)\s*\(/g)];
      const count = testCalls.length;
      const skipped = [...masked.matchAll(/(?<![.\w$])(?:test|it)\.(?:skip|todo|only)\s*\(/g)];

      // Detect node:test option-object skips:
      // test("...", { skip: true | "reason" | false || true, "skip": true, 'todo': true, only: true, skip }, fn)
      let optionSkips = 0;
      for (const m of testCalls) {
        const parenOpen = masked.indexOf("(", m.index);
        let pDepth = 0;
        let callEnd = -1;
        for (let i = parenOpen; i < masked.length; i++) {
          if (masked[i] === "(") pDepth++;
          else if (masked[i] === ")") {
            pDepth--;
            if (pDepth === 0) {
              callEnd = i;
              break;
            }
          }
        }
        if (callEnd === -1) continue;

        const callSlice = masked.slice(parenOpen + 1, callEnd);
        const arrowIdx = callSlice.indexOf("=>");
        const fnIdx = callSlice.indexOf("function");
        const cbAnchor =
          arrowIdx !== -1 && (fnIdx === -1 || arrowIdx < fnIdx) ? arrowIdx : fnIdx;
        const headerStart = parenOpen + 1;
        const headerEnd = cbAnchor !== -1 ? headerStart + cbAnchor : callEnd;

        // Inspect every object literal `{ ... }` inside the test call header using 1:1 aligned offsets
        let callHasOptionSkip = false;
        let bDepth = 0;
        let objStart = -1;
        for (let i = headerStart; i < headerEnd; i++) {
          const ch = masked[i];
          if (ch === "{") {
            if (bDepth === 0) objStart = i;
            bDepth++;
          } else if (ch === "}") {
            bDepth--;
            if (bDepth === 0 && objStart !== -1) {
              const objEnd = i;
              // Check every top-level property position (`{` or `,` at depth 1 in masked)
              let innerDepth = 0;
              for (let j = objStart; j < objEnd; j++) {
                const mc = masked[j];
                if (mc === "{" || mc === "[" || mc === "(") {
                  if (j === objStart) {
                    innerDepth = 1;
                    if (propKeySkipRe.test(commentsMasked.slice(j + 1, objEnd + 1))) {
                      callHasOptionSkip = true;
                      break;
                    }
                  } else {
                    innerDepth++;
                  }
                } else if (mc === "}" || mc === "]" || mc === ")") {
                  innerDepth--;
                } else if (mc === "," && innerDepth === 1) {
                  if (propKeySkipRe.test(commentsMasked.slice(j + 1, objEnd + 1))) {
                    callHasOptionSkip = true;
                    break;
                  }
                }
              }
              objStart = -1;
              if (callHasOptionSkip) break;
            }
          }
        }

        if (callHasOptionSkip) {
          optionSkips++;
        }
      }

      // Detect Node TestContext runtime skip/todo calls inside test bodies (e.g. `t.skip(...)`, `ctx.todo(...)`)
      const { bodies } = extractTestBodies(raw);
      let contextSkips = 0;
      for (const entry of bodies) {
        contextSkipRe.lastIndex = 0;
        contextSkips += [...entry.bodyStripped.matchAll(contextSkipRe)].length;
      }

      if (skipped.length > 0) {
        violations.push(
          `${path.relative(REPO_ROOT, file)}: contains ${skipped.length} forbidden .skip/.todo/.only call(s)`
        );
      }
      if (optionSkips > 0) {
        violations.push(
          `${path.relative(REPO_ROOT, file)}: contains ${optionSkips} forbidden option-object { skip/todo/only } test call(s)`
        );
      }
      if (contextSkips > 0) {
        violations.push(
          `${path.relative(REPO_ROOT, file)}: contains ${contextSkips} forbidden TestContext .skip()/.todo() call(s)`
        );
      }
      if (count === 0) {
        violations.push(`${path.relative(REPO_ROOT, file)}: contains 0 tests`);
      }

      tierCount += count;
      grandTotal += count;
      perFile.push({ file: path.relative(E2E_DIR, file), count });
    }

    if (tierCount < cfg.minTests) {
      violations.push(
        `${cfg.name} (${cfg.dir}/): found ${tierCount} tests, requires >= ${cfg.minTests}`
      );
    }

    tierStats[`tier${t}`] = {
      dir: cfg.dir,
      files: files.length,
      tests: tierCount,
      minRequired: cfg.minTests,
      perFile,
    };
  }

  const totalFiles =
    tierStats.tier1.files +
    tierStats.tier2.files +
    tierStats.tier3.files +
    tierStats.tier4.files;
  const ok = violations.length === 0;
  return {
    gate: 3,
    name: "Minimum Tier Test Counts (60/60/15/8) & Zero .skip/.todo/.only",
    ok,
    metrics: {
      tier1: tierStats.tier1.tests,
      tier2: tierStats.tier2.tests,
      tier3: tierStats.tier3.tests,
      tier4: tierStats.tier4.tests,
      totalTests: grandTotal,
      totalFiles,
    },
    tierStats,
    summary: ok
      ? `Counts OK: T1=${tierStats.tier1.tests} (>=60), T2=${tierStats.tier2.tests} (>=60), T3=${tierStats.tier3.tests} (>=15), T4=${tierStats.tier4.tests} (>=8), Total=${grandTotal} across ${totalFiles} files, 0 skip/todo/only`
      : `Violations: ${violations.join("; ")}`,
    violations,
  };
}

function runGate4OpaqueBoxPurity() {
  const tierFiles = getAllTierFiles();
  const violations = [];

  // Executed against 1:1 offset-masked code so string literals containing `"import "` can NEVER spoof/span across imports
  const sideEffectImportRe = /(?<![.\w$])import\s*(?=["'])/g;
  const clauseImportRe = /(?<![.\w$])import\b(?!\s*[."'])[^;()]*?\bfrom\s*(?=["'])/g;
  const reExportRe = /(?<![.\w$])export\s*(?:\*|\{)[^;()]*?\bfrom\s*(?=["'])/g;
  const dynamicImportOpenRe = /(?<![.\w$])import\s*\(/g;
  const firstArgStringRe =
    /^(?:"((?:\\.|[^"\\])+)"|'((?:\\.|[^'\\])+)'|`((?:\\.|[^`$\\])+)`)(?:\s*(?:,|$))/;

  const resolveRelativeToRepo = (fromFile, spec) => {
    if (!spec || !spec.startsWith(".")) return null;
    return path.relative(REPO_ROOT, path.resolve(path.dirname(fromFile), spec)).replace(/\\/g, "/");
  };

  for (const { file } of tierFiles) {
    const rel = path.relative(REPO_ROOT, file);
    const raw = fs.readFileSync(file, "utf8");
    const masked = maskJsCommentsAndLiterals(raw);
    const commentsMasked = maskJsComments(raw);

    const checkStaticSpec = (kind, quoteIdx) => {
      const spec = readStringLiteralAt(commentsMasked, quoteIdx);
      if (!spec) return;
      const resolved = resolveRelativeToRepo(file, spec);
      for (const { label, re } of FORBIDDEN_IMPORT_PATTERNS) {
        if (re.test(spec) || (resolved && re.test(resolved))) {
          const detail = resolved ? ` -> "${resolved}"` : "";
          violations.push(`${rel}: forbidden ${kind} "${spec}"${detail} (${label})`);
        }
      }
    };

    for (const m of masked.matchAll(sideEffectImportRe)) {
      checkStaticSpec("static import", m.index + m[0].length);
    }
    for (const m of masked.matchAll(clauseImportRe)) {
      checkStaticSpec("static import", m.index + m[0].length);
    }
    for (const m of masked.matchAll(reExportRe)) {
      checkStaticSpec("static re-export", m.index + m[0].length);
    }

    for (const m of masked.matchAll(dynamicImportOpenRe)) {
      const openParen = m.index + m[0].length - 1;
      let pDepth = 0;
      let closeParen = -1;
      for (let i = openParen; i < masked.length; i++) {
        if (masked[i] === "(") pDepth++;
        else if (masked[i] === ")") {
          pDepth--;
          if (pDepth === 0) {
            closeParen = i;
            break;
          }
        }
      }
      if (closeParen === -1) continue;

      const expr = commentsMasked.slice(openParen + 1, closeParen).trim();
      const litMatch = firstArgStringRe.exec(expr);
      const dynSpec = litMatch ? (litMatch[1] ?? litMatch[2] ?? litMatch[3]) : null;
      const resolved = resolveRelativeToRepo(file, dynSpec);
      for (const { label, re } of FORBIDDEN_IMPORT_PATTERNS) {
        if (re.test(expr) || (resolved && re.test(resolved))) {
          const detail = resolved ? ` -> "${resolved}"` : "";
          violations.push(`${rel}: forbidden dynamic import(${expr})${detail} (${label})`);
        }
      }
    }
  }

  const ok = violations.length === 0;
  return {
    gate: 4,
    name: "Opaque-Box Purity (Zero Internal Module / Harness Imports)",
    ok,
    metrics: { filesScanned: tierFiles.length, violations: violations.length },
    summary: ok
      ? `${tierFiles.length} Tier 1–4 test files clean (0 forbidden internal imports)`
      : `${violations.length} opaque-box purity violation(s)`,
    violations,
  };
}

function runGate5AssertionQuality() {
  const tierFiles = getAllTierFiles();
  const violations = [];
  let totalTestsChecked = 0;

  for (const { file } of tierFiles) {
    const rel = path.relative(REPO_ROOT, file);
    const raw = fs.readFileSync(file, "utf8");
    const { bodies, noComments } = extractTestBodies(raw);

    bodies.forEach((entry, idx) => {
      totalTestsChecked++;
      const trimmed = entry.bodyStripped.trim();
      if (!trimmed) {
        violations.push(`${rel} [test #${idx + 1}]: empty test body`);
        return;
      }
      if (!SUBSTANTIVE_ASSERTION_RE.test(trimmed)) {
        violations.push(
          `${rel} [test #${idx + 1}]: missing substantive assertion call (assert.* or assertHelper)`
        );
      }
    });

    // Scan comment-stripped source (preserving string literals) for tautological assertions
    for (const { label, re } of TAUTOLOGY_PATTERNS) {
      re.lastIndex = 0;
      const matches = [...noComments.matchAll(re)];
      if (matches.length > 0) {
        violations.push(
          `${rel}: contains ${matches.length} tautological assertion(s) matching ${label}`
        );
      }
    }
  }

  const ok = totalTestsChecked > 0 && violations.length === 0;
  return {
    gate: 5,
    name: "Zero Trivial / Empty / Tautological Test Assertions",
    ok,
    metrics: {
      filesScanned: tierFiles.length,
      testsChecked: totalTestsChecked,
      violations: violations.length,
    },
    summary: ok
      ? `${totalTestsChecked} test bodies verified across ${tierFiles.length} files (0 empty, 0 missing-assertion, 0 tautological)`
      : `${violations.length} assertion quality violation(s)`,
    violations,
  };
}

function runSelfTestMode(opts) {
  const gates = [
    runGate1SelfTest(opts.verbose && !opts.json),
    runGate2SyntaxCheck(),
    runGate3TestCountsAndSkipBan(),
    runGate4OpaqueBoxPurity(),
    runGate5AssertionQuality(),
  ];

  const allPassed = gates.every((g) => g.ok);

  if (opts.json) {
    console.log(JSON.stringify({ ok: allPassed, gates }, null, 2));
    return allPassed ? 0 : 1;
  }

  console.log("========================================================================");
  console.log("  bedrock-tickingarea-atlas E2E --self-test (5 Mandatory Integrity Gates)");
  console.log("========================================================================");
  for (const g of gates) {
    const status = g.ok ? "PASS" : "FAIL";
    console.log(`[${status}] Gate ${g.gate}: ${g.name}`);
    console.log(`       ${g.summary}`);
    if (!g.ok && g.failures) {
      for (const f of g.failures) console.log(`       - ${f.file}: ${f.error}`);
    }
    if (!g.ok && g.violations) {
      for (const v of g.violations) console.log(`       - ${v}`);
    }
    if (!g.ok && g.details) {
      console.log(g.details);
    }
    if (opts.verbose && g.gate === 3 && g.tierStats) {
      for (const key of ["tier1", "tier2", "tier3", "tier4"]) {
        const ts = g.tierStats[key];
        console.log(`       -- ${ts.dir}/ (${ts.files} files, ${ts.tests} tests):`);
        for (const pf of ts.perFile) {
          console.log(`          ${pf.file}: ${pf.count}`);
        }
      }
    }
  }
  console.log("========================================================================");
  console.log(`OVERALL --self-test: ${allPassed ? "PASS (5/5 gates)" : "FAIL"}`);
  console.log("========================================================================");
  return allPassed ? 0 : 1;
}

// ============================================================================
// Tier Execution Mode
// ============================================================================

function runTierMode(opts) {
  const tiersToRun = opts.tier === "all" ? [1, 2, 3, 4] : [Number(opts.tier)];
  const results = [];

  for (const t of tiersToRun) {
    const cfg = TIER_CONFIG[t];
    let files = discoverTierFiles(t);
    if (files.length === 0) {
      console.error(`Missing or empty tier directory: tests/e2e/${cfg.dir}/`);
      return 2;
    }

    // Apply optional --filter to filenames if any match; otherwise pass through to --test-name-pattern
    let namePattern = null;
    if (opts.filter) {
      const fileMatched = files.filter((f) =>
        path.basename(f).toLowerCase().includes(opts.filter.toLowerCase())
      );
      if (fileMatched.length > 0) {
        files = fileMatched;
      } else {
        namePattern = opts.filter;
      }
    }

    const nodeArgs = [
      "--import",
      REGISTER_URL,
      "--test",
      "--test-reporter",
      opts.reporter,
      "--test-timeout",
      String(opts.timeout),
      "--test-concurrency",
      String(opts.concurrency),
    ];
    if (namePattern) {
      nodeArgs.push("--test-name-pattern", namePattern);
    }
    nodeArgs.push(...files);

    if (!opts.json) {
      console.log(`\n>>> Running ${cfg.name} (${files.length} files)...`);
    }

    const startMs = Date.now();
    const res = spawnSync(process.execPath, nodeArgs, {
      cwd: REPO_ROOT,
      stdio: opts.json ? "pipe" : "inherit",
      encoding: "utf8",
    });
    const durationMs = Date.now() - startMs;

    results.push({
      tier: t,
      name: cfg.name,
      files: files.length,
      exitCode: res.status ?? 1,
      ok: res.status === 0,
      durationMs,
    });
  }

  const allOk = results.every((r) => r.ok);

  if (opts.json) {
    console.log(JSON.stringify({ ok: allOk, results }, null, 2));
    return allOk ? 0 : 1;
  }

  console.log("\n========================================================================");
  console.log("  E2E Execution Summary");
  console.log("========================================================================");
  for (const r of results) {
    console.log(
      `  [${r.ok ? "PASS" : "FAIL"}] ${r.name.padEnd(24)} | files=${String(r.files).padStart(2)} | exit=${r.exitCode} | ${r.durationMs}ms`
    );
  }
  console.log("========================================================================");
  return allOk ? 0 : 1;
}

// ============================================================================
// Entrypoint
// ============================================================================

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`CLI Error: ${err.message}`);
    printHelp();
    process.exit(2);
  }

  if (opts.help || !opts.mode) {
    printHelp();
    process.exit(opts.help ? 0 : 2);
  }

  const code = opts.mode === "self-test" ? runSelfTestMode(opts) : runTierMode(opts);
  process.exit(code);
}

main();
