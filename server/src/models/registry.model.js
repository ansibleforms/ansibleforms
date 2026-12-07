// Connections > Registries : the container registries the EE images are pushed to and pulled
// from. An execution environment definition names one (registry: { name, path, tag },
// lib/rteImages.js) ; a builder pushes its image there (lib/rteBuilds.js) and a runner pulls it
// from there (runners/rteHub.js jobImageOf). A registry is a name of its own, what it is, its
// address (a host, its port and path : registry.example.com, ghcr.io/myorg), whether its TLS
// certificate is checked, and the credential of type registry it logs in with (a user and a
// password or token, models/credential.model.v2.js) ; none : a public registry, used anonymously.
// A registry holds no secret : its login is its credential's.
import https from "https";
import CrudModel from "./crud.model.js";
import Errors from "../lib/errors.js";
import Credential from "./credential.model.v2.js";
import { assertEnabled } from "../lib/enabledRecords.js";

// ===========================================================================
// ITS ADDRESS
// ===========================================================================

// a host : DNS labels (or an IPv4 address, digits being labels too), case not minded
const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
// a path in it : lower case parts, as a registry's repositories are
const PATH_PART = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

// how long Test connection waits for each answer of the registry
export const CHECK_TIMEOUT_MS = 10000;

/**
 * A registry's address in its canonical shape : its host, its port and its path, without a
 * scheme (an https:// typed is taken off ; a registry is always reached over https) and without
 * trailing slashes.
 *
 * Args:
 *   value (string): the address as typed (https://ghcr.io/myorg/, registry.example.com:5000).
 *
 * Returns:
 *   string: the address (ghcr.io/myorg, registry.example.com:5000).
 *
 * Raises:
 *   BadRequestError: no address, another scheme than https, or no host[:port][/path].
 */
export function normalizeUrl(value) {
  const typed = String(value ?? "").trim();
  if (!typed) throw new Errors.BadRequestError("A registry needs its address (url): its host, e.g. registry.example.com");
  // Step 1 : the scheme, https only, taken off
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(typed);
  if (scheme && scheme[1].toLowerCase() !== "https") {
    throw new Errors.BadRequestError(`A registry is reached over https: '${typed}' is no registry address`);
  }
  // its trailing slashes taken off, without a regular expression (a long run of them stays fast)
  let address = typed.slice(scheme ? scheme[0].length : 0);
  let end = address.length;
  while (end > 0 && address[end - 1] === "/") end--;
  address = address.slice(0, end);
  // Step 2 : its host and port, then the parts of its path
  const [hostPort, ...parts] = address.split("/");
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(hostPort);
  const port = m?.[2] ? Number(m[2]) : null;
  if (!m || !HOST.test(m[1]) || (port !== null && (port < 1 || port > 65535)) || !parts.every((p) => PATH_PART.test(p))) {
    throw new Errors.BadRequestError(`'${typed}' is no registry address: a host, its port and its path if any (registry.example.com, ghcr.io/myorg)`);
  }
  return address;
}

/**
 * A registry's host and port, without its path : where its v2 API answers (https://<host>/v2/).
 *
 * Args:
 *   url (string): its address (ghcr.io/myorg).
 *
 * Returns:
 *   string: its host and port (ghcr.io).
 */
export const hostOf = (url) => String(url || "").replace(/^[a-z]+:\/\//i, "").split("/")[0];

// ===========================================================================
// TEST CONNECTION : ITS V2 API
// ===========================================================================

/**
 * One GET, answered with its status, its headers and its body (a text) ; an answer that does not
 * come in time is an error.
 *
 * Args:
 *   url (string): the address.
 *   options (object): { headers, tlsVerify (its certificate checked), timeout (ms) }.
 *
 * Returns:
 *   Promise<object>: { status, headers, body }.
 *
 * Raises:
 *   Error: the registry cannot be reached, its certificate is refused, or it is too slow.
 */
function get(url, { headers = {}, tlsVerify = true, timeout = CHECK_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: "GET", headers, rejectUnauthorized: !!tlsVerify, timeout }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        // a token answer is small : more than this is not read
        size += c.length;
        if (size <= 1024 * 1024) chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error(`no answer within ${Math.round(timeout / 1000)} seconds`)));
    req.on("error", reject);
    req.end();
  });
}

/**
 * The parameters of a Bearer challenge (WWW-Authenticate: Bearer realm="...",service="...").
 *
 * Args:
 *   header (string): the header.
 *
 * Returns:
 *   object|null: { realm, service, scope } ; null for another scheme (Basic).
 */
export function bearerChallenge(header) {
  const text = String(header || "").trim();
  if (!/^bearer\s/i.test(text)) return null;
  const params = {};
  for (const m of text.slice(6).matchAll(/([a-z_]+)\s*=\s*(?:"([^"]*)"|([^,\s]*))/gi)) params[m[1].toLowerCase()] = m[2] ?? m[3];
  return params.realm ? params : null;
}

/**
 * Tests a registry's v2 API with a login : GET https://<host>/v2/, with the login as basic
 * authentication ; a registry answering 401 with a Bearer challenge is asked a token at its realm
 * (with the login), then /v2/ again with it. Without a login (a public registry), the registry
 * answering its v2 API is enough : /v2/ itself, or a token its realm gives anonymously.
 *
 * Args:
 *   options (object): { url (the registry's address), user, password ('' : none), tlsVerify,
 *     timeout (ms, each answer), base (https://<host> : another one in the tests only) }.
 *
 * Returns:
 *   Promise<void>: settles when the registry accepts the login.
 *
 * Raises:
 *   Error: the registry cannot be reached, is no registry, or refuses the login.
 */
export async function probeRegistry({ url, user = "", password = "", tlsVerify = true, timeout = CHECK_TIMEOUT_MS, base } = {}) {
  const root = base || `https://${hostOf(url)}`;
  const hasLogin = !!(user || password);
  const basic = hasLogin ? { Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}` } : {};
  const opts = { tlsVerify, timeout };
  // Step 1 : its v2 API, with the login
  const first = await get(`${root}/v2/`, { ...opts, headers: basic });
  if (first.status === 200) return;
  if (first.status !== 401) throw new Error(`the registry answered ${first.status} at ${root}/v2/: is it a container registry?`);
  // Step 2 : a token, when it asks for one
  const challenge = bearerChallenge(first.headers["www-authenticate"]);
  if (!challenge) throw new Error(hasLogin ? "the registry refused the login" : "the registry needs a login: choose its credential");
  const tokenUrl = new URL(challenge.realm);
  if (challenge.service) tokenUrl.searchParams.set("service", challenge.service);
  if (challenge.scope) tokenUrl.searchParams.set("scope", challenge.scope);
  const tokenAnswer = await get(tokenUrl.toString(), { ...opts, headers: basic });
  if (tokenAnswer.status === 401 || tokenAnswer.status === 403) {
    throw new Error(hasLogin ? "the registry refused the login" : "the registry needs a login: choose its credential");
  }
  if (tokenAnswer.status !== 200) throw new Error(`the registry's token service answered ${tokenAnswer.status}`);
  let token;
  try {
    const parsed = JSON.parse(tokenAnswer.body);
    token = parsed.token || parsed.access_token || "";
  } catch {
    token = "";
  }
  if (!token) throw new Error("the registry's token service gave no token");
  // a public registry : a token given anonymously says it answers
  if (!hasLogin) return;
  // Step 3 : its v2 API again, with the token
  const second = await get(`${root}/v2/`, { ...opts, headers: { Authorization: `Bearer ${token}` } });
  if (second.status !== 200) throw new Error("the registry refused the login");
}

// ===========================================================================
// THE MODEL
// ===========================================================================

class Registry extends CrudModel {
  static modelName = "registry";

  /**
   * Checks and shapes what a write gives : its address in its canonical shape (normalizeUrl), its
   * credential one of type registry or none. A field not sent is left as it is.
   *
   * Args:
   *   data (object): the fields written.
   *   creating (boolean): a create (its address is required).
   *
   * Returns:
   *   Promise<object>: the record.
   *
   * Raises:
   *   BadRequestError: no address or one that is not valid ; no credential of that name, or one
   *     of another type.
   */
  static async assertUsable(data, creating = false) {
    // Step 1 : its address
    if (creating || data.url !== undefined) data.url = normalizeUrl(data.url);
    // Step 2 : its credential, none for a public registry
    if (data.credential !== undefined) {
      const name = String(data.credential ?? "").trim();
      if (!name) {
        data.credential = null;
      } else {
        const credential = await Credential.findRowByName(name);
        if (!credential) throw new Errors.BadRequestError(`No credential named '${name}'`);
        if (credential.credential_type !== "registry") {
          throw new Errors.BadRequestError(
            `A registry logs in with a credential of type registry: '${name}' is ${credential.credential_type || "not one"}`,
          );
        }
        data.credential = name;
      }
    }
    // Step 3 : its TLS check, on unless it is turned off
    if (data.tls_verify !== undefined) data.tls_verify = !(data.tls_verify === false || data.tls_verify === 0 || data.tls_verify === "0" || data.tls_verify === "false");
    return data;
  }

  /**
   * The execution environment definitions that name a registry (registry: name), as the Designer
   * lists them (lib/rteImages.js listImages) : what a delete would leave pushing to nothing. One
   * that is not valid is read as it is written.
   *
   * Args:
   *   name (string): the registry's name.
   *
   * Returns:
   *   Promise<object[]>: { name, repository, file } of each.
   */
  static async usedBy(name) {
    if (!name) return [];
    // read when needed : the EE images read the repositories, which read the models back
    const { listImages } = await import("../lib/rteImages.js");
    const images = await listImages();
    return images
      .filter((i) => String(i.image?.registry?.name ?? "").trim() === name)
      .map((i) => ({ name: i.name, repository: i.repository, file: i.file }));
  }

  /**
   * How many execution environment definitions name each registry : the list's Used by column.
   *
   * Returns:
   *   Promise<Map<string, number>>: the count of each registry name named at least once.
   */
  static async usageCounts() {
    const { listImages } = await import("../lib/rteImages.js");
    const counts = new Map();
    for (const i of await listImages()) {
      const name = String(i.image?.registry?.name ?? "").trim();
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
    return counts;
  }

  /**
   * What a builder pushes with and a runner pulls with, from the registry of that name : its
   * address and its credential's login, resolved (its password read from its secret store when
   * it has one). A registry without a credential is used anonymously : no user nor password.
   *
   * Args:
   *   name (string): the registry's name.
   *
   * Returns:
   *   Promise<object>: { name, url, tls_verify, user, password }.
   *
   * Raises:
   *   BadRequestError: no registry of that name.
   */
  static async loginOf(name) {
    const registry = name ? await super.findByName(this.modelName, String(name)) : null;
    if (!registry) throw new Errors.BadRequestError(`There is no registry named '${name}': add it under Connections > Registries`);
    // one turned off is neither built to, pulled from nor tested : said, never another one taken
    assertEnabled("registry", registry);
    let user = "";
    let password = "";
    if (registry.credential) {
      const login = await Credential.resolveCredential(Credential.exactPattern(registry.credential));
      user = login?.user || "";
      password = login?.password || "";
    }
    return { name: registry.name, url: registry.url, tls_verify: registry.tls_verify === null || registry.tls_verify === undefined ? 1 : Number(registry.tls_verify) ? 1 : 0, user, password };
  }

  /**
   * Test connection : the registry's v2 API with its credential's login (probeRegistry).
   *
   * Args:
   *   name (string): the registry's name.
   *
   * Returns:
   *   Promise<void>: settles when the registry accepts the login.
   *
   * Raises:
   *   BadRequestError: no such registry, or the test failed (what the registry said).
   */
  static async check(name) {
    const login = await this.loginOf(name);
    try {
      await probeRegistry({ url: login.url, user: login.user, password: login.password, tlsVerify: !!login.tls_verify });
    } catch (err) {
      throw new Errors.BadRequestError(`Registry '${login.name}' (${login.url}): ${err.message}`, { cause: err });
    }
  }

  // opts carries { fromSeed:true } for the declarative config seed only : its credentials are
  // applied before its registries, so the credential is checked for the seed too
  static async create(data, opts = {}) {
    await this.assertUsable(data, true);
    return super.create(this.modelName, data, opts);
  }

  static async update(data, id, opts = {}) {
    await this.assertUsable(data);
    return super.update(this.modelName, data, id, opts);
  }

  /**
   * Deletes a registry, refused while an execution environment definition names it.
   *
   * Args:
   *   id (number): the registry's id.
   *   opts (object): as CrudModel.delete takes them.
   *
   * Returns:
   *   Promise<any>: as CrudModel.delete answers.
   *
   * Raises:
   *   ConflictError: an execution environment names it.
   */
  static async delete(id, opts = {}) {
    const row = await super.findById(this.modelName, id).catch(() => null);
    if (row) {
      const users = await this.usedBy(row.name).catch(() => []);
      if (users.length) {
        throw new Errors.ConflictError(
          `Registry '${row.name}' is used by the execution environment${users.length > 1 ? "s" : ""} ${users.map((u) => `'${u.name}'`).join(", ")}: name another registry there first`,
        );
      }
    }
    return super.delete(this.modelName, id, opts);
  }

  static async findAll() {
    return super.findAll(this.modelName);
  }

  static async findById(id) {
    return super.findById(this.modelName, id);
  }

  static async findByName(name) {
    return super.findByName(this.modelName, name);
  }
}

export default Registry;
