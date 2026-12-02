'use strict';
// External bearer tokens on the API (#1619) : a token signed by an identity provider the admin
// trusts (Settings > Access > SSO, an SSO provider of type JWT Authentication), accepted as the
// user it names, without a sign-in to AnsibleForms first. The standard OIDC resource server
// pattern : a headless integration (an MCP server, a portal, a pipeline) that signed its own
// user in through the provider passes that user's token through, and every action is the user's
// own - audited under their name, limited by their roles.
//
// How a token is checked :
//
//   1. its header names an asymmetric algorithm (RS*, PS*, ES*) : AnsibleForms' own tokens are
//      HS256 (signed with authConfig.secret), so one of them - expired, revoked or forged - is
//      never tried here, and a token signed with a shared secret (HS*) or with none is refused
//   2. its unverified payload names an issuer (iss) : only to pick the providers to try, the
//      enabled JWT providers whose issuer it is ; a token naming AnsibleForms' issuer is ours
//   3. the provider's signing keys : its OIDC discovery document (<issuer>/.well-known/
//      openid-configuration) gives the jwks_uri, read with jose's createRemoteJWKSet (it caches
//      the keys and reads them again for a key id it does not know : a key rotation)
//   4. jwtVerify : the signature with those keys, the issuer, the audience, the expiry (a small
//      clock tolerance), the algorithm among the asymmetric ones
//   5. the user : its username from the provider's username claim, its groups from its groups
//      claim through the provider's group filter, prefixed oidc/ as an OIDC sign-in's, its roles
//      and options as an OIDC sign-in resolves them ; refused when the configuration forbids its
//      login (allowLogin: false) or an admin blocked it (Settings > Users)
//
// The providers, their discovery and the resolved users are cached : the providers for a minute
// (another app node sees a change within it), the discovery for an hour, a user for 30 seconds (a
// block or a change of roles reaches its next request within it). A change of the SSO providers
// on this node forgets them all at once (resetExternalJwt, controllers/v2/oauth2.controller.js).
//
// Nothing here logs a token : only the provider's name, the reason and, once verified, the user.
import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import authConfig from '../../config/auth.config.js';
import logger from './logger.js';
import helpers from './common.js';
import { filterGroups } from './entraGraph.js';
import { claimsDisplayName } from './displayName.js';

// ─── constants ────────────────────────────────────────────────────────────────

// the provider type of an SSO provider whose tokens the API accepts (oauth2_providers.provider)
export const JWT_PROVIDER = 'jwt';

// the user type of a user signed in with an external token : an OIDC user's, so the roles that
// name oidc/<group> or oidc/<user>, the user's record (Settings > Users) and its block are the same
export const JWT_USER_TYPE = 'oidc';

// the algorithms accepted : asymmetric only. Never HS* (a shared secret : anyone who knows it, or
// the provider's public key misused as one, could sign) and never none.
export const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512'];

// the clock difference tolerated on exp, nbf and iat, in seconds
export const CLOCK_TOLERANCE_S = 30;

// the username claim when the provider names none
export const DEFAULT_USERNAME_CLAIM = 'email';

const PROVIDERS_TTL_MS = 60 * 1000; // the enabled providers, read again after a minute
const DISCOVERY_TTL_MS = 60 * 60 * 1000; // a provider's discovery, read again after an hour
const DISCOVERY_RETRY_MS = 30 * 1000; // a discovery that failed, tried again after 30 seconds
const USERS_TTL_MS = 30 * 1000; // a resolved user, resolved again after 30 seconds
const MAX_USERS = 1000; // the resolved users kept at most, the oldest dropped first
const FETCH_TIMEOUT_MS = 5000; // the discovery document and the keys, each
const MAX_USERNAME = 250; // the longest username kept (the directory_users column)

// ─── caches ───────────────────────────────────────────────────────────────────
let providersCache = null; // { at, list }
const discoveries = new Map(); // "<id>|<issuer>" -> { at, jwks } or { at, failed: true }
const users = new Map(); // "<id>\n<username>\n<groups>" -> { at, user|null }

/**
 * Forgets the providers, their keys and the resolved users : the next token reads them again.
 * Called when an SSO provider is added, changed or deleted, and by the tests.
 */
export function resetExternalJwt() {
  providersCache = null;
  discoveries.clear();
  users.clear();
}

// ─── urls ─────────────────────────────────────────────────────────────────────

/**
 * Whether a host name is this machine (a loopback address) : the only one plain http is allowed
 * for, a provider on the same host or a test issuer.
 *
 * Args:
 *   hostname (string): the URL's hostname.
 *
 * Returns:
 *   boolean: true for localhost, 127.x.x.x and ::1.
 */
export function isLoopback(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host === 'localhost' || host === '[::1]' || host === '::1') return true;
  const parts = host.split('.');
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) < 256);
}

/**
 * Checks a URL the app fetches for a provider (its issuer, its jwks_uri) : https, or plain http to
 * this machine only ; no user and password in it, no query or fragment. The issuer is set by an
 * admin, the jwks_uri by the issuer's discovery document : neither may send the server to a plain
 * http address elsewhere (the keys must not be read where they can be changed on the way).
 *
 * Args:
 *   value (string): the URL.
 *   what (string): what it is, for the error ('issuer', 'jwks_uri').
 *
 * Returns:
 *   URL: the parsed URL.
 *
 * Raises:
 *   Error: when it is not a URL, or not one allowed.
 */
export function checkProviderUrl(value, what = 'issuer') {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    throw new Error(`The ${what} is not a URL`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new Error(`The ${what} must be an https URL (plain http only to localhost)`);
  }
  if (url.username || url.password) throw new Error(`The ${what} must not hold a user or a password`);
  if (url.search || url.hash) throw new Error(`The ${what} must not hold a query or a fragment`);
  return url;
}

/**
 * An issuer as compared : without spaces around it and without the slash it may end with (one
 * provider writes it, another does not : https://idp/ and https://idp are the same issuer).
 *
 * Args:
 *   issuer (any): the issuer.
 *
 * Returns:
 *   string: the issuer compared, '' for none.
 */
export function normalizeIssuer(issuer) {
  const text = typeof issuer === 'string' ? issuer.trim() : '';
  return text.endsWith('/') ? text.slice(0, -1) : text;
}

/**
 * The audiences of a provider : its Audience field, one or more separated by commas ; a token's
 * aud must hold one of them.
 *
 * Args:
 *   audience (any): the field.
 *
 * Returns:
 *   string[]: the audiences, none when the field is empty.
 */
export function audiencesOf(audience) {
  return String(audience ?? '')
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);
}

// ─── the token ────────────────────────────────────────────────────────────────

/**
 * What a token says before it is verified, when it may be an external one : its algorithm is an
 * asymmetric one and it names an issuer that is not AnsibleForms'. Read only to choose the
 * providers to verify it with ; nothing in it is trusted before jwtVerify.
 *
 * Args:
 *   token (string): the bearer token.
 *
 * Returns:
 *   object|null: { alg, iss } ; null for a token that is not one (AnsibleForms' own, HS*, none, a
 *     token that cannot be read).
 */
export function externalCandidate(token) {
  try {
    if (typeof token !== 'string' || !token) return null;
    const { alg } = decodeProtectedHeader(token);
    // step 1 : an asymmetric algorithm only ; our tokens (HS256) never come further
    if (!ALGORITHMS.includes(alg)) return null;
    // step 2 : an issuer, and not ours
    const { iss } = decodeJwt(token);
    if (typeof iss !== 'string' || !iss.trim()) return null;
    if (normalizeIssuer(iss) === normalizeIssuer(authConfig.jwtIssuer)) return null;
    return { alg, iss };
  } catch {
    return null;
  }
}

/**
 * A claim of a verified token : by its name, or by a dotted path into an object claim
 * (realm_access.roles, Keycloak's realm roles). Only the claims' own properties are read.
 *
 * Args:
 *   payload (object): the verified payload.
 *   name (string): the claim, e.g. email, groups, realm_access.roles.
 *
 * Returns:
 *   any: its value, undefined when it is not there.
 */
export function claimOf(payload, name) {
  const path = String(name || '').trim();
  if (!path) return undefined;
  // the whole name first : a claim may have dots in its name (a URL-named claim)
  if (payload && Object.hasOwn(payload, path)) return payload[path];
  let value = payload;
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

/**
 * The user a verified token names : its username (the provider's username claim, a non-empty
 * string), its groups (the groups claim, a list or one, through the group filter, prefixed oidc/),
 * its name for the header.
 *
 * Args:
 *   payload (object): the verified payload.
 *   provider (object): the provider, { username_claim, groups_claim, groupfilter }.
 *
 * Returns:
 *   object|null: { username, type, groups, displayName? } ; null when the token has no username.
 */
export function userFromClaims(payload, provider) {
  // step 1 : the username, a string ; a number, a list or an empty string is none
  const raw = claimOf(payload, provider.username_claim || DEFAULT_USERNAME_CLAIM);
  const username = typeof raw === 'string' ? raw.trim() : '';
  if (!username || username.length > MAX_USERNAME) return null;
  // step 2 : the groups, when the provider names their claim : a list of names, or one
  let groups = [];
  if (provider.groups_claim) {
    const claim = claimOf(payload, provider.groups_claim);
    const names = Array.isArray(claim) ? claim : typeof claim === 'string' ? [claim] : [];
    groups = filterGroups(names.filter((g) => typeof g === 'string' && g), provider.groupfilter);
  }
  const displayName = claimsDisplayName(payload);
  return {
    username,
    type: JWT_USER_TYPE,
    ...(displayName && { displayName }),
    // prefixed as an OIDC sign-in's : a role names them oidc/<group>
    groups: [...new Set(groups)].map((g) => `${JWT_USER_TYPE}/${g}`),
  };
}

// ─── the providers ────────────────────────────────────────────────────────────

/**
 * The enabled JWT providers, cached a minute.
 *
 * Returns:
 *   Promise<object[]>: the providers ; none when they cannot be read (logged).
 */
async function enabledProviders() {
  if (providersCache && Date.now() - providersCache.at < PROVIDERS_TTL_MS) return providersCache.list;
  let list;
  try {
    // loaded here : the strategy must load without the database (the routes' tests)
    const { default: OAuth2 } = await import('../models/oauth2.model.js');
    list = await OAuth2.enabledJwtProviders();
  } catch (err) {
    logger.error(`The JWT authentication providers could not be read: ${helpers.getError(err)}`);
    return [];
  }
  providersCache = { at: Date.now(), list };
  return list;
}

/**
 * Reads a provider's discovery document and makes its key set : the jwks_uri it gives, checked as
 * the issuer (https, or http to localhost), read by jose (createRemoteJWKSet caches the keys and
 * reads them again for an unknown key id, at most every 30 seconds).
 *
 * Args:
 *   issuer (string): the provider's issuer, as configured.
 *
 * Returns:
 *   Promise<Function>: the key set, for jwtVerify.
 *
 * Raises:
 *   Error: when the issuer is not allowed, the document cannot be read, or it is not the issuer's.
 */
async function discover(issuer) {
  const base = checkProviderUrl(issuer, 'issuer');
  // the path without its final slashes (a loop, not a regular expression : nothing to backtrack)
  let path = base.pathname;
  while (path.endsWith('/')) path = path.slice(0, -1);
  const url = new URL(`${path}/.well-known/openid-configuration`, base.origin);
  // no redirect followed : the address read is the one checked
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`its discovery document answered ${res.status}`);
  const doc = await res.json();
  // the document of this issuer (OpenID Connect Discovery 1.0, 4.3)
  if (normalizeIssuer(doc?.issuer) !== normalizeIssuer(issuer)) {
    throw new Error('its discovery document is of another issuer');
  }
  const jwksUri = checkProviderUrl(doc?.jwks_uri, 'jwks_uri');
  return createRemoteJWKSet(jwksUri, { timeoutDuration: FETCH_TIMEOUT_MS });
}

/**
 * A provider's key set, cached an hour ; a discovery that failed is tried again after 30 seconds
 * (a provider down does not get a request per api call).
 *
 * Args:
 *   provider (object): the provider, { id, name, issuer }.
 *
 * Returns:
 *   Promise<Function|null>: the key set ; null when its discovery failed (logged).
 */
async function keysOf(provider) {
  const key = `${provider.id}|${provider.issuer}`;
  const hit = discoveries.get(key);
  const ttl = hit?.failed ? DISCOVERY_RETRY_MS : DISCOVERY_TTL_MS;
  if (hit && Date.now() - hit.at < ttl) return hit.jwks || null;
  try {
    const jwks = await discover(provider.issuer);
    discoveries.set(key, { at: Date.now(), jwks });
    return jwks;
  } catch (err) {
    logger.warning(`JWT authentication provider '${provider.name}': its signing keys could not be found: ${err?.message || err}`);
    discoveries.set(key, { at: Date.now(), failed: true });
    return null;
  }
}

/**
 * Verifies a token with the enabled providers of its issuer, one after the other (several may
 * have the same issuer, each with its own audience).
 *
 * Args:
 *   token (string): the bearer token.
 *
 * Returns:
 *   Promise<object|null>: { payload, provider } for the first provider it is valid for ; null
 *     when it is valid for none (the reasons logged at debug).
 */
export async function verifyExternal(token) {
  // step 1 : a token that may be external, and its issuer (unverified, to choose the providers)
  const candidate = externalCandidate(token);
  if (!candidate) return null;
  const issuer = normalizeIssuer(candidate.iss);
  // step 2 : the enabled providers of that issuer, with an audience
  const providers = (await enabledProviders()).filter((p) => normalizeIssuer(p.issuer) === issuer);
  if (!providers.length) {
    logger.debug('External bearer token refused: no enabled JWT authentication provider has its issuer');
    return null;
  }
  for (const provider of providers) {
    const audience = audiencesOf(provider.audience);
    if (!audience.length) {
      logger.warning(`JWT authentication provider '${provider.name}' has no audience: its tokens are refused`);
      continue;
    }
    // step 3 : its keys
    const jwks = await keysOf(provider);
    if (!jwks) continue;
    // step 4 : the signature, the issuer (as the token writes it, equal to the provider's but
    // for a final slash), the audience, the expiry, the algorithm
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: candidate.iss,
        audience,
        algorithms: ALGORITHMS,
        clockTolerance: CLOCK_TOLERANCE_S,
        requiredClaims: ['exp'],
      });
      return { payload, provider };
    } catch (err) {
      logger.debug(`External bearer token refused by '${provider.name}': ${err?.code || 'ERR'} ${err?.message || err}`);
    }
  }
  return null;
}

// ─── the user ─────────────────────────────────────────────────────────────────

/**
 * The user of a verified token, as an OIDC sign-in makes it : its roles and options from its
 * groups (User.getRolesAndOptions), refused when the configuration forbids its login (allowLogin:
 * false) or an admin blocked it ; else recorded for its page in Settings > Users
 * (lib/signInGate.js). Cached 30 seconds by provider, username and groups.
 *
 * Args:
 *   payload (object): the verified payload.
 *   provider (object): the provider it was verified with.
 *
 * Returns:
 *   Promise<object|null>: the user, { username, type, groups, roles, options, displayName? } ;
 *     null when the token names no user, or the user may not sign in.
 */
export async function resolveUser(payload, provider) {
  // step 1 : who
  const claimed = userFromClaims(payload, provider);
  if (!claimed) {
    logger.debug(`External bearer token refused by '${provider.name}': no username in its '${provider.username_claim || DEFAULT_USERNAME_CLAIM}' claim`);
    return null;
  }
  // step 2 : resolved already within 30 seconds
  const key = `${provider.id}\n${claimed.username.toLowerCase()}\n${claimed.groups.join('\n')}`;
  const hit = users.get(key);
  if (hit && Date.now() - hit.at < USERS_TTL_MS) return hit.user ? { ...hit.user, groups: [...hit.user.groups] } : null;
  // step 3 : its roles and options, and whether it may sign in
  // loaded here : the strategy must load without the database
  const { default: User } = await import('../models/user.model.js');
  const { admitSignIn } = await import('./signInGate.js');
  const ro = await User.getRolesAndOptions(claimed.groups, claimed);
  const user = { ...claimed, roles: ro.roles || [], options: ro.options || {} };
  let admitted = true;
  if (user.options.allowLogin === false) {
    logger.warning(`External bearer token of ${user.type}/${user.username} refused: its login is disabled (allowLogin)`);
    admitted = false;
  } else if (!(await admitSignIn(user, { id: payload.sub, email: payload.email }))) {
    logger.warning(`External bearer token of ${user.type}/${user.username} refused: an admin blocked its sign-in`);
    admitted = false;
  }
  // step 4 : kept, bounded (the oldest first)
  users.delete(key);
  if (users.size >= MAX_USERS) users.delete(users.keys().next().value);
  users.set(key, { at: Date.now(), user: admitted ? user : null });
  return admitted ? { ...user, groups: [...user.groups] } : null;
}

/**
 * Authenticates a request's bearer token as an external one : verified (verifyExternal), its user
 * resolved (resolveUser).
 *
 * Args:
 *   token (string): the bearer token.
 *
 * Returns:
 *   Promise<object|null>: what the strategy puts on req.user, { user, access, api, external,
 *     provider } ; null when the token is not accepted.
 */
export async function authenticateExternal(token) {
  const verified = await verifyExternal(token);
  if (!verified) return null;
  const user = await resolveUser(verified.payload, verified.provider);
  if (!user) return null;
  logger.debug(`External bearer token accepted for ${user.type}/${user.username} through '${verified.provider.name}'`);
  return {
    user,
    access: true,
    // as an api token : no one to accept the disclaimer (Middleware.disclaimerGate), and no api
    // token of AnsibleForms is made from it (apiToken.controller.js)
    api: true,
    // a token of another issuer, and through which provider : the audit entries say so
    external: true,
    provider: verified.provider.name,
  };
}
