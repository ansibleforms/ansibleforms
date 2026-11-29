// An RTE image's build pushes to the registry its definition names (registry: { name, path, tag }) :
// lib/rteBuilds.js startBuild finds the Registry by its name (Connections > Registries) and pushes
// to its address ; the builder is handed the registry's login when it is handed the build
// (runners/rteHub.js registryLoginOf, sealed with the build's secrets). A registry without a
// credential is pushed to and pulled from anonymously : no login at all.
import { describe, test, expect, vi, beforeEach } from "vitest";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// the definitions of the Designer
let definition;
vi.mock("../src/lib/rteImages.js", () => ({
  getImage: async (name) => ({ name, repository: "images", file: `${name}/rte.yaml`, image: definition, error: "" }),
  listImages: async () => [],
}));
vi.mock("../src/lib/version.js", () => ({ appVersion: "7.9.0" }));

// the registries, each with its credential's login (models/registry.model.js loginOf)
const registries = {
  ghcr: { name: "ghcr", url: "ghcr.io/myorg", credential: "ghcr-login", tls_verify: 1 },
  quay: { name: "quay", url: "quay.io/team", credential: null, tls_verify: 1 },
  lab: { name: "lab", url: "registry.lab.local:5000", credential: null, tls_verify: 0 },
};
const logins = { "ghcr-login": { user: "pusher", password: "s3cret" } };
vi.mock("../src/models/registry.model.js", () => ({
  default: {
    findByName: async (name) => (registries[name] ? { ...registries[name] } : null),
    loginOf: async (name) => {
      const r = registries[name];
      if (!r) throw new Error(`There is no registry named '${name}'`);
      const login = (r.credential && logins[r.credential]) || { user: "", password: "" };
      return { name, url: r.url, tls_verify: r.tls_verify, ...login };
    },
  },
}));
vi.mock("../src/models/credential.model.v2.js", () => ({
  default: { resolveCredential: async () => ({}), findByName: async () => null },
}));

// the builder online, the build's job
const created = [];
vi.mock("../src/models/runner.model.js", () => ({
  default: { findAll: async () => [{ name: "builder-1", type: "builder", enabled: 1, pending: 0 }] },
}));
vi.mock("../src/models/job.model.js", () => ({
  default: {
    create: async (job) => { created.push(job); return 42; },
    printJobOutput: async () => {},
    registerOutputSecrets: async () => {},
    lastOrder: async () => 0,
  },
}));
vi.mock("../src/runners/rteHub.js", async (importOriginal) => ({
  ...(await importOriginal()),
  kick: () => {},
  socketState: async () => ({ alive: true, rte_id: "b1", info: { capacity: { running: 0 } } }),
}));

const { startBuild } = await import("../src/lib/rteBuilds.js");
const { registryLoginOf, registryTlsCheckOf } = await import("../src/runners/rteHub.js");

beforeEach(() => {
  created.length = 0;
  definition = { name: "rte-vmware", arch: "all", python: "3.14", ansible_core: "2.20", registry: { name: "ghcr", path: "af/rte-vmware", tag: "app" }, sbom: true };
});

describe("a build pushes to the registry its definition names", () => {
  test("its reference from the registry's address, the registry kept on the build by its name", async () => {
    const started = await startBuild("rte-vmware", { username: "ops" });
    expect(started).toEqual({ jobId: 42, ref: "ghcr.io/myorg/af/rte-vmware:7.9.0", builder: "builder-1" });
    const build = JSON.parse(created[0].extravars).__build__;
    expect(build.registry).toBe("ghcr");
    expect(build.ref).toBe("ghcr.io/myorg/af/rte-vmware:7.9.0");
  });

  test("a public registry : pushed to as well", async () => {
    definition.registry = { name: "quay", tag: "stable" };
    expect((await startBuild("rte-vmware", {})).ref).toBe("quay.io/team/rte-vmware:stable");
  });

  test("no registry named, or one not there : refused", async () => {
    definition.registry = { tag: "app" };
    await expect(startBuild("rte-vmware", {})).rejects.toThrow(/names no registry to push to/);
    definition.registry = { name: "gone", tag: "app" };
    await expect(startBuild("rte-vmware", {})).rejects.toThrow(/names the registry 'gone', which is not there/);
    expect(created).toEqual([]);
  });
});

describe("the login handed to the builder and the runners", () => {
  test("the registry's credential's, with its address", async () => {
    expect(await registryLoginOf("ghcr")).toEqual({ url: "ghcr.io/myorg", user: "pusher", password: "s3cret" });
  });

  test("none for a registry without a credential : anonymous", async () => {
    expect(await registryLoginOf("quay")).toBeNull();
  });

  test("a registry gone : said", async () => {
    await expect(registryLoginOf("gone")).rejects.toThrow(/no registry named 'gone'/);
  });

  test("its TLS check, sent with the build : off for a self-signed registry, else on", async () => {
    expect(await registryTlsCheckOf("lab")).toBe(false);
    expect(await registryTlsCheckOf("ghcr")).toBe(true);
    expect(await registryTlsCheckOf("")).toBe(true);
  });
});
