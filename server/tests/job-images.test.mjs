// The image a job runs in (lib/jobImages.js, runners/rteHub.js jobImageOf) : a form names one of the
// allowed images by its name (executionEnvironment) ; a runner that runs each job in a container
// of its own says so in its hello (jobImage) and is sent the image's reference, with the login of
// the registry it is pulled from ; a runner that runs every job in its own image is never sent one,
// and a job that names one for it fails rather than run elsewhere without a word.
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// the Designer's definitions and the builds
let defined;
let builds;
vi.mock("../src/lib/rteImages.js", () => ({ listImages: async () => defined }));
vi.mock("../src/lib/rteBuilds.js", () => ({ listBuilds: async () => builds }));
vi.mock("../src/lib/version.js", () => ({ appVersion: "7.9.0" }));
// the registries of Connections > Registries, each with its credential's login resolved
// (models/registry.model.js loginOf) ; a public one has none
const logins = {
  "team-registry": { name: "team-registry", url: "registry.example.com", tls_verify: 1, user: "puller", password: "s3cret" },
  "public-registry": { name: "public-registry", url: "quay.io/team", tls_verify: 1, user: "", password: "" },
};
vi.mock("../src/models/registry.model.js", () => ({
  default: {
    loginOf: async (name) => {
      if (!logins[name]) throw new Error(`There is no registry named '${name}'`);
      return { ...logins[name] };
    },
  },
}));
vi.mock("../src/models/credential.model.v2.js", () => ({
  default: { resolveCredential: async () => ({}), findByName: async () => undefined },
}));
vi.mock("../src/models/job.model.js", () => ({ default: { registerOutputSecrets: async () => {}, lastOrder: async () => 0 } }));

const { default: mysql } = await import("../src/models/db.model.js");
const updates = [];
mysql.do = async (sql, params) => {
  if (sql.startsWith("UPDATE")) updates.push({ sql, params });
  return sql.startsWith("SELECT") ? [] : { affectedRows: 1 };
};
mysql.tryDo = async () => ({ affectedRows: 0 });

const { allowedImages, resolveJobImage, runsJobImages } = await import("../src/lib/jobImages.js");
const { jobImageOf } = await import("../src/runners/rteHub.js");

beforeEach(() => {
  updates.length = 0;
  defined = [
    { name: "rte-netapp", image: {}, error: "" },
    { name: "rte-broken", image: {}, error: "not valid" },
    { name: "rte-public", image: {}, error: "" },
    { name: "rte-never-built", image: {}, error: "" },
  ];
  // newest first
  builds = [
    { image: "rte-netapp", status: "success", ref: "registry.example.com/rte-netapp:7.9.0", registry: "team-registry" },
    { image: "rte-netapp", status: "success", ref: "registry.example.com/rte-netapp:7.8.0", registry: "team-registry" },
    { image: "rte-broken", status: "success", ref: "registry.example.com/rte-broken:7", registry: "" },
    { image: "rte-public", status: "success", ref: "quay.io/team/rte-public:7.9.0", registry: "public-registry" },
    { image: "rte-never-built", status: "failed", ref: "registry.example.com/rte-never-built:7", registry: "" },
  ];
});

const entry = (hello, runner = {}) => ({ hello, runner: { name: "zone-a", ...runner } });
const GO = { capabilities: ["jobImage"], image: "ghcr.io/ansibleforms/ansibleforms-rte-core:7" };

describe("the images a job may run in", () => {
  test("the published ones of the major, then each definition's newest successful build", async () => {
    const list = await allowedImages();
    assert.deepEqual(
      list.map((i) => [i.name, i.image, i.registry]),
      [
        ["rte-full", "ghcr.io/ansibleforms/ansibleforms-rte-full:7", ""],
        ["rte-core", "ghcr.io/ansibleforms/ansibleforms-rte-core:7", ""],
        ["rte-netapp", "registry.example.com/rte-netapp:7.9.0", "team-registry"],
        ["rte-public", "quay.io/team/rte-public:7.9.0", "public-registry"],
      ],
    );
  });

  test("a name not in the list is refused, a listed one resolved", async () => {
    await assert.rejects(resolveJobImage("rte-never-built"), /not an image a job may run in/);
    await assert.rejects(resolveJobImage("docker.io/evil/miner:latest"), /not an image a job may run in/);
    assert.equal((await resolveJobImage(" rte-netapp ")).image, "registry.example.com/rte-netapp:7.9.0");
  });

  test("only a hello naming jobImage runs a job in the job's image", () => {
    assert.equal(runsJobImages(GO), true);
    assert.equal(runsJobImages({}), false);
    assert.equal(runsJobImages(null), false);
    assert.equal(runsJobImages({ capabilities: "jobImage" }), false);
  });
});

describe("the image of a job handed to a runner", () => {
  test("the form's, with its registry login, kept on the job", async () => {
    const got = await jobImageOf(5, { __executionEnvironment__: "rte-netapp" }, entry(GO));
    assert.deepEqual(got, { ref: "registry.example.com/rte-netapp:7.9.0", registry: { url: "registry.example.com", user: "puller", password: "s3cret" } });
    assert.deepEqual(updates[0].params, ["registry.example.com/rte-netapp:7.9.0", 5]);
  });

  test("one pushed to a registry without a credential is pulled anonymously : no login sent", async () => {
    const got = await jobImageOf(5, { __executionEnvironment__: "rte-public" }, entry(GO));
    assert.deepEqual(got, { ref: "quay.io/team/rte-public:7.9.0", registry: null });
  });

  test("a published one needs no login", async () => {
    const got = await jobImageOf(5, { __executionEnvironment__: "rte-full" }, entry(GO));
    assert.deepEqual(got, { ref: "ghcr.io/ansibleforms/ansibleforms-rte-full:7", registry: null });
  });

  test("a form naming one for a runner that runs every job in its own image fails the job", async () => {
    await assert.rejects(jobImageOf(5, { __executionEnvironment__: "rte-full" }, entry({})), /runs every job in its own image/);
    assert.equal(updates.length, 0);
  });

  test("a form naming one not in the list fails the job", async () => {
    await assert.rejects(jobImageOf(5, { __executionEnvironment__: "evil/miner" }, entry(GO)), /not an image a job may run in/);
  });

  test("none named : the runner's default image, its login when it is a listed one", async () => {
    const got = await jobImageOf(6, {}, entry(GO, { rte_default_image: "registry.example.com/rte-netapp:7.9.0" }));
    assert.equal(got.ref, "registry.example.com/rte-netapp:7.9.0");
    assert.equal(got.registry.user, "puller");
    const other = await jobImageOf(6, {}, entry(GO, { rte_default_image: "quay.io/team/ee:1" }));
    assert.deepEqual(other, { ref: "quay.io/team/ee:1", registry: null });
  });

  test("none named and no default : the runner's own image, kept on the job, nothing sent", async () => {
    assert.equal(await jobImageOf(7, {}, entry(GO)), null);
    assert.deepEqual(updates[0].params, ["ghcr.io/ansibleforms/ansibleforms-rte-core:7", 7]);
  });

  test("the New runner wizard's image is no default : the runner's own RTE_IMAGE stays", async () => {
    // rte_image only says what the runner's container runs (the wizard's Image step)
    assert.equal(await jobImageOf(9, {}, entry(GO, { rte_image: "ghcr.io/ansibleforms/ansibleforms-rte-full:7" })), null);
    assert.deepEqual(updates[0].params, ["ghcr.io/ansibleforms/ansibleforms-rte-core:7", 9]);
  });

  test("a runner that runs every job in its own image : nothing sent, nothing kept", async () => {
    assert.equal(await jobImageOf(8, {}, entry({}, { rte_image: "ghcr.io/ansibleforms/ansibleforms-rte-full:7" })), null);
    assert.equal(updates.length, 0);
  });
});
