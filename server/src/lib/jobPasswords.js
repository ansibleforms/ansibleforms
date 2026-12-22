/******************************************************************/
/*                                                                */
/*  A job's password fields, encrypted in its extravars.          */
/*                                                                */
/*  A form's password fields are sealed once, when the job is     */
/*  launched (Job.launch), and stay sealed in jobs.extravars and  */
/*  in memory : through an approval, a relaunch, a resume, a      */
/*  multistep's steps and a workflow's nodes. They are opened     */
/*  only when the job is handed to its runner, so the database,   */
/*  its binary logs and its backups never hold them readable.     */
/*                                                                */
/*  A sealed value says so itself (its prefix) : it is opened and */
/*  masked without the form, which may have changed since, and    */
/*  whose model paths a step's or a node's slice of the extravars */
/*  no longer follows.                                            */
/*                                                                */
/*  AES-256-GCM, under a key derived from ENCRYPTION_SECRET : a   */
/*  wrong key is refused, where the AES-CTR of lib/crypto.js      */
/*  would answer other bytes, and run the job with them.          */
/*                                                                */
/******************************************************************/
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";
import appConfig from "../../config/app.config.js";
import logger from "./logger.js";
import { mapPasswords } from "./formEngine/output.js";

// what a sealed value starts with, its version in it ; the tag covers it too
const PREFIX = "$AFSEALED$1$";
const SALT = "ansibleforms-job-passwords";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
// a sealed value in a JSON text : base64url, so nothing in it is escaped
const SEALED_IN_JSON = /"\$AFSEALED\$1\$[A-Za-z0-9_-]*"/g;
export const PASSWORD_MASK = "********";

// ─── one value ───

/**
 * The AES key of an encryption secret, for this use only.
 *
 * Args:
 *   secret (string): the encryption secret (appConfig.encryptionSecret).
 *
 * Returns:
 *   Buffer: the 32-byte key.
 */
const keyFrom = (secret) => Buffer.from(hkdfSync("sha256", secret, SALT, "", 32));

/**
 * Whether a value is a sealed one.
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   boolean: true when it carries the prefix of a sealed value.
 */
export function isSealed(value) {
  return typeof value === "string" && value.startsWith(PREFIX);
}

/**
 * Seals a value with ENCRYPTION_SECRET.
 *
 * Args:
 *   value (any): the value, any JSON value : a number opens as a number.
 *
 * Returns:
 *   string: the prefix, then the iv, the tag and the encrypted value in base64url.
 */
export function sealValue(value) {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(appConfig.encryptionSecret), iv);
  cipher.setAAD(Buffer.from(PREFIX));
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

/**
 * Opens a sealed value, with ENCRYPTION_SECRET, else ENCRYPTION_SECRET_PREVIOUS, else the public
 * default : a job sealed before the key was changed still runs.
 *
 * Args:
 *   sealed (string): what sealValue returned.
 *
 * Returns:
 *   any: the value.
 *
 * Raises:
 *   Error: none of the keys opens it.
 */
export function openValue(sealed) {
  const bytes = Buffer.from(String(sealed).slice(PREFIX.length), "base64url");
  const secrets = new Set([appConfig.encryptionSecret, appConfig.encryptionSecretPrevious, appConfig.encryptionSecretDefault].filter(Boolean));
  for (const secret of secrets) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret), bytes.subarray(0, IV_LENGTH), { authTagLength: TAG_LENGTH });
      decipher.setAAD(Buffer.from(PREFIX));
      decipher.setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
      const text = Buffer.concat([decipher.update(bytes.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString("utf8");
      return JSON.parse(text);
    } catch {
      // sealed with another key : the next one
    }
  }
  throw new Error("a password field of the job cannot be decrypted: it was encrypted with another ENCRYPTION_SECRET");
}

// ─── the extravars ───

/**
 * A value with every sealed value in it replaced, at any depth. What holds none is returned as
 * it is, never copied ; the value given is never changed.
 *
 * Args:
 *   value (any): the value.
 *   fn (function): (sealed) => what takes its place.
 *
 * Returns:
 *   any: the value, or a copy with the replacements.
 */
function mapSealed(value, fn) {
  if (isSealed(value)) return fn(value);
  if (!value || typeof value !== "object") return value;
  let copy = null;
  for (const [key, item] of Object.entries(value)) {
    const mapped = mapSealed(item, fn);
    if (mapped === item) continue;
    copy ??= Array.isArray(value) ? [...value] : { ...value };
    copy[key] = mapped;
  }
  return copy ?? value;
}

/**
 * The strings and numbers a value holds, at any depth, as strings : what the output must not show.
 *
 * Args:
 *   value (any): an opened value.
 *
 * Returns:
 *   string[]: them.
 */
function leavesOf(value) {
  if (typeof value === "string") return [value];
  if (typeof value === "number") return [String(value)];
  return value && typeof value === "object" ? Object.values(value).flatMap(leavesOf) : [];
}

/**
 * A copy of a job's extravars with the values of the form's password fields sealed, at their model
 * path, list rows and yaml subforms included. A value sealed already stays as it is.
 *
 * Args:
 *   extravars (object): the extravars.
 *   fields (object[]): the form's fields, a wizard's steps included (maskableFields).
 *   subforms (object[]): the form's subforms.
 *   options (object):
 *     trusted (boolean): the extravars come from a stored job (a relaunch, an approval) or from
 *       the parent job (a step, a node), so the sealed values in them are ours. Otherwise any
 *       text that starts like one was typed by someone : it is sealed as the text it is.
 *     readable (Set<string>): top-level keys left readable, the launch reads them itself.
 *
 * Returns:
 *   object: the sealed copy.
 *
 * Raises:
 *   Error: the extravars cannot be copied ; never answers them unsealed.
 */
export function sealPasswords(extravars, fields, subforms = [], { trusted = false, readable = new Set() } = {}) {
  const own = trusted ? extravars : mapSealed(extravars, sealValue);
  const sealed = mapPasswords(own, fields || [], subforms, (value, path) => (isSealed(value) || readable.has(path[0]) ? value : sealValue(value)));
  if (sealed === undefined) throw new Error("the password fields of the job could not be encrypted");
  return sealed;
}

/**
 * A job's extravars with their sealed values opened, for its runner.
 *
 * Args:
 *   extravars (object): the extravars as stored.
 *   options (object): { lenient (boolean): a value that cannot be opened is logged and left
 *     sealed, for a caller that only needs what to mask in the output }.
 *
 * Returns:
 *   object: { extravars : the opened copy, passwords : top-level key -> its opened value, for the
 *     keys that held a sealed value only, secrets (string[]) : the opened values, for the output's
 *     mask }.
 *
 * Raises:
 *   Error: a value cannot be opened (not when lenient).
 */
export function openPasswords(extravars, { lenient = false } = {}) {
  const secrets = [];
  const opened = mapSealed(extravars, (sealed) => {
    try {
      const value = openValue(sealed);
      secrets.push(...leavesOf(value));
      return value;
    } catch (err) {
      if (!lenient) throw err;
      logger.warning(err.message);
      return sealed;
    }
  });
  const passwords = Object.fromEntries(Object.entries(opened || {}).filter(([key, value]) => value !== extravars[key]));
  return { extravars: opened, passwords, secrets };
}

// ─── what leaves the server ───

/**
 * A value with every sealed value in it masked.
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   any: the value, or a masked copy.
 */
export const maskSealed = (value) => mapSealed(value, () => PASSWORD_MASK);

/**
 * A JSON text with every sealed value in it masked.
 *
 * Args:
 *   text (string): the JSON text.
 *
 * Returns:
 *   string: the masked text.
 */
export const maskSealedText = (text) => (typeof text === "string" ? text.replace(SEALED_IN_JSON, `"${PASSWORD_MASK}"`) : text);

export default { PASSWORD_MASK, isSealed, sealValue, openValue, sealPasswords, openPasswords, maskSealed, maskSealedText };
