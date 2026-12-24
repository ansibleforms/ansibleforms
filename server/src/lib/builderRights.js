/******************************************************************/
/*                                                                */
/*  What a user with Manage builders (manageBuilders) may do      */
/*  without the admin role (Connections > Builders) : add,        */
/*  change, approve, reject and delete the builders, and make the */
/*  credential of type rte a new one signs in with. A builder is  */
/*  a runner of type builder in the same table, so what is asked  */
/*  is weighed on the stored row, never on what the request says  */
/*  it is ; every other runner stays an admin's, as it receives   */
/*  the secrets of the jobs it runs.                              */
/*                                                                */
/******************************************************************/
import Errors from "./errors.js";
import i18n from "./i18n.js";
import { isAdminRequest } from "./adminGrants.js";
import { isMasked } from "./secretMask.js";

// what they may set on a builder : its page's fields
const BUILDER_FIELDS = Object.freeze(["name", "description", "credential", "rte_max_jobs", "enabled"]);
// what the credential a builder signs in with is made of : a token, no address nor secret store
const TOKEN_FIELDS = Object.freeze(["name", "description", "credential_type", "password", "enabled"]);

/**
 * Whether a request's user may manage the builders : an admin, or one a role gives Manage builders.
 *
 * Args:
 *   req (object): the request.
 *
 * Returns:
 *   boolean: true when they may.
 */
export function managesBuilders(req) {
  return isAdminRequest(req) || !!req?.user?.user?.options?.manageBuilders;
}

/**
 * A field's value as text, to compare two : nothing, off and an empty one are the same.
 *
 * Args:
 *   value (any): the value.
 *
 * Returns:
 *   string: its text, "" for nothing or off.
 */
function textOf(value) {
  if (value === undefined || value === null || value === false || value === 0 || value === "0" || value === "false") return "";
  if (value === true) return "1";
  return typeof value === "object" ? JSON.stringify(value) : String(value).trim();
}

/**
 * The first field of a request that sets something it may not : one sent empty, masked or as it is
 * stored changes nothing, and passes. An allowed one is a plain value : a list or an object would
 * read as one thing here and as another in the query that writes it.
 *
 * Args:
 *   body (object): the request's body.
 *   allowed (string[]): the fields it may set.
 *   stored (object): the values they may keep.
 *
 * Returns:
 *   string|undefined: the field's name, none when it sets nothing else.
 */
function forbiddenField(body, allowed, stored = {}) {
  return Object.keys(body || {}).find((key) => {
    const value = body[key];
    if (allowed.includes(key)) return value !== null && typeof value === "object";
    return !isMasked(value) && textOf(value) !== textOf(stored[key]);
  });
}

/**
 * Refuses a change of a runner to who may not make it : an admin changes any of them, a user with
 * Manage builders the builders, in what their page sets (its name, description, credential, builds
 * at once and Enabled). A builder of theirs always dials the controller, and never signs in with
 * the credential of another kind of runner : rejecting the builder deletes its credential, and one
 * joining again writes its token there.
 *
 * Args:
 *   req (object): the request.
 *   runner (object|null): the runner as stored ; null when it is being made (the body says what).
 *   body (object|null): what is written ; null when nothing is (approved, rejected, deleted).
 *   signedInBy (function): (credential, exceptId) => Promise<object[]>, the other runners a
 *     credential signs in ({ name, type } : Runner.signedInBy).
 *
 * Returns:
 *   Promise<void>: settles when the change is allowed.
 *
 * Raises:
 *   Errors.AccessDeniedError: the user may not make this change.
 */
export async function assertMayChangeRunner(req, runner, body, signedInBy) {
  if (isAdminRequest(req)) return;
  // step 1 : what it is - the stored row's type, whatever the body says
  const isBuilder = (runner ? runner.type : body?.type) === "builder";
  if (!isBuilder) throw new Errors.AccessDeniedError(i18n.t(req, "resources.runnerAdminOnly"));
  if (!managesBuilders(req)) throw new Errors.AccessDeniedError(i18n.t(req, "resources.builderManagersOnly"));
  if (!body) return;
  // step 2 : what is set - a new one is a builder that dials the controller, nothing else
  const field = forbiddenField(body, BUILDER_FIELDS, runner || { type: "builder", rte_mode: "outbound" });
  if (field) throw new Errors.AccessDeniedError(i18n.t(req, "resources.builderFieldAdminOnly", { field }));
  // step 3 : the credential named, when it is not the one it has
  // (as sent, untrimmed : the query that stores it compares it the same way)
  const credential = body.credential;
  if (!credential || credential === runner?.credential) return;
  const others = await signedInBy(credential, runner?.id || 0);
  if (others.some((r) => r.type !== "builder")) {
    throw new Errors.AccessDeniedError(i18n.t(req, "resources.builderCredentialAdminOnly", { credential }));
  }
}

/**
 * Whether a new credential is one a user with Manage builders may make : of type rte, holding the
 * token a builder signs in with and nothing that sends a secret elsewhere (no address, no secret
 * store).
 *
 * Args:
 *   req (object): the request ; its body is the credential.
 *
 * Returns:
 *   boolean: true when it is.
 */
export function mayMakeBuilderCredential(req) {
  return managesBuilders(req) && req?.body?.credential_type === "rte" && !forbiddenField(req.body, TOKEN_FIELDS);
}

export default { managesBuilders, assertMayChangeRunner, mayMakeBuilderCredential };
