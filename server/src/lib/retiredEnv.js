'use strict';
// The environment variables the app no longer has : what each set is settled another way now. An
// install may still set one, and a repository's general: map may still name one (the app wrote it
// there when it was saved from the page) : never a reason to refuse the rest, said as deprecated
// and passed over (app-start.js, lib/repoObjects/envType.js).

// the variables, each with what took its place
export const RETIRED_ENV = Object.freeze({
  LOG_CONSOLE_LEVEL: "LOG_LEVEL is the console's level too",
  JOBS_LIST_SIZE: "the jobs list shows every job, in pages",
  LOG_VIEW_LINES: "the server log shows every line, in pages",
  RTE_FILES_MAX_MB: "the files sent to a runner have no size limit",
});

/**
 * Whether a variable is one the app no longer has.
 *
 * Args:
 *   name (string): the variable.
 *
 * Returns:
 *   boolean: true when it is retired.
 */
export const isRetired = (name) => Object.hasOwn(RETIRED_ENV, name);

/**
 * The warning for the retired variables still set, logged once at start.
 *
 * Args:
 *   env (object): the environment, process.env by default.
 *
 * Returns:
 *   string[]: one line naming them all ; none when none is set (an empty value is not set).
 */
export function retiredEnvWarnings(env = process.env) {
  const set = Object.keys(RETIRED_ENV).filter((name) => env[name] !== undefined && env[name] !== "");
  if (!set.length) return [];
  return [`No longer used, to remove from the environment: ${set.map((name) => `${name} (${RETIRED_ENV[name]})`).join("; ")}`];
}

export default { RETIRED_ENV, isRetired, retiredEnvWarnings };
