/**
 * Zero-config Node.js 22 ESM mock resolver for `@minecraft/server` and `@minecraft/server-ui`.
 * Uses synchronous `module.registerHooks` (Node >= 22.15) with `module.register` fallback,
 * guaranteeing exact singleton identity with `mock_mc_server.mjs` and `mock_mc_server_ui.mjs`
 * under unmodified `npm run test:unit`.
 */

import * as nodeModule from "node:module";
import { isMainThread } from "node:worker_threads";

const MOCK_SERVER_URL = new URL("./mock_mc_server.mjs", import.meta.url).href;
const MOCK_SERVER_UI_URL = new URL("./mock_mc_server_ui.mjs", import.meta.url).href;
const LOADER_GUARD = Symbol.for("bedrock_tickingarea_atlas.unit_loader_registered");

/**
 * Synchronous/async ESM resolve hook redirecting Bedrock module specifiers to unit mocks.
 * @param {string} specifier
 * @param {object} context
 * @param {Function} nextResolve
 */
export function resolve(specifier, context, nextResolve) {
  if (specifier === "@minecraft/server") {
    return { url: MOCK_SERVER_URL, shortCircuit: true };
  }
  if (specifier === "@minecraft/server-ui") {
    return { url: MOCK_SERVER_UI_URL, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

/**
 * Idempotently register the unit mock resolver hooks in the current Node process.
 * @returns {{ registered: boolean, mode: 'cached' | 'registerHooks' | 'register' | 'worker' }}
 */
export function registerUnitLoader() {
  if (globalThis[LOADER_GUARD]) {
    return { registered: true, mode: "cached" };
  }

  if (typeof nodeModule.registerHooks === "function") {
    const handle = nodeModule.registerHooks({ resolve });
    globalThis[LOADER_GUARD] = handle;
    return { registered: true, mode: "registerHooks" };
  }

  if (isMainThread && typeof nodeModule.register === "function") {
    nodeModule.register(import.meta.url);
    globalThis[LOADER_GUARD] = true;
    return { registered: true, mode: "register" };
  }

  return { registered: false, mode: "worker" };
}

// Auto-register on main thread import (supports both `--import` and direct test imports)
if (isMainThread) {
  registerUnitLoader();
}
