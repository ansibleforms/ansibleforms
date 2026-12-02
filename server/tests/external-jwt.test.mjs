// #1619 : the api accepts a bearer token signed by an external OIDC provider, an SSO provider of
// type JWT Authentication. A local test issuer (a generated RSA key pair, its discovery document
// and its keys served on 127.0.0.1) signs the tokens ; an express app authenticates them through
// the same chain as every api route (auth/auth_jwt.js API_STRATEGIES).
//
// What is checked : a valid token is the user it names, with the roles of its groups ; a token of
// another issuer, for another audience, expired, signed with a shared secret (HS256), with no
// signature (alg none), with a key the issuer does not publish, of a disabled provider, or
// without a username is refused (401) ; an expired AnsibleForms token is never tried against a
// provider ; a blocked user is refused.
import { describe, test, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import http from "node:http";
import jwt from "jsonwebtoken";
import { SignJWT, generateKeyPair, exportJWK } from "jose";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ─── a database in memory : the providers, the directory users ───────────────────────────────
const db = vi.hoisted(() => ({ providers: [], blocked: new Set(), recorded: [] }));
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/FROM AnsibleForms.`oauth2_providers` WHERE provider = \? AND enable = 1/.test(sql)) {
        return db.providers.filter((p) => p.provider === params[0] && p.enable);
      }
      if (/SELECT blocked FROM AnsibleForms.`directory_users`/.test(sql)) {
        return db.blocked.has(`${params[0]}/${params[1]}`) ? [{ blocked: 1 }] : [];
      }
      if (/INSERT INTO AnsibleForms.`directory_users`/.test(sql)) {
        db.recorded.push(`${params[0]}/${params[1]}`);
        return {};
      }
      return [];
    },
    tryDo: async () => [],
  },
}));
vi.mock("../src/lib/tokenRevocation.js", () => ({
  newSessionId: () => "sid",
  isRevoked: async () => false,
  revokeSession: async () => {},
  consumeOnce: async () => true,
}));
vi.mock("../src/models/audit.model.js", () => ({ default: { log: async () => {} } }));
// the roles : operators through an OIDC group
const roles = vi.hoisted(() => [{ name: "operators", groups: ["oidc/af-operators"] }]);
vi.mock("../src/models/form.model.js", () => ({
  default: { load: async (_roles, name) => (name ? { forms: [{ name }] } : { roles }) },
}));

const passport = (await import("passport")).default;
const express = (await import("express")).default;
const { API_STRATEGIES } = await import("../src/auth/auth_jwt.js");
const authConfig = (await import("../config/auth.config.js")).default;
const ext = await import("../src/lib/externalJwt.js");
const { default: OAuth2 } = await import("../src/models/oauth2.model.js");

// ─── the test issuer ──────────────────────────────────────────────────────────────────────────
let issuerServer;
let issuer;
let appServer;
let apiUrl;
let key; // the issuer's signing key (published)
let rogue; // a key it does not publish
const issuerHits = { count: 0 };
const AUDIENCE = "ansibleforms";

beforeAll(async () => {
  key = await generateKeyPair("RS256");
  rogue = await generateKeyPair("RS256");
  const publicJwk = { ...(await exportJWK(key.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  issuerServer = http.createServer((req, res) => {
    issuerHits.count++;
    res.setHeader("content-type", "application/json");
    if (req.url === "/realms/af/.well-known/openid-configuration") {
      return res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/protocol/openid-connect/certs` }));
    }
    if (req.url === "/realms/af/protocol/openid-connect/certs") return res.end(JSON.stringify({ keys: [publicJwk] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => issuerServer.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${issuerServer.address().port}/realms/af`;

  // an api route, authenticated as every one is
  const app = express();
  app.use(passport.initialize());
  app.get("/api/v2/ping", passport.authenticate(API_STRATEGIES, { session: false }), (req, res) => res.json(req.user));
  appServer = http.createServer(app);
  await new Promise((r) => appServer.listen(0, "127.0.0.1", r));
  apiUrl = `http://127.0.0.1:${appServer.address().port}/api/v2/ping`;
});

afterAll(async () => {
  await new Promise((r) => issuerServer.close(r));
  await new Promise((r) => appServer.close(r));
});

beforeEach(() => {
  db.providers = [
    { id: 1, name: "keycloak-api", provider: "jwt", enable: 1, issuer, audience: AUDIENCE, username_claim: "email", groups_claim: "groups", groupfilter: "^af-" },
  ];
  db.blocked.clear();
  db.recorded = [];
  issuerHits.count = 0;
  ext.resetExternalJwt();
});

/**
 * Signs a token as the test issuer.
 *
 * Args:
 *   claims (object): the claims over the default ones.
 *   options (object): { iss, aud, exp, kid, signer } - what to change.
 *
 * Returns:
 *   Promise<string>: the token.
 */
async function token(claims = {}, { iss = issuer, aud = AUDIENCE, exp = "5m", kid = "k1", signer = key.privateKey } = {}) {
  return new SignJWT({ email: "jane@example.com", groups: ["af-operators", "other-team"], name: "Jane Doe", sub: "jane-1", ...claims })
    .setProtectedHeader({ alg: "RS256", kid })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(signer);
}

/**
 * Calls the api route with a bearer token.
 *
 * Args:
 *   bearer (string): the token.
 *
 * Returns:
 *   Promise<object>: { status, body } - the body parsed when the call was accepted.
 */
async function call(bearer) {
  const res = await fetch(apiUrl, { headers: { authorization: `Bearer ${bearer}` } });
  return { status: res.status, body: res.status === 200 ? await res.json() : await res.text() };
}

// a base64url segment, for the tokens forged by hand
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("a token of a JWT authentication provider", () => {
  test("is the user it names, with the roles of its groups through the group filter", async () => {
    const { status, body } = await call(await token());
    expect(status).toBe(200);
    expect(body.external).toBe(true);
    expect(body.api).toBe(true);
    expect(body.provider).toBe("keycloak-api");
    expect(body.user.username).toBe("jane@example.com");
    expect(body.user.type).toBe("oidc");
    expect(body.user.displayName).toBe("Jane Doe");
    // other-team does not pass ^af-
    expect(body.user.groups).toEqual(["oidc/af-operators"]);
    expect(body.user.roles).toContain("operators");
    // recorded for its page in Settings > Users, as an OIDC sign-in
    expect(db.recorded).toContain("oidc/jane@example.com");
  });

  test("with a username claim of its own : a dotted path into an object claim works", async () => {
    db.providers[0].username_claim = "preferred_username";
    db.providers[0].groups_claim = "realm_access.roles";
    const { status, body } = await call(await token({ preferred_username: "jane", realm_access: { roles: ["af-operators"] } }));
    expect(status).toBe(200);
    expect(body.user.username).toBe("jane");
    expect(body.user.roles).toContain("operators");
  });

  test("of another issuer is refused", async () => {
    expect((await call(await token({}, { iss: "https://evil.example.com/realms/af" }))).status).toBe(401);
  });

  test("for another audience is refused", async () => {
    expect((await call(await token({}, { aud: "another-app" }))).status).toBe(401);
  });

  test("that expired is refused", async () => {
    // past the 30 second clock tolerance
    const past = Math.floor(Date.now() / 1000) - 120;
    expect((await call(await token({}, { exp: past }))).status).toBe(401);
  });

  test("signed with a shared secret (HS256) is refused, whatever the secret", async () => {
    for (const secret of ["secret", authConfig.secret]) {
      const forged = jwt.sign({ email: "jane@example.com", groups: ["af-operators"] }, secret, { algorithm: "HS256", issuer, audience: AUDIENCE, expiresIn: "5m" });
      expect((await call(forged)).status).toBe(401);
    }
    // never sent to the issuer
    expect(issuerHits.count).toBe(0);
  });

  test("without a signature (alg none) is refused", async () => {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss: issuer, aud: AUDIENCE, exp: now + 300, email: "jane@example.com" })}.`;
    expect((await call(unsigned)).status).toBe(401);
    expect(issuerHits.count).toBe(0);
  });

  test("signed with a key the issuer does not publish is refused", async () => {
    expect((await call(await token({}, { kid: "rogue", signer: rogue.privateKey }))).status).toBe(401);
    // the published key id, the wrong key : refused too
    expect((await call(await token({}, { kid: "k1", signer: rogue.privateKey }))).status).toBe(401);
  });

  test("of a disabled provider is refused", async () => {
    db.providers[0].enable = 0;
    expect((await call(await token())).status).toBe(401);
  });

  test("of a provider without an audience is refused", async () => {
    db.providers[0].audience = "";
    expect((await call(await token())).status).toBe(401);
  });

  test("without its username claim is refused", async () => {
    expect((await call(await token({ email: undefined }))).status).toBe(401);
    // a username that is not a string is none
    expect((await call(await token({ email: ["jane@example.com"] }))).status).toBe(401);
  });

  test("of a user an admin blocked is refused", async () => {
    db.blocked.add("oidc/jane@example.com");
    expect((await call(await token())).status).toBe(401);
  });

  test("is checked against each provider of its issuer, until one accepts it", async () => {
    db.providers.unshift({ ...db.providers[0], id: 0, name: "other-audience", audience: "mcp-server" });
    const { status, body } = await call(await token());
    expect(status).toBe(200);
    expect(body.provider).toBe("keycloak-api");
  });
});

describe("AnsibleForms' own tokens", () => {
  const own = (claims, options) => jwt.sign({ access: true, user: { username: "admin", type: "local", roles: ["admin"], options: {} }, ...claims }, authConfig.secret, { issuer: authConfig.jwtIssuer, ...options });

  test("a valid one is still accepted by the jwt strategy", async () => {
    const { status, body } = await call(own({}, { expiresIn: "5m" }));
    expect(status).toBe(200);
    expect(body.user.username).toBe("admin");
    expect(body.external).toBeUndefined();
  });

  test("an expired one is refused, and never tried against a provider", async () => {
    const expired = own({ exp: Math.floor(Date.now() / 1000) - 60 });
    expect(ext.externalCandidate(expired)).toBeNull();
    expect((await call(expired)).status).toBe(401);
    expect(issuerHits.count).toBe(0);
  });

  test("a token naming our issuer is never external, whatever its algorithm", async () => {
    const mimic = await token({}, { iss: authConfig.jwtIssuer });
    expect(ext.externalCandidate(mimic)).toBeNull();
    expect((await call(mimic)).status).toBe(401);
  });

  test("no token at all : 401, as before", async () => {
    const res = await fetch(apiUrl);
    expect(res.status).toBe(401);
  });
});

describe("the provider's urls", () => {
  test("an issuer is https, or plain http to this machine only", () => {
    expect(ext.checkProviderUrl("https://idp.example.com/realms/af").href).toBe("https://idp.example.com/realms/af");
    expect(() => ext.checkProviderUrl("http://localhost:8080/realms/af")).not.toThrow();
    expect(() => ext.checkProviderUrl("http://127.0.0.1/realms/af")).not.toThrow();
    expect(() => ext.checkProviderUrl("http://idp.example.com")).toThrow(/https/);
    expect(() => ext.checkProviderUrl("ftp://idp.example.com")).toThrow(/https/);
    expect(() => ext.checkProviderUrl("https://user:pw@idp.example.com")).toThrow(/password/);
    expect(() => ext.checkProviderUrl("https://idp.example.com/?x=1")).toThrow(/query/);
    expect(() => ext.checkProviderUrl("not a url")).toThrow(/not a URL/);
  });

  test("a discovery document of another issuer is refused", async () => {
    db.providers[0].issuer = `${issuer}-other`;
    // the token names that issuer : the discovery answers 404 there
    expect((await call(await token({}, { iss: `${issuer}-other` }))).status).toBe(401);
  });

  test("the model refuses a provider without an https issuer or an audience", () => {
    expect(() => OAuth2.assertJwtProvider({}, { issuer: "http://idp.example.com", audience: "x" })).toThrow(/https/);
    expect(() => OAuth2.assertJwtProvider({}, { issuer: "https://idp.example.com", audience: " " })).toThrow(/audience/);
    expect(() => OAuth2.assertJwtProvider({}, { issuer: "", audience: "x" })).toThrow(/issuer/);
    expect(() => OAuth2.assertJwtProvider({}, { issuer: "https://idp.example.com", audience: "x", credential: "c" })).toThrow(/credential/);
    const data = { issuer: " https://idp.example.com ", audience: "x" };
    OAuth2.assertJwtProvider({}, data);
    expect(data.issuer).toBe("https://idp.example.com");
    expect(data.username_claim).toBe("email");
  });
});
