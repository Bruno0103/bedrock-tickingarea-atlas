/**
 * Shared Opaque-Box Test Helpers for Tier 1–4 E2E Suites.
 * Operates exclusively on public observable BDS channels (sim_controller + ui_driver).
 */
import assert from "node:assert/strict";
import {
  createSimulation,
  PlayerPermissionLevel,
  CommandPermissionLevel,
  assertZeroEntitySpawns,
  assertNoLeadingSlashCommands,
  assertAllDpKeysUnder,
} from "./sim_controller.mjs";

/**
 * Creates a fresh isolated BDS 1.26.70.3 simulation and boots `packs/BP/scripts/main.js`.
 */
export async function bootFreshAddon(options = {}) {
  const sim = createSimulation(options);
  await sim.bootAddon();
  return sim;
}

/**
 * Convenience player factories with authentic Bedrock 2.3.0 permission enums.
 */
export function addMember(sim, id, name = id, opts = {}) {
  return sim.addPlayer({
    id,
    name,
    playerPermissionLevel: PlayerPermissionLevel.Member,
    commandPermissionLevel: CommandPermissionLevel.Any,
    ...opts,
  });
}

export function addVisitor(sim, id, name = id, opts = {}) {
  return sim.addPlayer({
    id,
    name,
    playerPermissionLevel: PlayerPermissionLevel.Visitor,
    commandPermissionLevel: CommandPermissionLevel.Any,
    ...opts,
  });
}

export function addOperator(sim, id, name = id, opts = {}) {
  return sim.addPlayer({
    id,
    name,
    playerPermissionLevel: PlayerPermissionLevel.Operator,
    commandPermissionLevel: CommandPermissionLevel.Admin,
    ...opts,
  });
}

/**
 * Reads persisted metadata (`ta:v1:meta`) and all sharded area records (`ta:v1:area:<id>`)
 * directly from observable World Dynamic Properties.
 */
export function readPersistedState(sim) {
  const snap = sim.getDynamicPropertySnapshot();
  const metaRaw = snap["ta:v1:meta"];
  const policyRaw = snap["ta:v1:policy"];
  const meta = typeof metaRaw === "string" ? JSON.parse(metaRaw) : null;
  const policy = typeof policyRaw === "string" ? JSON.parse(policyRaw) : null;
  const areas = [];
  for (const [k, v] of Object.entries(snap)) {
    if (k.startsWith("ta:v1:area:") && typeof v === "string") {
      areas.push(JSON.parse(v));
    }
  }
  return { meta, policy, areas, rawKeys: Object.keys(snap), snapshot: snap };
}

/**
 * Returns addon-executed commands (excluding external BDS console commands).
 */
export function getAddonCommands(sim, sinceTick = 0) {
  return sim
    .getCommandLog()
    .filter((entry) => entry.source !== "console" && entry.tick >= sinceTick);
}

/**
 * Returns particles visible to `playerId` (either targeted via player.spawnParticle
 * or broadcast in same dimension via dimension.spawnParticle fallback).
 */
export function getParticlesVisibleTo(sim, player, sinceTick = 0) {
  return sim.getParticleLog().filter((p) => {
    if (p.tick < sinceTick) return false;
    if (p.scope === "player") return p.targetPlayerId === player.id;
    return p.dimensionId === player.dimension.id;
  });
}

/**
 * Extracts normalized RGB tuple from a recorded particle's MolangVariableMap snapshot.
 */
export function extractParticleRgb(particleEntry) {
  if (!particleEntry?.molang) return null;
  for (const val of Object.values(particleEntry.molang)) {
    if (val && (val.kind === "colorRGB" || val.kind === "colorRGBA")) {
      return { red: val.red, green: val.green, blue: val.blue };
    }
  }
  // Fallback if separate float variables were used (e.g. variable.color_r/g/b)
  const keys = Object.keys(particleEntry.molang);
  const rKey = keys.find((k) => /(_r|\.r|red)$/i.test(k));
  const gKey = keys.find((k) => /(_g|\.g|green)$/i.test(k));
  const bKey = keys.find((k) => /(_b|\.b|blue)$/i.test(k));
  if (rKey && gKey && bKey) {
    return {
      red: particleEntry.molang[rKey]?.value,
      green: particleEntry.molang[gKey]?.value,
      blue: particleEntry.molang[bKey]?.value,
    };
  }
  return null;
}

/**
 * Runs standard cross-cutting Bedrock 26.70 safety assertions on a simulation.
 */
export function assertCoreInvariants(sim) {
  assertZeroEntitySpawns(sim);
  assertNoLeadingSlashCommands(sim);
  assertAllDpKeysUnder(sim, 16_384);
}

export function assertValidCmdName(cmdName) {
  assert.match(
    String(cmdName),
    /^[a-z0-9_]{1,24}$/,
    `Expected sanitized cmdName matching /^[a-z0-9_]{1,24}$/, got "${cmdName}"`
  );
}
