/******************************************************************/
/*                                                                */
/*  A file's hash, the same for every Designer section : what a   */
/*  read gives with the file's text and a save sends back, so a   */
/*  save over a file changed since it was read (another tab, a    */
/*  pull, another user) is refused, in the same words everywhere. */
/*                                                                */
/******************************************************************/
import crypto from "crypto";
import Errors from "./errors.js";

/**
 * The hash a file's text is known by : what a save sends back to say which text it changes.
 *
 * Args:
 *   text (string|Buffer|null): the text ; null for a file that is not there.
 *
 * Returns:
 *   string: its sha256, hex ; '' for no file.
 */
export const hashOf = (text) =>
  text === null || text === undefined ? "" : crypto.createHash("sha256").update(Buffer.isBuffer(text) ? text : String(text), "utf8").digest("hex");

/**
 * Refuses a save over a file changed since it was read : its text now has another hash than the
 * one sent back. No hash sent (undefined, an older client) : nothing checked, until 8.0.
 *
 * Args:
 *   current (string|null): the file's text now ; null when it is not there.
 *   baseHash (string|undefined): the hash it was read with ('' : it was not there, a new file).
 *   label (string): the file, as the message names it.
 *
 * Raises:
 *   Errors.BadRequestError: a hash that is not a string.
 *   Errors.ConflictError: the file changed since it was read.
 */
export function assertUnchanged(current, baseHash, label) {
  if (baseHash === undefined || baseHash === null) return;
  if (typeof baseHash !== "string") throw new Errors.BadRequestError("The hash must be text");
  if (hashOf(current) !== baseHash) throw new Errors.ConflictError(`${label} changed meanwhile: reload it`);
}

export default { hashOf, assertUnchanged };
