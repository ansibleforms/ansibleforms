/******************************************************************/
/*                                                                */
/*  What the custom credentials of a job give it, kept beside the */
/*  resolved credentials and never in them, so that neither       */
/*  reaches a playbook as a variable : by the object itself, one  */
/*  credential's (its type and values) or a whole resolved map's  */
/*  (models/credential.model.v2.js resolveCredentialMap).         */
/*                                                                */
/******************************************************************/
import Errors from "./errors.js";
import { injectionsOf } from "./credentialTypeDefs.js";

// a resolved custom credential -> { name, type, values, secrets }
const resolved = new WeakMap();
// a resolved map of credentials -> { secrets, inject }
const maps = new WeakMap();

/**
 * Keeps what a resolved custom credential was made from.
 *
 * Args:
 *   credential (object): the credential, as resolveCredential gives it.
 *   from (object): { name (the credential's), type (its definition), values (every field's),
 *     secrets (string[] : the values its job's output must not show) }.
 *
 * Returns:
 *   object: the credential.
 */
export function keepCustom(credential, from) {
  resolved.set(credential, from);
  return credential;
}

/**
 * Refuses what two custom credentials of a job both set, each to a value of its own : one would
 * silently take the other's place, and the playbook log in with the wrong one.
 *
 * Args:
 *   seen (Map): what was set so far : its name -> { by (the credential), value }.
 *   what (string): what it is, for the message.
 *   key (string): its name.
 *   by (string): the credential that sets it.
 *   value (any): its value.
 *
 * Raises:
 *   Errors.ConflictError: another credential sets it to another value.
 */
function assertNoClash(seen, what, key, by, value) {
  const before = seen.get(key);
  if (before && before.by !== by && JSON.stringify(before.value) !== JSON.stringify(value)) {
    throw new Errors.ConflictError(`the credentials '${before.by}' and '${by}' both set the ${what} '${key}': use one of them in the job, or give their types different names`);
  }
  seen.set(key, { by, value });
}

/**
 * Adds to a resolved map the extra vars its custom credentials inject, and keeps the rest of what
 * they give beside it (injectionOf). A key of the map wins over an extra var of the same name ; two
 * credentials giving the same extra var or environment variable another value are refused.
 *
 * Args:
 *   credentials (object): the map (changed in place).
 *   opts (object): { lenient: true } to refuse nothing (only to mask the output of a job that runs).
 *
 * Returns:
 *   object: the map.
 *
 * Raises:
 *   Errors.ConflictError: two of them clash.
 */
export function injectInto(credentials, { lenient = false } = {}) {
  const custom = Object.values(credentials).filter((c) => resolved.has(c)).map((c) => resolved.get(c));
  if (!custom.length) return credentials;
  const own = new Set(Object.keys(credentials));
  const inject = { vars: {}, env: {}, files: [] };
  const secrets = [];
  const [vars, env] = [new Map(), new Map()];
  custom.forEach((c, i) => {
    const gives = injectionsOf(c.type, c.values, String(i));
    // step 1 : nothing another credential of the job sets to something else
    if (!lenient) {
      for (const [k, v] of [...Object.entries(gives.extraVars), ...Object.entries(gives.inject.vars)]) {
        if (!own.has(k)) assertNoClash(vars, "extra var", k, c.name, v);
      }
      for (const [k, v] of Object.entries(gives.inject.env)) assertNoClash(env, "environment variable", k, c.name, v);
    }
    // step 2 : its extra vars, those naming a file finished by the runner
    for (const [k, v] of Object.entries(gives.extraVars)) {
      if (own.has(k)) continue;
      credentials[k] = v;
      delete inject.vars[k];
    }
    for (const [k, v] of Object.entries(gives.inject.vars)) {
      if (own.has(k)) continue;
      inject.vars[k] = v;
      delete credentials[k];
    }
    // step 3 : the runner's own to give, and what the output must not show
    Object.assign(inject.env, gives.inject.env);
    inject.files.push(...gives.inject.files);
    secrets.push(...c.secrets);
  });
  const some = Object.keys(inject.vars).length || Object.keys(inject.env).length || inject.files.length;
  maps.set(credentials, { secrets, inject: some ? inject : null });
  return credentials;
}

/**
 * What the custom credentials of a map give a job besides their values.
 *
 * Args:
 *   credentials (object): the map, as resolveCredentialMap gave it.
 *
 * Returns:
 *   object: { secrets: string[] (what the job's output must not show), inject: { vars, env, files } |
 *     null (what only a runner of AnsibleForms gives, none : null) }.
 */
export function injectionOf(credentials) {
  return (credentials && maps.get(credentials)) || { secrets: [], inject: null };
}

export default { keepCustom, injectInto, injectionOf };
