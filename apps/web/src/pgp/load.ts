import type * as Core from './core';

/** Loads OpenPGP.js and what uses it, once. */
let core: Promise<typeof Core> | null = null;
export function loadPgp(): Promise<typeof Core> {
  core ??= import('./core').catch((err: unknown) => {
    // Let the next attempt try again after a network error.
    core = null;
    throw err;
  });
  return core;
}
