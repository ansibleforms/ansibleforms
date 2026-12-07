// Connections > Registries (models/registry.model.js) : a registry is a name of its own, its
// address (a host, its port and path), its TLS check and the credential of type registry it logs
// in with, none for a public one. Test connection asks its v2 API (GET https://<host>/v2/) with
// the login, following a Bearer challenge ; a delete is refused while an execution environment
// definition names it.
//
// The database is a fake answering the model's own statements : the real CrudModel and Credential
// run on it. The registry is a real https server with a certificate of its own (self-signed).
import { describe, test, expect, vi, beforeEach, beforeAll, afterAll } from "vitest";
import https from "https";
import { makeCertificate, CERTIFICATE_TIMEOUT_MS } from "./helpers/certificates.mjs";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ------------------------------------------------------------------
// the fake database : the registries and credentials tables
// ------------------------------------------------------------------
const state = { registries: [], credentials: [], inserted: [], deleted: [] };
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: async (sql, params) => {
      if (/^DELETE FROM AnsibleForms\.registries/.test(sql)) {
        state.deleted.push(params[0]);
        return { affectedRows: 1 };
      }
      // a natural key lookup (CrudModel.findByName)
      let m = /FROM AnsibleForms\.(registries|credentials) WHERE name = \?/.exec(sql);
      if (m) return state[m[1]].filter((r) => r.name === params[0]).map((r) => ({ ...r }));
      // an id lookup (CrudModel.checkExist, findById)
      m = /FROM \?\? WHERE \?\? = \?/.exec(sql);
      if (m) return state.registries.filter((r) => String(r.id) === String(params[2]));
      if (/FROM AnsibleForms\.registries WHERE id = \?/.test(sql)) return state.registries.filter((r) => String(r.id) === String(params[0])).map((r) => ({ ...r }));
      // the credential a pattern finds (Credential.resolveCredential), as MySQL's REGEXP
      if (/credentials` WHERE name REGEXP \?/.test(sql)) {
        const re = new RegExp(Array.isArray(params) ? params[0] : params);
        return state.credentials.filter((c) => re.test(c.name)).map((r) => ({ ...r }));
      }
      if (/^INSERT INTO AnsibleForms\.registries SET \?/.test(sql)) {
        state.inserted.push(params);
        return { insertId: 7 };
      }
      // the managed check (CrudModel.assertNotManaged)
      if (/managed/.test(sql)) return [];
      return [];
    },
    tryDo: async () => [],
  },
}));

// the execution environment definitions (lib/rteImages.js listImages) : what names a registry
let definitions = [];
vi.mock("../src/lib/rteImages.js", () => ({ listImages: async () => definitions }));

const appConfig = (await import("./__mocks__/app.config.js")).default;
appConfig.encryptionSecret ||= "0123456789abcdef0123456789abcdef";
const crypto = (await import("../src/lib/crypto.js")).default;
const CrudModel = (await import("../src/models/crud.model.js")).default;
const { default: Registry, normalizeUrl, hostOf, bearerChallenge, probeRegistry } = await import("../src/models/registry.model.js");

beforeEach(() => {
  CrudModel.flushAllLocal();
  state.inserted.length = 0;
  state.deleted.length = 0;
  definitions = [];
  state.credentials = [
    { name: "ghcr-login", credential_type: "registry", user: "pusher", password: crypto.encrypt("s3cret") },
    { name: "ssh-login", credential_type: "ssh", host: "jump", user: "root", password: crypto.encrypt("x") },
  ];
  state.registries = [
    { id: 1, name: "ghcr", description: "", url: "ghcr.io/myorg", credential: "ghcr-login", tls_verify: 1, managed: 0 },
    { id: 2, name: "quay", description: "", url: "quay.io/team", credential: null, tls_verify: 0, managed: 0 },
  ];
});

// ------------------------------------------------------------------
// its address
// ------------------------------------------------------------------
describe("a registry's address", () => {
  test("a host, its port and its path : an https:// typed and trailing slashes taken off", () => {
    expect(normalizeUrl("registry.example.com")).toBe("registry.example.com");
    expect(normalizeUrl(" https://ghcr.io/myorg/ ")).toBe("ghcr.io/myorg");
    expect(normalizeUrl("HTTPS://Registry.Example.com:5000/af/team")).toBe("Registry.Example.com:5000/af/team");
    expect(normalizeUrl("10.0.0.5:5000")).toBe("10.0.0.5:5000");
    expect(hostOf("ghcr.io/myorg")).toBe("ghcr.io");
    expect(hostOf("registry.example.com:5000/af")).toBe("registry.example.com:5000");
  });

  test("none, another scheme, a port out of range or a path that is no registry's : refused", () => {
    expect(() => normalizeUrl("")).toThrow(/needs its address/);
    expect(() => normalizeUrl("http://registry.example.com")).toThrow(/reached over https/);
    expect(() => normalizeUrl("ftp://registry.example.com")).toThrow(/reached over https/);
    expect(() => normalizeUrl("registry.example.com:99999")).toThrow(/no registry address/);
    expect(() => normalizeUrl("registry.example.com/Upper")).toThrow(/no registry address/);
    expect(() => normalizeUrl("user:pw@registry.example.com")).toThrow(/no registry address/);
    expect(() => normalizeUrl("-bad.example.com")).toThrow(/no registry address/);
  });
});

// ------------------------------------------------------------------
// its credential
// ------------------------------------------------------------------
describe("a registry's credential", () => {
  test("none : a public registry, used anonymously", async () => {
    await Registry.create({ name: "public", url: "https://quay.io/", credential: "" });
    expect(state.inserted[0]).toMatchObject({ name: "public", url: "quay.io", credential: null });
  });

  test("must exist and be of type registry", async () => {
    await expect(Registry.create({ name: "x", url: "r.example.com", credential: "nope" })).rejects.toThrow(/No credential named 'nope'/);
    await expect(Registry.create({ name: "x", url: "r.example.com", credential: "ssh-login" })).rejects.toThrow(/type registry: 'ssh-login' is ssh/);
    expect(state.inserted).toEqual([]);
  });

  test("its address is required on a create, checked on an update that sends one", async () => {
    await expect(Registry.create({ name: "x" })).rejects.toThrow(/needs its address/);
    await expect(Registry.update({ url: "http://r.example.com" }, 1)).rejects.toThrow(/reached over https/);
    await Registry.create({ name: "x", url: "r.example.com", credential: "ghcr-login", tls_verify: "false" });
    expect(state.inserted[0]).toMatchObject({ credential: "ghcr-login", tls_verify: 0 });
  });

  test("its login : the credential's user and password, none for a public one", async () => {
    expect(await Registry.loginOf("ghcr")).toEqual({ name: "ghcr", url: "ghcr.io/myorg", tls_verify: 1, user: "pusher", password: "s3cret" });
    expect(await Registry.loginOf("quay")).toEqual({ name: "quay", url: "quay.io/team", tls_verify: 0, user: "", password: "" });
    await expect(Registry.loginOf("gone")).rejects.toThrow(/no registry named 'gone'/);
  });
});

// ------------------------------------------------------------------
// what names it
// ------------------------------------------------------------------
describe("the execution environments naming a registry", () => {
  test("are its Used by, and counted for the list", async () => {
    definitions = [
      { name: "rte-vmware", repository: "images", file: "rte-vmware/rte.yaml", image: { registry: { name: "ghcr", path: "af/rte-vmware" } } },
      { name: "rte-netapp", repository: "images", file: "rte-netapp/rte.yaml", image: { registry: { name: "ghcr" } } },
      { name: "rte-other", repository: "images", file: "o.yaml", image: { registry: { name: "quay" } } },
    ];
    expect(await Registry.usedBy("ghcr")).toEqual([
      { name: "rte-vmware", repository: "images", file: "rte-vmware/rte.yaml" },
      { name: "rte-netapp", repository: "images", file: "rte-netapp/rte.yaml" },
    ]);
    expect([...(await Registry.usageCounts())]).toEqual([["ghcr", 2], ["quay", 1]]);
  });

  test("keep it : its delete is refused, saying which", async () => {
    definitions = [{ name: "rte-vmware", repository: "images", file: "rte.yaml", image: { registry: { name: "ghcr" } } }];
    await expect(Registry.delete(1)).rejects.toThrow(/used by the execution environment 'rte-vmware'/);
    expect(state.deleted).toEqual([]);
    expect(await Registry.delete(2)).toBe(true);
    expect(state.deleted).toEqual([2]);
  });
});

// ------------------------------------------------------------------
// Test connection : its v2 API
// ------------------------------------------------------------------
describe("the Bearer challenge", () => {
  test("its realm, service and scope ; a Basic one is none", () => {
    expect(bearerChallenge('Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:user/image:pull"')).toEqual({
      realm: "https://ghcr.io/token",
      service: "ghcr.io",
      scope: "repository:user/image:pull",
    });
    expect(bearerChallenge('Basic realm="Registry"')).toBeNull();
    expect(bearerChallenge("")).toBeNull();
  });
});

describe("Test connection against a registry", () => {
  // the registry : basic auth on /v2/ (mode basic), or a Bearer challenge and its token service
  // (mode bearer), or one that gives anonymous tokens (mode public)
  let server;
  let base;
  let mode = "basic";
  const seen = [];
  const LOGIN = `Basic ${Buffer.from("pusher:s3cret").toString("base64")}`;

  beforeAll(async () => {
    const { cert, key } = makeCertificate({ cn: "127.0.0.1", san: "IP:127.0.0.1" });
    server = https.createServer({ cert, key }, (req, res) => {
      seen.push({ url: req.url, auth: req.headers.authorization || "" });
      const auth = req.headers.authorization || "";
      if (req.url === "/v2/") {
        if (mode === "basic") {
          if (auth === LOGIN) return res.writeHead(200).end("{}");
          return res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Registry"' }).end();
        }
        if (auth === "Bearer good-token") return res.writeHead(200).end("{}");
        return res.writeHead(401, { "WWW-Authenticate": `Bearer realm="${base}/token",service="registry.test"` }).end();
      }
      if (req.url.startsWith("/token")) {
        if (mode === "public" && !auth) return res.writeHead(200, { "Content-Type": "application/json" }).end('{"token":"anon-token"}');
        if (auth === LOGIN) return res.writeHead(200, { "Content-Type": "application/json" }).end('{"access_token":"good-token"}');
        return res.writeHead(401).end();
      }
      if (req.url === "/slow/v2/") return undefined;
      return res.writeHead(404).end();
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    base = `https://127.0.0.1:${server.address().port}`;
  }, CERTIFICATE_TIMEOUT_MS);

  afterAll(() => {
    server?.closeAllConnections?.();
    server?.close();
  });

  beforeEach(() => {
    seen.length = 0;
    mode = "basic";
  });

  test("basic authentication on /v2/ : the login taken, a wrong one refused", async () => {
    await probeRegistry({ base, user: "pusher", password: "s3cret", tlsVerify: false });
    expect(seen).toEqual([{ url: "/v2/", auth: LOGIN }]);
    await expect(probeRegistry({ base, user: "pusher", password: "wrong", tlsVerify: false })).rejects.toThrow(/refused the login/);
    await expect(probeRegistry({ base, tlsVerify: false })).rejects.toThrow(/needs a login/);
  });

  test("a Bearer challenge : a token asked at its realm with the login, then /v2/ with it", async () => {
    mode = "bearer";
    await probeRegistry({ base, user: "pusher", password: "s3cret", tlsVerify: false });
    expect(seen.map((s) => [s.url.split("?")[0], s.auth])).toEqual([
      ["/v2/", LOGIN],
      ["/token", LOGIN],
      ["/v2/", "Bearer good-token"],
    ]);
    expect(seen[1].url).toBe("/token?service=registry.test");
    await expect(probeRegistry({ base, user: "pusher", password: "wrong", tlsVerify: false })).rejects.toThrow(/refused the login/);
  });

  test("a public registry : a token given anonymously is enough", async () => {
    mode = "public";
    await probeRegistry({ base, tlsVerify: false });
    expect(seen.map((s) => s.auth)).toEqual(["", ""]);
  });

  test("its TLS certificate checked unless tls_verify is off", async () => {
    await expect(probeRegistry({ base, user: "pusher", password: "s3cret", tlsVerify: true })).rejects.toThrow(/certificate/);
  });

  test("no registry there, or too slow : said", async () => {
    await expect(probeRegistry({ base: `${base}/nothing`, tlsVerify: false })).rejects.toThrow(/answered 404/);
    await expect(probeRegistry({ base: `${base}/slow`, tlsVerify: false, timeout: 200 })).rejects.toThrow(/no answer within/);
  });
});
