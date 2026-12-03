// What AnsibleForms tells a playbook about its job, in one extravar the server builds : `__ansibleforms__`
// (version, form, job, user). It replaces `__jobid__` and `ansibleforms_user` (still sent, deprecated) ;
// `__formname__` (never released) is gone.
import { test, describe } from "vitest";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

process.env.LOG_PATH = process.env.LOG_PATH || "/tmp/ansibleforms-test-logs";
process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(here, "..", p), "utf8");

const { setAnsibleformsExtravars, withJobId, storedUser, KEY } = await import("../src/lib/ansibleformsExtravars.js");
const { appVersion } = await import("../src/lib/version.js");
const { pushForminfoToExtravars, stripReservedExtravars } = await import("../src/models/job.model.js");
const { nodeExtravars } = await import("../src/models/workflowRun.js");

const FORM = { name: "Create VM", type: "ansible", playbook: "vm.yml", repository: "forms-ops" };
const USER = { username: "jo", type: "ldap", groups: ["ops"] };

describe("the object", () => {
  test("version, form, job, user ; the job id once known", () => {
    const ev = setAnsibleformsExtravars({ ansibleforms_user: USER }, { form: "Create VM", formObj: FORM });
    assert.deepEqual(ev[KEY], {
      version: appVersion,
      form: { name: "Create VM", repository: "forms-ops" },
      job: { id: null, parent_id: null, step: null, launch: "form" },
      user: USER,
    });
    withJobId(ev, 42);
    assert.equal(ev[KEY].job.id, 42);
    // deprecated, still sent
    assert.equal(ev.__jobid__, 42);
    assert.deepEqual(ev.ansibleforms_user, USER);
  });

  test("built anew : whatever came with the extravars is replaced", () => {
    const ev = setAnsibleformsExtravars({ [KEY]: { form: { name: "Another form" }, user: { username: "admin" } } }, { form: "Create VM", formObj: FORM, launch: "schedule" });
    assert.equal(ev[KEY].form.name, "Create VM");
    assert.equal(ev[KEY].job.launch, "schedule");
    // no user : none under userExtravars none, not a forged one
    assert.equal("user" in ev[KEY], false);
  });

  test("a form in no repository : null ; an unknown launch : form", () => {
    const ev = setAnsibleformsExtravars({}, { form: "Local", formObj: { name: "Local" }, launch: "whatever" });
    assert.equal(ev[KEY].form.repository, null);
    assert.equal(ev[KEY].job.launch, "form");
  });

  test("a step : its parent's form and user, its own job", () => {
    const parent = setAnsibleformsExtravars({ ansibleforms_user: USER }, { form: "Create VM", formObj: FORM });
    withJobId(parent, 10);
    const ev = setAnsibleformsExtravars({ [KEY]: parent[KEY] }, { form: "Create VM", formObj: { name: "Create disk" }, launch: "step", parentId: 10 });
    assert.deepEqual(ev[KEY].form, { name: "Create VM", repository: "forms-ops" });
    assert.deepEqual(ev[KEY].job, { id: null, parent_id: 10, step: "Create disk", launch: "step" });
    assert.deepEqual(ev[KEY].user, USER);
  });

  test("a stored job's submitter : __ansibleforms__.user, else ansibleforms_user (stored before)", () => {
    assert.deepEqual(storedUser({ [KEY]: { user: USER }, ansibleforms_user: { username: "x" } }), USER);
    assert.deepEqual(storedUser({ ansibleforms_user: USER }), USER);
    assert.equal(storedUser({}), undefined);
  });
});

describe("where it is set", () => {
  const job = read("src/models/job.model.js");

  test("__formname__ is gone", () => {
    const ev = {};
    pushForminfoToExtravars(FORM, ev);
    assert.equal("__formname__" in ev, false);
    assert.doesNotMatch(job, /__formname__/);
    assert.doesNotMatch(read("../client/src/components/AppForm.vue"), /__formname__/);
  });

  test("a client cannot keep one of its own", () => {
    const ev = { [KEY]: { form: { name: "Another form" } } };
    stripReservedExtravars(ev, { name: "Create VM", fields: [] });
    assert.equal(KEY in ev, false);
  });

  test("every launch builds it, every job id fills it in", () => {
    assert.match(job, /setAnsibleformsExtravars\(extravars, \{ form, formObj, parentId, launch: isStep \? "step"/);
    assert.equal((job.match(/withJobId\(extravars, jobid\)/g) || []).length, 2);
    assert.doesNotMatch(job, /extravars\["__jobid__"\] = jobid/);
    // the row holds the id too : the job shows it, and an RTE of any version reads it
    assert.match(job, /withJobId\(extravars, jobid\);\n(.*\n){2} {2}await mysql\.do\("UPDATE AnsibleForms\.`jobs` SET extravars=\? WHERE id=\?", \[JSON\.stringify\(extravars\), jobid\]\)/);
    assert.doesNotMatch(job, /id: null \} \};/, "never stored without its id");
    assert.match(read("src/rte/ansible-core.js"), /withJobId\(extravars, jobId\)/);
    // a relaunch keeps the submitter
    assert.match(job, /const source = replay \? storedUser\(extravars\) : user;/);
  });

  test("a multistep step and a workflow node get the parent's", () => {
    assert.match(job, /if \(extravars\.__ansibleforms__ !== undefined\) ev\.__ansibleforms__ = extravars\.__ansibleforms__;/);
    const parent = { [KEY]: { form: { name: "WF" } }, __playbook__: "x.yml", a: 1 };
    const out = nodeExtravars(parent, { extra_vars: `${KEY}: forged` }, { extra_data: {} });
    assert.deepEqual(out[KEY], parent[KEY]);
    assert.equal(out.__playbook__, undefined);
    // the workflow's extra_vars cannot set it either
    assert.equal(nodeExtravars({ a: 1 }, { extra_vars: `${KEY}: forged` }, { extra_data: {} })[KEY], undefined);
  });

  test("the reserved field names include it", () => {
    assert.match(read("../client/src/components/AppForm.vue"), /'__jobid__', '__ansibleforms__'\]/);
  });
});
