// The credential types of the Designer (lib/credentialTypeDefs.js, lib/credentialTypes.js), the
// custom credentials made from them (models/credential.model.v2.js), and what a job gets from one :
// extra vars, environment variables, files (lib/credentialInjections.js, rte/injectors.js)
import { test, describe, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import YAML from "yaml";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

vi.mock("../src/models/db.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).db }));
vi.mock("../src/models/repo.model.js", async () => ({ default: (await import("./fixtures/repoObjects.mjs")).repo, repoFolder: (await import("./fixtures/repoObjects.mjs")).repo.folderOf }));
vi.mock("../src/models/repository.model.js", async () => ({ default: { ...(await import("./fixtures/repoObjects.mjs")).repository, getConfigPath: async () => "", getFormsFolders: async () => [], afterUsageChange: async () => null } }));
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));

const fx = await import("./fixtures/repoObjects.mjs");
const { normalizeType, valuesOf, injectionsOf } = await import("../src/lib/credentialTypeDefs.js");
const types = await import("../src/lib/credentialTypes.js");
const { readKeyedFile, writeKeyedFile } = await import("../src/lib/keyedFiles.js");
const { forgetScans } = await import("../src/lib/repoObjects/repoFiles.js");
const { default: Credential } = await import("../src/models/credential.model.v2.js");
const { default: CrudModel } = await import("../src/models/crud.model.js");
const { default: appConfig } = await import("./__mocks__/app.config.js");
appConfig.encryptionSecret = "k".repeat(32);
const { default: crypto } = await import("../src/lib/crypto.js");
const { injectionOf } = await import("../src/lib/credentialInjections.js");
const { showInputs, comparedInputs } = await import("../src/lib/credentialInputs.js");
const { resolveJobSecrets, assertInjects, notInjectedLine } = await import("../src/lib/jobSecrets.js");
const { makeInjections, INJECTORS_CAPABILITY } = await import("../src/rte/injectors.js");
const { default: credentialsType } = await import("../src/lib/repoObjects/credentials.js");

const SNOW = {
  name: "ServiceNow",
  inputs: {
    fields: [
      { id: "host", label: "Instance" },
      { id: "token", label: "API token", secret: true },
      { id: "verify", label: "Check TLS", type: "boolean", default: true },
      { id: "region", choices: ["eu", "us"], default: "eu" },
    ],
    required: ["host", "token"],
  },
  injectors: { extra_vars: { snow_url: "https://{{ host }}/api", snow_verify: "{{ verify }}" }, env: { SN_TOKEN: "{{token}}" } },
};
const KUBE = {
  name: "Kube",
  inputs: { fields: [{ id: "ca", multiline: true }, { id: "key", secret: true, multiline: true }] },
  injectors: { file: { "template.ca": "{{ ca }}", "template.key": "{{ key }}\n" }, env: { K8S_CA: "{{ tower.filename.ca }}" }, extra_vars: { kube: { key_file: "{{ tower.filename.key }}" } } },
};
const write = (file, text) => {
  const abs = path.join(fx.ROOT, "types", file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  forgetScans();
};
const read = (file) => fs.readFileSync(path.join(fx.ROOT, "types", file), "utf8");

// the credentials the database has, by the queries that read them
let credentials = [];
const base = fx.db.do;
fx.db.do = async (sql, params, ...rest) => {
  if (/custom_type AS name, COUNT/.test(sql)) {
    const count = new Map();
    for (const c of credentials) count.set(c.custom_type, (count.get(c.custom_type) || 0) + 1);
    return [...count].map(([name, n]) => ({ name, n }));
  }
  if (/FROM AnsibleForms\.`credentials` WHERE name = \?$/.test(sql)) return credentials.filter((c) => c.name === [params].flat()[0]);
  return base(sql, params, ...rest);
};

beforeEach(() => {
  vi.restoreAllMocks();
  credentials = [];
  Credential.changed("credential");
  fx.reset({ repositories: [{ id: 1, name: "types", use_for_credential_types: 1 }, { id: 2, name: "forms", use_for_forms: 1 }] });
  fs.mkdirSync(path.join(fx.ROOT, "types"), { recursive: true });
  forgetScans();
});

describe("a definition", () => {
  test("canonical : a label the id when none, a string when no type, only what is set", () => {
    const type = normalizeType({ ...SNOW, kind: "cloud" });
    assert.deepEqual(type.inputs.fields[3], { id: "region", label: "region", type: "string", choices: ["eu", "us"], default: "eu" });
    assert.deepEqual(type.inputs.required, ["host", "token"]);
    assert.deepEqual(Object.keys(type), ["name", "inputs", "injectors"]);
  });
  const refused = (change, reason) => assert.throws(() => normalizeType({ ...SNOW, ...change }), reason);
  const field = (f) => ({ inputs: { fields: [f] }, injectors: undefined });
  test("its fields : an id each, once ; no secret boolean, choices or default", () => {
    refused({ inputs: { fields: [] } }, /one field at least/);
    refused(field({ id: "1a" }), /no valid id/);
    refused(field({ id: "tower" }), /cannot be a field's id/);
    refused(field({ id: "a", type: "number" }), /string, boolean/);
    refused(field({ id: "a", type: "boolean", secret: true }), /cannot be secret/);
    refused(field({ id: "a", secret: true, default: "x" }), /has no default/);
    refused(field({ id: "a", choices: ["x"], default: "y" }), /none of its choices/);
    refused({ inputs: { fields: [{ id: "a" }, { id: "a" }] }, injectors: undefined }, /Two fields/);
    refused({ inputs: { fields: [{ id: "a" }], required: ["b"] }, injectors: undefined }, /none of its fields/);
  });
  test("its injectors name its fields and files only : no filter, block, nor unknown name", () => {
    refused({ injectors: { env: { A: "{{ nope }}" } } }, /none of its fields/);
    refused({ injectors: { env: { A: "{{ host | upper }}" } } }, /filter/);
    refused({ injectors: { env: { A: "{% if host %}x{% endif %}" } } }, /not supported/);
    refused({ injectors: { env: { A: "{{ tower.filename }}" } } }, /none of its fields nor files/);
    refused({ injectors: { file: { template: "a", "template.b": "b" } } }, /either one template/);
    refused({ injectors: { files: {} } }, /none of extra_vars, env and file/);
  });
  test("it never sets what runs the playbook or the app : PATH, LD_*, ANSIBLE_*, the app's own", () => {
    for (const name of ["PATH", "LD_PRELOAD", "ANSIBLE_CONFIG", "PYTHONPATH", "DB_PASSWORD", "ENCRYPTION_SECRET", "ld_preload", "A-B"]) {
      refused({ injectors: { env: { [name]: "x" } } }, /cannot be set/);
    }
    refused({ injectors: { extra_vars: { __allowJinjaInExtravars__: "x" } } }, /starts with __/);
  });
});

describe("what a job gets", () => {
  test("the values put in, never read again : a secret holding {{ }} stays as it is", () => {
    const type = normalizeType(SNOW);
    const { extraVars, inject } = injectionsOf(type, valuesOf(type, { host: "acme", token: "{{ host }}$&" }), "0");
    assert.deepEqual(extraVars, { snow_url: "https://acme/api", snow_verify: true });
    assert.deepEqual(inject, { vars: {}, env: { SN_TOKEN: "{{ host }}$&" }, files: [] });
  });
  test("a file is private, and its path known where the job runs", () => {
    const type = normalizeType(KUBE);
    const { extraVars, inject } = injectionsOf(type, valuesOf(type, { ca: "CERT", key: "KEY" }), "0");
    assert.deepEqual(extraVars, {});
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af_types_"));
    try {
      // as it comes to the runner : sealed JSON
      const { vars, env } = makeInjections(JSON.parse(JSON.stringify(inject)), dir);
      assert.equal(fs.readFileSync(env.K8S_CA, "utf8"), "CERT");
      assert.equal(fs.readFileSync(vars.kube.key_file, "utf8"), "KEY\n");
      assert.equal(fs.statSync(vars.kube.key_file).mode & 0o777, 0o600);
      assert.ok(vars.kube.key_file.startsWith(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.deepEqual(makeInjections(undefined, dir), { vars: {}, env: {} });
  });
  test("a file may name another, whichever comes first, and itself ; one that is none is refused", () => {
    const inputs = { fields: [{ id: "ca" }] };
    const file = { "template.conf": "ca={{ tower.filename.ca }}\nme={{ tower.filename.conf }}\n", "template.ca": "{{ ca }}" };
    const type = normalizeType({ name: "Conf", inputs, injectors: { file, env: { CONF: "{{ tower.filename.conf }}" } } });
    const { inject } = injectionsOf(type, valuesOf(type, { ca: "CERT" }), "0");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "af_types_"));
    try {
      const { env } = makeInjections(JSON.parse(JSON.stringify(inject)), dir);
      const [, ca, me] = /^ca=(.+)\nme=(.+)\n$/.exec(fs.readFileSync(env.CONF, "utf8"));
      assert.equal(fs.readFileSync(ca, "utf8"), "CERT");
      assert.equal(me, env.CONF);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.throws(() => normalizeType({ name: "Conf", inputs, injectors: { file: { "template.a": "{{ tower.filename.b }}" } } }), /none of its fields nor files/);
  });
  test("a private key gets the line ends ssh needs, any other text stays as typed", () => {
    const type = normalizeType(KUBE);
    const key = "-----BEGIN OPENSSH PRIVATE KEY-----\r\nabc\r\n-----END OPENSSH PRIVATE KEY-----";
    assert.deepEqual(valuesOf(type, { ca: "a\r\nb", key }), {
      ca: "a\r\nb",
      key: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n",
    });
  });
});

describe("in the repositories", () => {
  test("a new one goes to a file of its own ; a save keeps the comments and the other entries", async () => {
    assert.equal((await types.saveType(SNOW)).file, "credential_types/servicenow.yaml");
    assert.match(read("credential_types/servicenow.yaml"), /^---\ncontroller_credential_types:\n\s+- name: ServiceNow/);
    write("all.yml", "# ours\n" + YAML.stringify({ controller_credential_types: [KUBE, { name: "Other", inputs: { fields: [{ id: "a" }] } }] }));
    await types.saveType({ ...KUBE, description: "Clusters" }, { original: "Kube" });
    assert.match(read("all.yml"), /# ours/);
    assert.deepEqual(YAML.parse(read("all.yml")).controller_credential_types.map((t) => [t.name, t.description]), [["Kube", "Clusters"], ["Other", undefined]]);
    await assert.rejects(types.saveType({ ...SNOW, name: "Kube" }), /exists already/);
  });
  test("one that is not valid, or given twice, is listed with its error and not used", async () => {
    write("a.yaml", YAML.stringify({ controller_credential_types: [SNOW, { name: "Bad" }] }));
    write("b.yaml", YAML.stringify({ controller_credential_types: [SNOW] }));
    const list = await types.listTypes();
    assert.match(list.find((t) => t.name === "Bad").error, /one field at least/);
    for (const t of list.filter((t) => t.name === "ServiceNow")) assert.match(t.error, /given 2 times/);
    await assert.rejects(types.definitionOf("ServiceNow"), /cannot be used/);
  });
  test("one credentials are made from is neither renamed nor removed, its file saved whole included", async () => {
    write("a.yaml", YAML.stringify({ controller_credential_types: [SNOW, KUBE] }));
    credentials = [{ name: "snow", custom_type: "ServiceNow" }];
    await assert.rejects(types.saveType({ ...SNOW, name: "SNOW" }, { original: "ServiceNow" }), /used by 1 credential/);
    await assert.rejects(types.removeType("ServiceNow"), /used by 1 credential/);
    const where = { usage: "credential_types", repository: "types", file: "a.yaml" };
    const { hash } = await readKeyedFile(where);
    await assert.rejects(writeKeyedFile(where, YAML.stringify({ controller_credential_types: [KUBE] }), hash), /used by 1 credential/);
    await writeKeyedFile(where, YAML.stringify({ controller_credential_types: [SNOW] }), hash);
    credentials = [];
    await types.removeType("ServiceNow");
    assert.ok(!fs.existsSync(path.join(fx.ROOT, "types", "a.yaml")));
  });
});

describe("a custom credential", () => {
  const custom = (data) => ({ name: "snow", credential_type: "custom", custom_type: "ServiceNow", ...data });
  const stored = (row) => vi.spyOn(CrudModel, "findById").mockResolvedValue({ id: 7, credential_type: "custom", custom_type: "ServiceNow", name: "snow", ...row });
  beforeEach(() => write("types.yaml", YAML.stringify({ controller_credential_types: [SNOW, KUBE] })));

  test("its secret values apart, wherever they are sent ; checked against its type", async () => {
    const saved = await Credential.prepareCustom(custom({ inputs: { host: "acme", token: "s3cret-token", verify: false } }), null);
    assert.deepEqual([JSON.parse(saved.inputs), JSON.parse(saved.secret_inputs)], [{ host: "acme", verify: false }, { token: "s3cret-token" }]);
    await assert.rejects(Credential.prepareCustom(custom({ inputs: { host: "acme" } }), null), /'API token' is required/);
    await assert.rejects(Credential.prepareCustom(custom({ inputs: { host: "a", token: "t", x: 1 } }), null), /'x' is no field/);
    await assert.rejects(Credential.prepareCustom(custom({ inputs: { host: "a", token: "t", region: "asia" } }), null), /one of eu, us/);
    await assert.rejects(Credential.prepareCustom(custom({ custom_type: "Nope", inputs: {} }), null), /no credential type named 'Nope'/);
    await assert.rejects(Credential.prepareCustom(custom({ custom_type: "" }), null), /needs its credential type/);
  });
  test("an update : a secret sent masked, empty or not at all stays ; null removes it ; its type stays", async () => {
    const row = { inputs: '{"host":"acme"}', secret_inputs: '{"token":"old-token"}' };
    for (const secret_inputs of [{ token: "**********" }, { token: "" }, {}, undefined]) {
      stored(row);
      const saved = await Credential.prepareCustom({ inputs: { host: "new" }, secret_inputs }, 7);
      assert.deepEqual([saved.inputs, saved.secret_inputs], ['{"host":"new"}', '{"token":"old-token"}']);
    }
    await assert.rejects(Credential.prepareCustom({ secret_inputs: { token: null } }, 7), /required/);
    await assert.rejects(Credential.prepareCustom({ custom_type: "Kube" }, 7), /keeps the type/);
    // a change that says nothing of them leaves them
    assert.deepEqual(await Credential.prepareCustom({ description: "d" }, 7), { description: "d" });
  });
  test("a field no longer secret in the type : its stored value stays one, never shown", async () => {
    const open = { ...SNOW, inputs: { fields: SNOW.inputs.fields.map((f) => ({ ...f, secret: undefined })) } };
    write("types.yaml", YAML.stringify({ controller_credential_types: [open] }));
    const row = { credential_type: "custom", custom_type: "ServiceNow", inputs: '{"host":"acme"}', secret_inputs: '{"token":"old-token"}' };
    stored(row);
    const saved = await Credential.prepareCustom({ inputs: { host: "b", token: "**********" } }, 7);
    assert.equal(saved.secret_inputs, '{"token":"old-token"}');
    assert.deepEqual(showInputs(row), { ...row, inputs: { host: "acme" }, secret_inputs: { token: "**********" } });
  });
  test("another type keeps none of them", async () => {
    assert.deepEqual(await Credential.prepareCustom({ credential_type: "ssh", inputs: { a: 1 } }, null), { credential_type: "ssh" });
  });
  test("the config seed : compared as it is stored, wherever it gives a secret", () => {
    const row = { inputs: '{"host":"acme","port":"80"}', secret_inputs: '{"token":"t"}' };
    assert.deepEqual(comparedInputs({ name: "a", inputs: { host: "acme", port: 80, token: "t" } }, row), { name: "a" });
    assert.ok(comparedInputs({ inputs: { host: "acme" } }, row).inputs, "a value gone is a change");
    assert.ok(comparedInputs({ inputs: { host: "acme", port: 80 }, secret_inputs: { token: "new" } }, row).secret_inputs);
  });
  test("a repository's file : its secrets are ${ENV} references, in secret_inputs", async () => {
    process.env.SNOW_TOKEN_TEST = "from-env";
    const entry = custom({ inputs: { host: "acme" }, secret_inputs: { token: "${SNOW_TOKEN_TEST}" } });
    assert.equal(credentialsType.parseEntry(entry).object.secret_inputs.token, "from-env");
    assert.match(credentialsType.parseEntry({ ...entry, secret_inputs: { token: "plain" } }).errors[0], /secret_inputs must be an/);
    assert.match(credentialsType.parseEntry({ ...entry, secret_inputs: { token: "${ENCRYPTION_SECRET}" } }).errors[0], /server's own/);
    await assert.rejects(Credential.prepareCustom(custom({ inputs: { host: "a", token: "plain" } }), null, { fromRepo: true }), /'token' is a secret/);
    // written from the app : its plain values, never the secret ones
    const { object, withoutSecret } = credentialsType.candidateOf(custom({ inputs: '{"host":"acme"}', secret_inputs: '{"token":"t"}' }));
    assert.deepEqual([object.inputs, object.secret_inputs, withoutSecret], [{ host: "acme" }, undefined, true]);
  });

  test("in a job : its values under its key, its extra vars beside it, the rest for the runner", async () => {
    credentials = [
      custom({ enabled: 1, inputs: '{"host":"acme"}', secret_inputs: crypto.encrypt('{"token":"s3cret-token"}') }),
      { name: "kube", credential_type: "custom", custom_type: "Kube", enabled: 1, inputs: '{"ca":"CERT"}', secret_inputs: crypto.encrypt('{"key":"KEYDATA"}') },
    ];
    const secrets = await resolveJobSecrets({}, { snow: "snow", k: "kube" });
    assert.deepEqual(secrets.credentials.snow, { name: "snow", host: "acme", token: "s3cret-token", verify: true, region: "eu" });
    assert.equal(secrets.credentials.snow_url, "https://acme/api");
    assert.deepEqual(secrets.mask, ["s3cret-token", "KEYDATA"]);
    assert.equal(secrets.inject.env.SN_TOKEN, "s3cret-token");
    assert.equal(secrets.inject.files.length, 2);
    assert.match(notInjectedLine(secrets.credentials), /left out/);
    // a runner that does not say it can is refused, never run without them
    assert.throws(() => assertInjects(secrets, ["jobImage"], "go"), /runner 'go' cannot do yet/);
    assert.throws(() => assertInjects(secrets, undefined, "old"), /update the runner/);
    assertInjects(secrets, [INJECTORS_CAPABILITY], "new");
    // a key of the form's own map wins over an injected variable
    assert.equal((await Credential.resolveCredentialMap({ snow_url: "snow" })).snow_url.host, "acme");
  });
  test("one that cannot be used stops the job, with why ; the output of one that runs is masked still", async () => {
    credentials = [
      custom({ enabled: 1, inputs: '{"host":"acme"}', secret_inputs: crypto.encrypt('{"token":"s3cret-token"}') }),
      custom({ name: "bare", enabled: 1, inputs: '{"host":"acme"}', secret_inputs: null }),
    ];
    // a value its type requires : added to the type since, or left out by a file
    await assert.rejects(resolveJobSecrets({}, { a: "bare" }), /credential 'bare' cannot be used: its 'API token' has no value, which its credential type 'ServiceNow' requires/);
    // its type gone (a git pull) ; another credential that does not resolve is left out as ever
    write("types.yaml", YAML.stringify({ controller_credential_types: [KUBE] }));
    await assert.rejects(resolveJobSecrets({}, { snow: "snow" }), /credential 'snow' cannot be used: There is no credential type named 'ServiceNow'/);
    const lenient = await resolveJobSecrets({}, { snow: "snow" }, { lenient: true });
    assert.deepEqual([lenient.credentials.snow, lenient.mask, lenient.inject], [{ name: "snow" }, ["s3cret-token"], undefined]);
  });
  test("two that set the same name to another value are refused, the same one twice is not", async () => {
    const secret = (token) => crypto.encrypt(JSON.stringify({ token }));
    credentials = [
      custom({ enabled: 1, inputs: '{"host":"acme"}', secret_inputs: secret("one-token") }),
      custom({ name: "snow2", enabled: 1, inputs: '{"host":"acme"}', secret_inputs: secret("two-token") }),
      custom({ name: "snow3", enabled: 1, inputs: '{"host":"other"}', secret_inputs: secret("one-token") }),
    ];
    await assert.rejects(resolveJobSecrets({}, { a: "snow", b: "snow2" }), /'snow' and 'snow2' both set the environment variable 'SN_TOKEN'/);
    await assert.rejects(resolveJobSecrets({}, { a: "snow", b: "snow3" }), /both set the extra var 'snow_url'/);
    assert.equal((await resolveJobSecrets({}, { a: "snow", b: "snow" })).inject.env.SN_TOKEN, "one-token");
    // the form's own key wins : nothing clashes on it. Only to mask, nothing is refused
    assert.equal((await resolveJobSecrets({}, { a: "snow", b: "snow3", snow_url: "snow" })).credentials.snow_url.host, "acme");
    assert.deepEqual((await resolveJobSecrets({}, { a: "snow", b: "snow2" }, { lenient: true })).mask, ["one-token", "two-token"]);
  });
  test("a field made secret since : its stored value is masked", async () => {
    const row = { credential_type: "custom", custom_type: "ServiceNow", inputs: '{"host":"acme","token":"plain-token"}', secret_inputs: null };
    assert.deepEqual(showInputs(row, await types.secretFields()), { ...row, inputs: { host: "acme" }, secret_inputs: { token: "**********" } });
  });
  test("a new one waits for its repository's clone", async () => {
    fx.reset({ repositories: [{ id: 1, name: "types", use_for_credential_types: 1 }] });
    fs.rmSync(path.join(fx.ROOT, "types"), { recursive: true, force: true });
    forgetScans();
    await assert.rejects(types.saveType(SNOW), /Repository 'types' is not cloned yet/);
  });
  test("the repository of a type in use stays", async () => {
    credentials = [custom({})];
    await assert.rejects(types.assertRepositoryUnused("types"), /Repository 'types' gives the credential type 'ServiceNow', used by 1 credential/);
    await types.assertRepositoryUnused("forms");
    credentials = [];
    await types.assertRepositoryUnused("types");
  });
  test("a job without one is sealed as before", async () => {
    assert.deepEqual(await resolveJobSecrets({}, {}), { credentials: {}, ansible: null, vault: null });
    assert.deepEqual(injectionOf({}), { secrets: [], inject: null });
  });
});
