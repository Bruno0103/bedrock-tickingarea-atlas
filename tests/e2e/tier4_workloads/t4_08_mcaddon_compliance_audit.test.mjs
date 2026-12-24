/**
 * Tier 4 — Workload W8: End-to-End `.mcaddon` Artifact, Manifest, Asset, i18n & Documentation Compliance Audit
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  REPO_ROOT,
  BP_DIR,
  RP_DIR,
  DOCS_DIR,
  SCRIPTS_DIR,
  DIST_DIR,
  UUID_V4_RE,
  fileExists,
  readJson,
  readText,
  listFilesRecursive,
  parseLangFile,
  parsePngHeader,
  scanScriptsForForbiddenPatterns,
  readZipEntries,
  runNodeScript,
} from "../harness/static_audit.mjs";

test("W8: Full release compliance audit (validate_addon, manifests, zero-Beta, PNGs, i18n parity, docs & .mcaddon ZIP archive)", () => {
  // 1. Repository validator script exits 0 cleanly
  const valRes = runNodeScript("scripts/validate_addon.mjs");
  assert.strictEqual(
    valRes.status,
    0,
    `scripts/validate_addon.mjs failed (exit ${valRes.status}):\n${valRes.stdout}\n${valRes.stderr}`
  );

  // 2. Packager script exists and is valid JS
  const buildScript = path.join(SCRIPTS_DIR, "build_mcaddon.mjs");
  assert.strictEqual(fileExists(buildScript), true, `Missing ${buildScript}`);

  // 3. Strict BP & RP manifest compliance (26.70, stable 2.3.0 / 2.0.0, product_type: addon, unique UUIDv4s)
  const bpRaw = readText(path.join(BP_DIR, "manifest.json"));
  const rpRaw = readText(path.join(RP_DIR, "manifest.json"));
  assert.doesNotMatch(bpRaw, /-beta/i);
  assert.doesNotMatch(rpRaw, /-beta/i);
  const bp = JSON.parse(bpRaw);
  const rp = JSON.parse(rpRaw);

  assert.strictEqual(bp.format_version, 2);
  assert.strictEqual(rp.format_version, 2);
  assert.deepStrictEqual(bp.header.min_engine_version, [1, 26, 70]);
  assert.deepStrictEqual(rp.header.min_engine_version, [1, 26, 70]);
  assert.strictEqual(bp.metadata?.product_type, "addon");
  assert.strictEqual(rp.metadata?.product_type, "addon");

  const uuids = [
    bp.header.uuid,
    rp.header.uuid,
    ...(bp.modules ?? []).map((m) => m.uuid),
    ...(rp.modules ?? []).map((m) => m.uuid),
  ];
  assert.strictEqual(new Set(uuids).size, uuids.length);
  for (const u of uuids) assert.match(u, UUID_V4_RE);

  const serverDep = (bp.dependencies ?? []).find((d) => d.module_name === "@minecraft/server");
  const uiDep = (bp.dependencies ?? []).find((d) => d.module_name === "@minecraft/server-ui");
  const rpDep = (bp.dependencies ?? []).find((d) => d.uuid === rp.header.uuid);
  assert.strictEqual(serverDep?.version, "2.3.0");
  assert.strictEqual(uiDep?.version, "2.0.0");
  assert.ok(rpDep, "BP manifest must link to RP header.uuid");

  // 4. Static script scan for banned APIs & deprecated RP JSON UI overrides
  const scan = scanScriptsForForbiddenPatterns();
  assert.ok(scan.filesScanned >= 1, "Expected BP scripts to exist");
  assert.deepStrictEqual(scan.violations, [], `Forbidden APIs detected: ${JSON.stringify(scan.violations)}`);
  assert.strictEqual(fileExists(path.join(RP_DIR, "ui", "hud_screen.json")), false);
  assert.strictEqual(fileExists(path.join(RP_DIR, "ui", "server_form.json")), false);
  assert.strictEqual(fileExists(path.join(RP_DIR, "ddui", "styling")), false);

  // 5. Particle JSON & PNG integrity
  const particle = readJson(path.join(RP_DIR, "particles", "ta_border_marker.particle.json"));
  assert.strictEqual(particle.particle_effect?.description?.identifier, "ta:border_marker");
  assert.strictEqual(
    particle.particle_effect?.description?.basic_render_parameters?.texture,
    "textures/particle/particles"
  );
  for (const png of [
    path.join(BP_DIR, "pack_icon.png"),
    path.join(RP_DIR, "pack_icon.png"),
    path.join(RP_DIR, "textures", "items", "control_atlas.png"),
  ]) {
    assert.strictEqual(fileExists(png), true, `Missing PNG asset: ${png}`);
    assert.strictEqual(parsePngHeader(png).validPng, true, `Corrupt PNG header: ${png}`);
  }

  // 6. Bilingual pt_BR <-> en_US .lang 1:1 parity in BP & RP
  for (const dir of [BP_DIR, RP_DIR]) {
    const langs = readJson(path.join(dir, "texts", "languages.json"));
    assert.ok(langs.includes("pt_BR") && langs.includes("en_US"));
    const pt = parseLangFile(path.join(dir, "texts", "pt_BR.lang"));
    const en = parseLangFile(path.join(dir, "texts", "en_US.lang"));
    assert.ok(pt.size > 0);
    assert.deepStrictEqual([...pt.keys()].sort(), [...en.keys()].sort());
  }

  // 7. Complete documentation suite including Minimap Reference, API Reference, Pub/Sub Topics & MCPE-242529
  for (const docPath of [
    path.join(REPO_ROOT, "README.md"),
    path.join(REPO_ROOT, "CHANGELOG.md"),
    path.join(DOCS_DIR, "MINIMAP_REFERENCE_ANALYSIS.md"),
    path.join(DOCS_DIR, "ARCHITECTURE.md"),
    path.join(DOCS_DIR, "PUBSUB_TOPICS.md"),
    path.join(DOCS_DIR, "API_REFERENCE.md"),
    path.join(DOCS_DIR, "USER_ADMIN_GUIDE.md"),
    path.join(DOCS_DIR, "PERFORMANCE_GALAXY_A03S.md"),
    path.join(DOCS_DIR, "ACHIEVEMENTS_MCPE_242529.md"),
  ]) {
    assert.strictEqual(fileExists(docPath), true, `Missing required doc: ${docPath}`);
    assert.ok(readText(docPath).trim().length >= 200, `Doc too short: ${docPath}`);
  }
  assert.match(readText(path.join(DOCS_DIR, "ACHIEVEMENTS_MCPE_242529.md")), /MCPE-242529/i);

  // 8. If built `.mcaddon` artifact exists in `dist/`, unpack & verify ZIP contents strictly
  const mcaddons = listFilesRecursive(DIST_DIR, (f) => f.endsWith(".mcaddon"));
  if (mcaddons.length > 0) {
    const archivePath = mcaddons[mcaddons.length - 1];
    const entries = readZipEntries(archivePath);
    const names = [...entries.keys()];
    assert.ok(entries.size >= 10, `Expected full pack entries in ${archivePath}, got ${entries.size}`);

    const bpManifestEntry = names.find((n) => /(^|\/)BP\/manifest\.json$/i.test(n));
    const rpManifestEntry = names.find((n) => /(^|\/)RP\/manifest\.json$/i.test(n));
    const mainJsEntry = names.find((n) => /(^|\/)BP\/scripts\/main\.js$/i.test(n));
    const particleEntry = names.find((n) => /ta_border_marker\.particle\.json$/i.test(n));
    const itemEntry = names.find((n) => /control_atlas\.json$/i.test(n));

    assert.ok(bpManifestEntry, "Built .mcaddon missing BP/manifest.json");
    assert.ok(rpManifestEntry, "Built .mcaddon missing RP/manifest.json");
    assert.ok(mainJsEntry, "Built .mcaddon missing BP/scripts/main.js");
    assert.ok(particleEntry, "Built .mcaddon missing ta_border_marker.particle.json");
    assert.ok(itemEntry, "Built .mcaddon missing control_atlas.json");

    const zipBpText = entries.get(bpManifestEntry).toString("utf8");
    const zipRpText = entries.get(rpManifestEntry).toString("utf8");
    assert.doesNotMatch(zipBpText, /-beta/i);
    assert.doesNotMatch(zipRpText, /-beta/i);
    assert.strictEqual(JSON.parse(zipBpText).metadata?.product_type, "addon");
    assert.strictEqual(JSON.parse(zipRpText).metadata?.product_type, "addon");
  }
});
