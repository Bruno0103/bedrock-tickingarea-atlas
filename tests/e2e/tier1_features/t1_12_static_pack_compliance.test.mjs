/**
 * Tier 1 — Static Pack, Manifest, Assets, Minimap Reference & Compliance Audit (7 tests — F01, F02, F03, F19, F21, F22)
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  REPO_ROOT,
  BP_DIR,
  RP_DIR,
  DOCS_DIR,
  UUID_V4_RE,
  fileExists,
  readJson,
  readText,
  parsePngHeader,
  scanScriptsForForbiddenPatterns,
  runNodeScript,
} from "../harness/static_audit.mjs";

test("T1-12-01: BP & RP manifest.json strictly comply with Bedrock 26.70 schema & UUID linkage", () => {
  const bp = readJson(path.join(BP_DIR, "manifest.json"));
  const rp = readJson(path.join(RP_DIR, "manifest.json"));

  assert.strictEqual(bp.format_version, 2);
  assert.strictEqual(rp.format_version, 2);
  assert.deepStrictEqual(bp.header.min_engine_version, [1, 26, 70]);
  assert.deepStrictEqual(rp.header.min_engine_version, [1, 26, 70]);
  assert.strictEqual(bp.metadata?.product_type, "addon");
  assert.strictEqual(rp.metadata?.product_type, "addon");
  assert.ok(Array.isArray(bp.metadata?.authors) && bp.metadata.authors.length > 0);
  assert.ok(Array.isArray(rp.metadata?.authors) && rp.metadata.authors.length > 0);

  const uuids = [
    bp.header.uuid,
    rp.header.uuid,
    ...(bp.modules ?? []).map((m) => m.uuid),
    ...(rp.modules ?? []).map((m) => m.uuid),
  ];
  for (const u of uuids) {
    assert.match(u, UUID_V4_RE, `Invalid UUIDv4 in manifest: ${u}`);
  }
  assert.strictEqual(new Set(uuids).size, uuids.length, "All manifest header/module UUIDs must be unique");

  const rpDep = (bp.dependencies ?? []).find((d) => d.uuid === rp.header.uuid);
  assert.ok(rpDep, "BP manifest must declare dependency on exact RP header.uuid");
  assert.deepStrictEqual(rpDep.version, rp.header.version);
});

test("T1-12-02: Stable Script API versions (@minecraft/server 2.3.0, @minecraft/server-ui 2.0.0) & ZERO -beta", () => {
  const bpRaw = readText(path.join(BP_DIR, "manifest.json"));
  const rpRaw = readText(path.join(RP_DIR, "manifest.json"));
  assert.doesNotMatch(bpRaw, /-beta/i, "BP manifest must NEVER reference -beta");
  assert.doesNotMatch(rpRaw, /-beta/i, "RP manifest must NEVER reference -beta");

  const bp = JSON.parse(bpRaw);
  const serverDep = (bp.dependencies ?? []).find((d) => d.module_name === "@minecraft/server");
  const uiDep = (bp.dependencies ?? []).find((d) => d.module_name === "@minecraft/server-ui");

  assert.ok(serverDep, "BP manifest missing @minecraft/server dependency");
  assert.ok(uiDep, "BP manifest missing @minecraft/server-ui dependency");
  assert.strictEqual(serverDep.version, "2.3.0");
  assert.strictEqual(uiDep.version, "2.0.0");
});

test("T1-12-03: Zero forbidden legacy/unsafe APIs across BP scripts & zero deprecated JSON UI overrides in RP", () => {
  const scan = scanScriptsForForbiddenPatterns();
  assert.ok(scan.filesScanned >= 1, "Expected BP script files to exist for compliance scan");
  assert.deepStrictEqual(
    scan.violations,
    [],
    `Forbidden API patterns detected in BP scripts: ${JSON.stringify(scan.violations)}`
  );

  // Zero deprecated JSON UI / DDUI styling overrides
  assert.strictEqual(fileExists(path.join(RP_DIR, "ui", "hud_screen.json")), false);
  assert.strictEqual(fileExists(path.join(RP_DIR, "ui", "server_form.json")), false);
  assert.strictEqual(fileExists(path.join(RP_DIR, "ddui", "styling")), false);
});

test("T1-12-04: RP particle ta_border_marker.particle.json reuses vanilla atlas & PNG assets have valid headers", () => {
  const particlePath = path.join(RP_DIR, "particles", "ta_border_marker.particle.json");
  assert.strictEqual(fileExists(particlePath), true, `Missing ${particlePath}`);
  const particleJson = readJson(particlePath);
  const effect = particleJson.particle_effect;
  assert.ok(effect, "Particle JSON missing particle_effect root");
  assert.strictEqual(effect.description?.identifier, "ta:border_marker");
  assert.strictEqual(
    effect.description?.basic_render_parameters?.texture,
    "textures/particle/particles",
    "Particle must reuse vanilla textures/particle/particles for zero custom PNG RAM"
  );
  assert.strictEqual(effect.components?.["minecraft:particle_motion_collision"], undefined);

  const itemTexPath = path.join(RP_DIR, "textures", "item_texture.json");
  assert.strictEqual(fileExists(itemTexPath), true, `Missing ${itemTexPath}`);
  const itemTex = readJson(itemTexPath);
  assert.ok(itemTex.texture_data && Object.keys(itemTex.texture_data).length > 0);

  for (const pngPath of [
    path.join(BP_DIR, "pack_icon.png"),
    path.join(RP_DIR, "pack_icon.png"),
    path.join(RP_DIR, "textures", "items", "control_atlas.png"),
  ]) {
    assert.strictEqual(fileExists(pngPath), true, `Missing PNG asset: ${pngPath}`);
    const info = parsePngHeader(pngPath);
    assert.strictEqual(info.validPng, true, `Invalid PNG header in ${pngPath}`);
    assert.ok(info.width >= 16 && info.height >= 16, `Unexpected PNG size ${info.width}x${info.height} in ${pngPath}`);
  }
});

test("T1-12-05: Reference minimap analysis covers all 6 CurseForge 26.70 addons (F01)", () => {
  const docPath = path.join(DOCS_DIR, "MINIMAP_REFERENCE_ANALYSIS.md");
  assert.strictEqual(fileExists(docPath), true, `Missing ${docPath}`);
  const text = readText(docPath);
  assert.ok(text.length > 1000, "MINIMAP_REFERENCE_ANALYSIS.md must be substantive");

  for (const addonName of [
    "Anzu Minimap",
    "Minimap 3D",
    "Super Minimap",
    "Explorer's Minimap",
    "Just Minimap",
    "Mini Map",
  ]) {
    assert.ok(
      text.toLowerCase().includes(addonName.toLowerCase()),
      `MINIMAP_REFERENCE_ANALYSIS.md must analyze "${addonName}"`
    );
  }
});

test("T1-12-06: Complete documentation suite exists including API_REFERENCE, PUBSUB_TOPICS & MCPE-242529 note", () => {
  const requiredFiles = [
    path.join(REPO_ROOT, "README.md"),
    path.join(REPO_ROOT, "CHANGELOG.md"),
    path.join(DOCS_DIR, "ARCHITECTURE.md"),
    path.join(DOCS_DIR, "PUBSUB_TOPICS.md"),
    path.join(DOCS_DIR, "API_REFERENCE.md"),
    path.join(DOCS_DIR, "USER_ADMIN_GUIDE.md"),
    path.join(DOCS_DIR, "PERFORMANCE_GALAXY_A03S.md"),
    path.join(DOCS_DIR, "ACHIEVEMENTS_MCPE_242529.md"),
  ];
  for (const f of requiredFiles) {
    assert.strictEqual(fileExists(f), true, `Missing required documentation file: ${f}`);
    assert.ok(readText(f).trim().length >= 200, `Documentation file too short: ${f}`);
  }

  const mcpeDoc = readText(path.join(DOCS_DIR, "ACHIEVEMENTS_MCPE_242529.md"));
  assert.match(mcpeDoc, /MCPE-242529/i);
  const perfDoc = readText(path.join(DOCS_DIR, "PERFORMANCE_GALAXY_A03S.md"));
  assert.match(perfDoc, /Galaxy A03s/i);
  assert.match(perfDoc, /32/);
});

test("T1-12-07: Automated repository validator scripts/validate_addon.mjs exits 0 with zero errors (F21)", () => {
  const res = runNodeScript("scripts/validate_addon.mjs");
  assert.strictEqual(
    res.status,
    0,
    `scripts/validate_addon.mjs failed (exit ${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
  );
});
