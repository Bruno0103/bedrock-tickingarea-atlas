/**
 * Node 22 ESM preload registration hook for the independent E2E BDS 1.26.70.3 Simulator.
 * Usage: node --import ./tests/e2e/harness/register.mjs --test <files>
 *
 * Maps `@minecraft/server` -> `mc_server_sim.mjs` and `@minecraft/server-ui` -> `mc_server_ui_sim.mjs`,
 * and propagates `?boot=<seq>` query strings across all addon imports under `packs/BP/scripts/`
 * and `_fixture_` so every test and simulated BDS restart gets a fresh module graph.
 */
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

if (!globalThis.__E2E_LOADER_REGISTERED__) {
  const harnessDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(harnessDir, "..", "..", "..");
  const addonScriptsDir = path.resolve(repoRoot, "packs", "BP", "scripts");

  const data = {
    serverSimUrl: pathToFileURL(path.join(harnessDir, "mc_server_sim.mjs")).href,
    uiSimUrl: pathToFileURL(path.join(harnessDir, "mc_server_ui_sim.mjs")).href,
    addonScriptsPrefix: pathToFileURL(addonScriptsDir).href.replace(/\/?$/, "/"),
    fixturePrefix: pathToFileURL(path.join(harnessDir, "_fixture_")).href,
  };

  register("./loader.mjs", { parentURL: import.meta.url, data });
  globalThis.__E2E_LOADER_REGISTERED__ = true;
}
