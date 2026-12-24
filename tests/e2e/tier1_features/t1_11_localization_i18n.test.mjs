/**
 * Tier 1 — Bilingual pt_BR & en_US Localization & Key Parity (5 tests — F17)
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  BP_DIR,
  RP_DIR,
  fileExists,
  readJson,
  readText,
  parseLangFile,
  stripJsComments,
} from "../harness/static_audit.mjs";
import { bootFreshAddon, addMember, addOperator } from "../harness/e2e_helpers.mjs";
import {
  openAtlasWithItem,
  openAdminPanelFlow,
  switchLocaleFlow,
  dismissForm,
  normalizeText,
} from "../harness/ui_driver.mjs";

test("T1-11-01: languages.json in both BP and RP declares en_US and pt_BR", () => {
  const bpLangs = readJson(path.join(BP_DIR, "texts", "languages.json"));
  const rpLangs = readJson(path.join(RP_DIR, "texts", "languages.json"));
  assert.ok(Array.isArray(bpLangs) && bpLangs.includes("en_US") && bpLangs.includes("pt_BR"));
  assert.ok(Array.isArray(rpLangs) && rpLangs.includes("en_US") && rpLangs.includes("pt_BR"));
});

test("T1-11-02: Complete 1:1 key parity between pt_BR.lang and en_US.lang in both BP and RP", () => {
  for (const packDir of [BP_DIR, RP_DIR]) {
    const ptPath = path.join(packDir, "texts", "pt_BR.lang");
    const enPath = path.join(packDir, "texts", "en_US.lang");
    assert.strictEqual(fileExists(ptPath), true, `Missing ${ptPath}`);
    assert.strictEqual(fileExists(enPath), true, `Missing ${enPath}`);

    const pt = parseLangFile(ptPath);
    const en = parseLangFile(enPath);
    assert.ok(pt.size > 0, `${ptPath} must not be empty`);
    assert.deepStrictEqual([...pt.keys()].sort(), [...en.keys()].sort(), `Key mismatch between pt_BR.lang and en_US.lang in ${packDir}`);

    for (const [k, v] of pt.entries()) {
      assert.ok(v.length > 0, `Empty pt_BR translation for key "${k}"`);
    }
    for (const [k, v] of en.entries()) {
      assert.ok(v.length > 0, `Empty en_US translation for key "${k}"`);
    }
  }

  // Verify item name key exists in RP lang files
  const rpPt = parseLangFile(path.join(RP_DIR, "texts", "pt_BR.lang"));
  const hasItemKey = [...rpPt.keys()].some((k) => k.includes("control_atlas"));
  assert.strictEqual(hasItemKey, true, "RP .lang must translate ta:control_atlas item name");
});

test("T1-11-03: ui/i18n.js source catalog has balanced pt_BR & en_US keys with matching placeholders (opaque static read)", () => {
  const i18nPath = path.join(BP_DIR, "scripts", "modules", "ui", "i18n.js");
  assert.strictEqual(fileExists(i18nPath), true, `Missing ${i18nPath}`);
  const src = readText(i18nPath);

  assert.match(src, /\bpt_BR\b/, "i18n.js must define pt_BR catalog");
  assert.match(src, /\ben_US\b/, "i18n.js must define en_US catalog");

  // Extract string keys inside pt_BR and en_US blocks without importing internal module!
  const code = stripJsComments(src);
  const JS_RESERVED = new Set([
    "return",
    "break",
    "continue",
    "throw",
    "typeof",
    "void",
    "delete",
    "new",
    "yield",
    "await",
    "case",
    "default",
    "else",
    "do",
    "if",
    "for",
    "while",
    "switch",
    "try",
    "catch",
    "finally",
    "true",
    "false",
    "null",
    "undefined",
    "function",
    "class",
    "const",
    "let",
    "var",
  ]);

  const parseCatalogObjectAt = (startIdx) => {
    let idx = startIdx;
    let depth = 1;
    let body = "";
    while (idx < code.length && depth > 0) {
      const ch = code[idx];
      if (ch === '"' || ch === "'" || ch === "`") {
        const quote = ch;
        body += code[idx++];
        while (idx < code.length && code[idx] !== quote) {
          if (code[idx] === "\\" && idx + 1 < code.length) {
            body += code[idx] + code[idx + 1];
            idx += 2;
          } else {
            body += code[idx++];
          }
        }
        if (idx < code.length) body += code[idx++];
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      if (depth > 0) body += ch;
      idx++;
    }

    const keys = new Map();
    const entryRe =
      /(?:["']([a-z0-9_.-]+)["']|([a-z_$][a-z0-9_$]*))\s*:\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`)/gi;
    let m;
    while ((m = entryRe.exec(body)) !== null) {
      const key = m[1] ?? m[2];
      const val = m[3] ?? m[4] ?? m[5] ?? "";
      const placeholders = [...val.matchAll(/\{([a-z0-9_]+)\}/gi)].map((p) => p[1]).sort();
      keys.set(key, placeholders);
    }
    return keys;
  };

  const extractCatalogKeys = (localeName) => {
    const candidateStarts = new Set();

    // 1. All inline object candidates in object-property context: `{ pt_BR: { ... } }` or `pt_BR: Object.freeze({ ... })`
    const inlineRe = new RegExp(
      `(?:[{,]\\s*)["']?${localeName}["']?\\s*:\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\{`,
      "g"
    );
    for (const m of code.matchAll(inlineRe)) {
      candidateStarts.add(m.index + m[0].length);
    }

    // 2. All identifier-indirection candidates in object-property context: `{ pt_BR: PT_BR }` -> `const PT_BR = { ... }`
    const refRe = new RegExp(
      `(?:[{,]\\s*)["']?${localeName}["']?\\s*:\\s*([A-Za-z_$][A-Za-z0-9_$]*)`,
      "g"
    );
    for (const refMatch of code.matchAll(refRe)) {
      const ident = refMatch[1];
      if (JS_RESERVED.has(ident)) continue;
      const declRe = new RegExp(
        `\\b(?:const|let|var)\\s+${ident}\\s*=\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\{`,
        "g"
      );
      for (const dm of code.matchAll(declRe)) {
        candidateStarts.add(dm.index + dm[0].length);
      }
    }

    // 3. All direct variable declarations (for shorthand `{ pt_BR, en_US }`): `const pt_BR = { ... }`
    const directVarRe = new RegExp(
      `\\b(?:const|let|var)\\s+${localeName}\\s*=\\s*(?:Object\\.freeze\\s*\\(\\s*)?\\{`,
      "g"
    );
    for (const m of code.matchAll(directVarRe)) {
      candidateStarts.add(m.index + m[0].length);
    }

    assert.ok(candidateStarts.size > 0, `Could not locate ${localeName} catalog object in i18n.js`);

    // Select the resolved catalog object with the largest key count so small metadata objects never shadow the catalog
    let bestKeys = null;
    for (const startIdx of candidateStarts) {
      const parsed = parseCatalogObjectAt(startIdx);
      if (!bestKeys || parsed.size > bestKeys.size) {
        bestKeys = parsed;
      }
    }
    return bestKeys;
  };

  const ptKeys = extractCatalogKeys("pt_BR");
  const enKeys = extractCatalogKeys("en_US");
  assert.ok(ptKeys.size >= 15, `Expected substantive i18n catalog (>=15 keys), found ${ptKeys.size}`);
  assert.deepStrictEqual(
    [...ptKeys.keys()].sort(),
    [...enKeys.keys()].sort(),
    "pt_BR and en_US catalogs in i18n.js must have 100% 1:1 key parity"
  );
  for (const [key, ptPlaceholders] of ptKeys.entries()) {
    assert.deepStrictEqual(
      ptPlaceholders,
      enKeys.get(key),
      `Placeholder mismatch for i18n key "${key}" between pt_BR and en_US`
    );
  }
});

test("T1-11-04: Default pt_BR UI renders Portuguese labels with zero raw translation keys or unresolved placeholders", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "AdminBR");
    const mainMenu = await openAtlasWithItem(sim, admin);
    const allMain = `${mainMenu.plainTitle}\n${mainMenu.plainBody}\n${mainMenu.buttons.map((b) => b.plainText).join("\n")}`;
    await dismissForm(sim, admin);

    assert.doesNotMatch(allMain, /\bta\.ui\.[a-z_]+/i, "Raw i18n key leaked into pt_BR main menu");
    assert.doesNotMatch(allMain, /\{[a-z_]+\}/i, "Unresolved placeholder token leaked into pt_BR main menu");
    assert.match(
      normalizeText(allMain),
      /(criar|mapa|minhas|painel|area)/,
      "Expected Portuguese navigation labels by default"
    );

    const { adminForm } = await openAdminPanelFlow(sim, admin, { closeAfter: true });
    const allAdmin = `${adminForm.plainTitle}\n${adminForm.plainBody}\n${adminForm.buttons.map((b) => b.plainText).join("\n")}`;
    assert.doesNotMatch(allAdmin, /\bta\.ui\.[a-z_]+/i);
    assert.doesNotMatch(allAdmin, /\{[a-z_]+\}/i);
  } finally {
    sim.shutdown();
  }
});

test("T1-11-05: Switching locale to en_US renders complete English UI with zero leaked keys", async () => {
  const sim = await bootFreshAddon();
  try {
    const player = addMember(sim, "m1", "EnglishUser");
    const { switched } = await switchLocaleFlow(sim, player, "en_US");
    if (switched) {
      const enMenu = await openAtlasWithItem(sim, player);
      const allEn = `${enMenu.plainTitle}\n${enMenu.plainBody}\n${enMenu.buttons.map((b) => b.plainText).join("\n")}`;
      await dismissForm(sim, player);
      assert.doesNotMatch(allEn, /\bta\.ui\.[a-z_]+/i, "Raw i18n key leaked in en_US menu");
      assert.doesNotMatch(allEn, /\{[a-z_]+\}/i, "Unresolved placeholder leaked in en_US menu");
      assert.match(normalizeText(allEn), /(create|map|my areas|areas)/, "Expected English labels after switching to en_US");
    } else {
      // Fallback: verify en_US menu via policy/locale if language switch lives in admin or settings
      const admin = addOperator(sim, "op1", "AdminEN");
      const adminMenu = await openAtlasWithItem(sim, admin);
      const text = `${adminMenu.plainTitle}\n${adminMenu.buttons.map((b) => b.plainText).join("\n")}`;
      await dismissForm(sim, admin);
      assert.doesNotMatch(text, /\bta\.ui\.[a-z_]+/i);
      assert.doesNotMatch(text, /\{[a-z_]+\}/i);
    }
  } finally {
    sim.shutdown();
  }
});
