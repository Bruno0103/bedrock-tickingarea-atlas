/**
 * Minimal transitive dependency for `_fixture_addon.mjs`.
 * Tracks module-level mutable state to empirically verify that `loader.mjs`
 * propagates `?boot=<seq>` transitively and resets module-level state on restart.
 */
let counter = 0;

export function incrementCounter() {
  counter += 1;
  return counter;
}

export function getCounter() {
  return counter;
}
