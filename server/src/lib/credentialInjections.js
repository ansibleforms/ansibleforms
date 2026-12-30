/******************************************************************/
/*                                                                */
/*  What the custom credentials of a job give it, kept beside the */
/*  resolved credentials and never in them, so that neither       */
/*  reaches a playbook as a variable : by the object itself, one  */
/*  credential's (its type and values) or a whole resolved map's  */
/*  (models/credential.model.v2.js resolveCredentialMap).         */
/*                                                                */
/******************************************************************/
import { injectionsOf } from "./credentialTypeDefs.js";

// a resolved custom credential -> { type, values, secrets }
const resolved = new WeakMap();
// a resolved map of credentials -> { secrets, inject }
const maps = new WeakMap();

/**
 * Keeps what a resolved custom credential was made from.
 *
 * Args:
 *   credential (object): the credential, as resolveCredential gives it.
 *   from (object): { type (its definition), values (every field's), secrets (string[] : the values
 *     its job's output must not show) }.
 *
 * Returns:
 *   object: the credential.
 */
export function keepCustom(credential, from) {
  resolved.set(credential, from);
  return credential;
}

/**
 * Adds to a resolved map the extra vars its custom credentials inject, and keeps the rest of what
 * they give beside it (injectionOf). Of two giving the same name, the last one wins ; a key of the
 * map wins over both.
 *
 * Args:
 *   credentials (object): the map (changed in place).
 *
 * Returns:
 *   object: the map.
 */
export function injectInto(credentials) {
  const custom = Object.values(credentials).filter((c) => resolved.has(c)).map((c) => resolved.get(c));
  if (!custom.length) return credentials;
  const own = new Set(Object.keys(credentials));
  const inject = { vars: {}, env: {}, files: [] };
  const secrets = [];
  custom.forEach((c, i) => {
    const gives = injectionsOf(c.type, c.values, String(i));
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
