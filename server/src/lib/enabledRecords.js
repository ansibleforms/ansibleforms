'use strict';
/******************************************************************/
/*                                                                */
/*  The connections turned on or off : repositories, databases,   */
/*  secret stores, credentials and registries each have an        */
/*  enabled flag (their page's Enabled, on by default). One       */
/*  turned off is kept as it is (its settings, a repository's     */
/*  working copy) but not used : a repository is neither pulled   */
/*  nor read, a database not queried, a secret store not asked,   */
/*  a credential not resolved, a registry neither built to nor    */
/*  pulled from. A use of one is refused, saying it is disabled,  */
/*  never quietly changed.                                        */
/*                                                                */
/*  Every reader goes through here : ENABLED in its WHERE, or     */
/*  assertEnabled on the record it found.                         */
/*                                                                */
/******************************************************************/
import Errors from "./errors.js";

// ------------------------------------------------------------------
// THE TABLES AND THEIR WORDS
// ------------------------------------------------------------------

// the tables that have the flag (the schema's 7 patch adds it to each)
export const ENABLED_TABLES = ["repositories", "databases", "secret_stores", "credentials", "registries"];

// what each is called in a refusal ("The database 'x' is disabled")
const KINDS = {
  repository: "repository",
  database: "database",
  secretStore: "secret store",
  credential: "credential",
  registry: "registry",
};

// the condition a query reads only the enabled ones with : a row from before the flag (NULL) is on
export const ENABLED = "COALESCE(enabled, 1) = 1";

// ------------------------------------------------------------------
// THE CHECKS
// ------------------------------------------------------------------

/**
 * Whether a record is turned on : its enabled flag, on when it has none (a row from before it, a
 * record not saved yet).
 *
 * Args:
 *   record (object): the record, as read from its table.
 *
 * Returns:
 *   boolean: true when it may be used.
 */
export function isEnabled(record) {
  const v = record?.enabled;
  if (v === undefined || v === null || v === "") return true;
  if (typeof v === "string") return !["0", "false", "off", "no"].includes(v.trim().toLowerCase());
  return !!Number(v);
}

/**
 * The words a use of a disabled record is refused with.
 *
 * Args:
 *   kind (string): what it is : repository, database, secretStore, credential or registry.
 *   name (string): its name.
 *
 * Returns:
 *   string: the message ("The database 'x' is disabled").
 */
export function disabledMessage(kind, name) {
  return `The ${KINDS[kind] || kind} '${name}' is disabled`;
}

/**
 * Refuses a record turned off : a 409 naming it as disabled.
 *
 * Args:
 *   kind (string): what it is (see disabledMessage).
 *   record (object): the record ; nothing is checked without one (the caller says it is missing).
 *
 * Returns:
 *   object: the record, for a caller that goes on with it.
 *
 * Raises:
 *   Errors.ConflictError: the record is turned off.
 */
export function assertEnabled(kind, record) {
  if (record && !isEnabled(record)) throw new Errors.ConflictError(disabledMessage(kind, record.name));
  return record;
}

/**
 * The enabled flag as stored : 1 or 0, on when it is not given (a new record, a seed or a
 * repository entry that does not say it).
 *
 * Args:
 *   value (any): what was given (a boolean, a number, a string, nothing).
 *
 * Returns:
 *   number: 1 or 0.
 */
export function enabledValue(value) {
  return isEnabled({ enabled: value }) ? 1 : 0;
}

export default { ENABLED_TABLES, ENABLED, isEnabled, disabledMessage, assertEnabled, enabledValue };
