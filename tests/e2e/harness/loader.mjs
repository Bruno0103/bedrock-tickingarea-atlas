/**
 * Node 22 worker-thread ESM resolution hook.
 * Purely deterministic URL rewriting — never touches main-thread simulation globals.
 */
let config = {
  serverSimUrl: "",
  uiSimUrl: "",
  addonScriptsPrefix: "",
  fixturePrefix: "",
};

/**
 * Receives immutable configuration data from `register.mjs`.
 * @param {object} data
 */
export function initialize(data) {
  if (data && typeof data === "object") {
    config = { ...config, ...data };
  }
}

/**
 * Intercepts `@minecraft/server` & `@minecraft/server-ui` specifiers and propagates
 * `?boot=<seq>` transitively across relative/local imports inside the addon scripts tree.
 *
 * @param {string} specifier
 * @param {{ parentURL?: string, conditions?: string[] }} context
 * @param {Function} nextResolve
 */
export async function resolve(specifier, context, nextResolve) {
  // 1. Canonical Bedrock Script API remapping (never append ?boot= so all boots share live facade)
  if (specifier === "@minecraft/server") {
    return { shortCircuit: true, url: config.serverSimUrl };
  }
  if (specifier === "@minecraft/server-ui") {
    return { shortCircuit: true, url: config.uiSimUrl };
  }

  // 2. Transitive ?boot=<seq> propagation for fresh ESM evaluation on test isolation & BDS restart
  const parentUrl = context?.parentURL;
  if (parentUrl && parentUrl.includes("boot=")) {
    const match = /[?&]boot=(\d+)/.exec(parentUrl);
    if (
      match &&
      (specifier.startsWith("./") ||
        specifier.startsWith("../") ||
        specifier.startsWith("file://"))
    ) {
      const resolved = await nextResolve(specifier, context);
      const isAddonModule =
        (config.addonScriptsPrefix && resolved.url.startsWith(config.addonScriptsPrefix)) ||
        (config.fixturePrefix && resolved.url.startsWith(config.fixturePrefix));

      if (isAddonModule && !/[?&]boot=/.test(resolved.url)) {
        const sep = resolved.url.includes("?") ? "&" : "?";
        return { ...resolved, url: `${resolved.url}${sep}boot=${match[1]}` };
      }
      return resolved;
    }
  }

  return nextResolve(specifier, context);
}
