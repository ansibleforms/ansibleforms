/******************************************************************/
/*                                                                */
/*  What a playbook job needs that is secret, resolved by the     */
/*  app before it hands the job to an RTE (runners/rte.js) : the  */
/*  credential map, the ansible login (__ansibleCredentials__)    */
/*  and the vault password (__vaultCredentials__). The RTE gets   */
/*  them sealed (lib/sealedSecrets.js).                           */
/*                                                                */
/******************************************************************/
import logger from "./logger.js";
import Credential from "../models/credential.model.v2.js";
import { INJECTORS_CAPABILITY } from "../rte/injectors.js";
import { injectionOf } from "./credentialInjections.js";

/**
 * Resolves a job's secrets from its extravars and credential map.
 *
 * Args:
 *   extravars (object): the job's extravars.
 *   creds (object): the job's credential map (jobs.credentials).
 *   opts (object): { lenient: true } to only mask the output of a job that runs already : nothing
 *     its custom credentials lack or clash on stops it.
 *
 * Returns:
 *   Promise<object>: {
 *     credentials: the resolved credential map (extravars.__credentials__ wins),
 *     ansible: { user, password, privateKey?, passphrase? } | { error } | null (an SSH
 *       credential's private key and its passphrase when it has them),
 *     vault: { password } | { error } | null,
 *     mask: the secret values of its custom credentials, whose names say nothing, when it has any,
 *     inject: { vars, env, files }, when a custom credential's type gives the job environment
 *       variables or files (lib/credentialTypeDefs.js) : the runner's to make (rte/injectors.js),
 *   } ; an error is the reason a credential could not be read, for the job's output.
 *
 * Raises:
 *   Error: a custom credential cannot be used, or two of them clash.
 */
export async function resolveJobSecrets(extravars = {}, creds = {}, opts = {}) {
  // credentials passed through extravars have precedence over the others
  const credentials = await Credential.resolveCredentialMap(extravars.__credentials__ || creds || {}, undefined, opts);
  let ansible = null;
  if (extravars.__ansibleCredentials__) {
    try {
      const c = await Credential.resolveCredential(extravars.__ansibleCredentials__);
      ansible = { user: c.user, password: c.password };
      // an SSH credential's private key, and its passphrase : the RTE writes the key to a
      // private file, or loads it into an ssh-agent of the job's own (rte/sshKey.js)
      if (c.private_key) ansible.privateKey = c.private_key;
      if (c.private_key && c.private_key_passphrase) ansible.passphrase = c.private_key_passphrase;
    } catch (err) {
      logger.error("Failed to get ansible credentials: ", err);
      ansible = { error: err.message || String(err) };
    }
  }
  let vault = null;
  if (extravars.__vaultCredentials__) {
    try {
      const c = await Credential.resolveCredential(extravars.__vaultCredentials__);
      vault = { password: c.password };
    } catch (err) {
      logger.error("Failed to get vault credentials: ", err);
      vault = { error: err.message || String(err) };
    }
  }
  const { secrets: mask, inject } = injectionOf(credentials);
  return { credentials, ansible, vault, ...(mask.length ? { mask } : {}), ...(inject ? { inject } : {}) };
}

/**
 * Refuses a job whose custom credentials give it environment variables or files on a runner too old
 * to make them : its playbook would run without them, and fail for no reason it could say.
 *
 * Args:
 *   secrets (object): what resolveJobSecrets returned.
 *   capabilities (string[]): what the runner says it can do.
 *   runner (string): its name, for the message.
 *
 * Raises:
 *   Error: the runner cannot give them.
 */
export function assertInjects(secrets, capabilities, runner) {
  if (!secrets?.inject || (Array.isArray(capabilities) && capabilities.includes(INJECTORS_CAPABILITY))) return;
  throw new Error(`a credential of the job gives it environment variables or files, which runner '${runner}' cannot do yet: update the runner, or have its credential type give extra vars only`);
}

/**
 * What to say in the output of a job run by another tool (AWX, Semaphore, Rundeck, Jenkins), which
 * gets the credentials' extra vars only.
 *
 * Args:
 *   credentials (object): the resolved credential map.
 *
 * Returns:
 *   string: the line ; '' when nothing is left out.
 */
export function notInjectedLine(credentials) {
  return injectionOf(credentials).inject
    ? "[WARNING]: a credential of this job gives environment variables or files, which only an AnsibleForms runner does: they are left out"
    : "";
}

/**
 * A job's secrets with its opened password fields among the credentials, for the runner that gets
 * them sealed : it merges the credentials over the extravars, so what it reads there replaces the
 * value the extravars hold encrypted. A credential of the same name wins, as it always did.
 *
 * Args:
 *   secrets (object): what resolveJobSecrets returned.
 *   passwords (object): top-level key -> its opened value (lib/jobPasswords.js openPasswords).
 *
 * Returns:
 *   object: the secrets to seal.
 */
export function withPasswords(secrets, passwords) {
  return { ...secrets, credentials: { ...passwords, ...secrets.credentials } };
}

export default { resolveJobSecrets, withPasswords, assertInjects, notInjectedLine };
