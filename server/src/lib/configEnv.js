// ===========================================================================
// CONFIG.YAML'S VARIABLES, DEPRECATED
// ===========================================================================
// config.yaml held the base configuration : the roles, the categories and the constants. Since
// 7.11.0 each is in files of its own (ROLES_PATH, CATEGORIES_PATH, CONSTANTS_PATH, or a repository
// used for it), the ones config.yaml or its database copy holds moved there on the start
// (Settings.moveBaseKeysToFiles). Its two variables are still read until 8.0 for what could not
// move, and said once at start while they are set.

// the variables, each with what the start says of it
export const DEPRECATED_CONFIG_ENV = Object.freeze({
  CONFIG_PATH: "the roles, the categories and the constants of config.yaml move into files of their own (ROLES_PATH, CATEGORIES_PATH, CONSTANTS_PATH) on the start",
  ENABLE_CONFIG_IN_DATABASE: "the roles, the categories and the constants of the database copy of config.yaml move into files of their own (ROLES_PATH, CATEGORIES_PATH, CONSTANTS_PATH) on the start",
});

/**
 * The warnings for config.yaml's variables still set, logged once at start.
 *
 * Args:
 *   env (object): the environment, process.env by default.
 *
 * Returns:
 *   string[]: one per variable set (an empty value is not set).
 */
export function configEnvWarnings(env = process.env) {
  const warnings = [];
  for (const [name, why] of Object.entries(DEPRECATED_CONFIG_ENV)) {
    if (env[name] === undefined || env[name] === "") continue;
    warnings.push(`${name} is deprecated since 7.11.0 (removed in 8.0): ${why}`);
  }
  return warnings;
}

export default { DEPRECATED_CONFIG_ENV, configEnvWarnings };
