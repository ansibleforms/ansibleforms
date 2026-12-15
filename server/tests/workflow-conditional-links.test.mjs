// Conditional links in AnsibleForms' own workflows (#1534), Ascender's model : a node's
// condition_nodes, each taken on the parent's outcome (its trigger) and only when an artifact the
// parent passes on matches a value. Read in both places Ascender's export could put them, checked
// as AWX would refuse them, evaluated exactly as Ascender's evaluate_artifact_condition (its unit
// and functional cases ported), scheduled by the usual rules, and run end to end : the branch
// whose condition holds runs, the other is marked do not run, the output says why, and the jobs
// page gets the links in the shape it draws Ascender's.
import { describe, test, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

// ─── the database : what these runs read and write ───────────────────────────
const db = { status: {}, artifacts: {}, hashes: {}, nodeRuns: {} };
vi.mock("../src/models/db.model.js", () => ({
  default: {
    do: vi.fn(async (sql, params) => {
      if (sql.startsWith("SELECT status FROM AnsibleForms.`jobs` WHERE id=?")) return [{ status: db.status[params[0]] ?? "running" }];
      if (sql.startsWith("SELECT awx_artifacts FROM")) return [{ awx_artifacts: JSON.stringify(db.artifacts[params[0]] || {}) }];
      if (sql.startsWith("SELECT workflow_hash FROM")) return [{ workflow_hash: db.hashes[params[0]] ?? null }];
      if (sql.startsWith("INSERT INTO AnsibleForms.`workflow_node_runs`")) {
        const [jobId, node, status, elapsed, nodeJob, carried, artifacts] = params;
        (db.nodeRuns[jobId] ||= {})[node] = { node, status, elapsed, node_job_id: nodeJob, carried, artifacts };
        return { affectedRows: 1 };
      }
      if (sql.startsWith("SELECT node, status, elapsed, node_job_id, carried, artifacts FROM AnsibleForms.`workflow_node_runs`")) {
        return Object.values(db.nodeRuns[params[0]] || {});
      }
      return [];
    }),
  },
}));

const { workflowsOf, workflowErrors, nextStep, workflowFailed, ancestorArtifacts, matches, fires, pyStr, unmetConditionLines, parentsOf, LINK_TYPES } = await import(
  "../src/lib/workflowDefs.js"
);
const { runWorkflow } = await import("../src/models/workflowRun.js");
const { workflowHash } = await import("../src/lib/workflowRelaunch.js");
const { default: Repository } = await import("../src/models/repository.model.js");

// ─── a release : build says where it goes, then one of two deploys runs ─────────
const RELEASE = (value = "prod") => `
controller_workflows:
  - name: release
    related:
      workflow_nodes:
        - identifier: build
          unified_job_template: { name: build.yaml, type: job_template }
          related:
            success_nodes: [{ identifier: notify }]
            condition_nodes:
              - identifier: deploy-prod
                trigger: success
                artifact_key: target_env
                operator: eq
                expected_value: ${value}
              - identifier: deploy-test
                artifact_key: target_env
                operator: ne
                expected_value: ${value}
        - identifier: deploy-prod
          unified_job_template: { name: deploy-prod.yaml, type: job_template }
        - identifier: deploy-test
          unified_job_template: { name: deploy-test.yaml, type: job_template }
        - identifier: notify
          unified_job_template: { name: notify.yaml, type: job_template }
`;
const release = workflowsOf(RELEASE())[0];
const stateOf = (nodes, entries = {}) =>
  new Map(nodes.map((n) => [n.identifier, { status: "pending", doNotRun: false, artifacts: {}, ...(entries[n.identifier] || {}) }]));
const cond = (extra) => ({ kind: "condition", trigger: "success", key: "k", operator: "eq", value: "", ...extra });

// ---------------------------------------------------------------------------------------------
describe("a node's conditional links, as read", () => {
  test("under related, as the export writes the other links, with their condition", () => {
    const build = release.nodes.find((n) => n.identifier === "build");
    expect(build.success).toEqual(["notify"]);
    expect(build.conditions).toEqual([
      { to: "deploy-prod", trigger: "success", key: "target_env", operator: "eq", value: "prod" },
      // trigger left out : success
      { to: "deploy-test", trigger: "success", key: "target_env", operator: "ne", value: "prod" },
    ]);
  });

  test("at the top of the node too (the collection's shape) ; the operator left out is eq", () => {
    const [wf] = workflowsOf(`
controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
        condition_nodes:
          - { identifier: b, trigger: always, artifact_key: ok }
      - identifier: b
        unified_job_template: { name: b.yaml, type: job_template }
`);
    expect(wf.nodes[0].conditions).toEqual([{ to: "b", trigger: "always", key: "ok", operator: "eq", value: "" }]);
    expect(wf.nodes[1].conditions).toEqual([]);
  });

  test("the expected value as the text Ascender keeps : a boolean, a number, a list as written", () => {
    const [wf] = workflowsOf(`
controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
        condition_nodes:
          - { identifier: b, artifact_key: k, expected_value: true }
          - { identifier: c, artifact_key: k, expected_value: 3 }
          - { identifier: d, artifact_key: k, expected_value: [a, b] }
          - { identifier: e, artifact_key: k, expected_value: "true" }
          - { artifact_key: k }
`);
    expect(wf.nodes[0].conditions.map((c) => c.value)).toEqual(["true", "3", '["a","b"]', "true"]);
  });

  test("a link type of its own : condition, after AWX's three", () => {
    expect(LINK_TYPES).toEqual(["success", "failure", "always", "condition"]);
    expect(parentsOf(release.nodes).get("deploy-prod")).toEqual([
      { from: "build", kind: "condition", trigger: "success", key: "target_env", operator: "eq", value: "prod" },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("what would stop it from running", () => {
  const errorsOf = (links, others = "") =>
    workflowErrors(
      workflowsOf(`
controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
${links}
      - identifier: b
        unified_job_template: { name: b.yaml, type: job_template }
${others}
`)[0],
    );

  test("none for a valid one", () => {
    expect(errorsOf("        condition_nodes: [{ identifier: b, artifact_key: k, expected_value: x }]")).toEqual([]);
    expect(workflowErrors(release)).toEqual([]);
  });

  test("a link to a node that is not there", () => {
    expect(errorsOf("        condition_nodes: [{ identifier: zz, artifact_key: k }]")).toEqual(["node 'a' links to 'zz', which is not a node"]);
  });

  test("no artifact_key", () => {
    expect(errorsOf("        condition_nodes: [{ identifier: b, expected_value: x }]")).toEqual(["node 'a': its conditional link to 'b' has no artifact_key"]);
  });

  test("a trigger or an operator it does not know", () => {
    expect(errorsOf("        condition_nodes: [{ identifier: b, artifact_key: k, trigger: sometimes, operator: gt }]")).toEqual([
      "node 'a': its conditional link to 'b' has the trigger 'sometimes': success, failure or always",
      "node 'a': its conditional link to 'b' has the operator 'gt': eq or ne",
    ]);
  });

  test("the same child linked twice : plain and conditional, or twice conditional", () => {
    expect(
      errorsOf(`        success_nodes: [{ identifier: b }]
        condition_nodes: [{ identifier: b, artifact_key: k }]`),
    ).toEqual(["node 'a' links to 'b' twice"]);
    expect(errorsOf("        condition_nodes: [{ identifier: b, artifact_key: k }, { identifier: b, artifact_key: j }]")).toEqual(["node 'a' links to 'b' twice"]);
  });

  test("a loop through a conditional link", () => {
    const errors = errorsOf("        success_nodes: [{ identifier: b }]", "        condition_nodes: [{ identifier: a, artifact_key: k }]");
    expect(errors.some((e) => /the links loop through/.test(e))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Ascender's cases : ascender/main/tests/unit/scheduler/test_dag_workflow.py and
// ascender/main/tests/functional/models/test_workflow.py (evaluate_artifact_condition)
describe("whether a condition holds, as Ascender evaluates it", () => {
  const holds = (artifacts, key, operator, value) => matches({ key, operator, value }, artifacts);

  test("a key the parent did not pass on never matches, for eq nor for ne", () => {
    expect(holds({}, "deploy", "eq", "true")).toBe(false);
    expect(holds({}, "deploy", "ne", "true")).toBe(false);
    expect(holds({ other: 1 }, "deploy", "ne", "anything")).toBe(false);
    expect(holds(undefined, "deploy", "ne", "x")).toBe(false);
  });

  test("text : equal, and ne its opposite", () => {
    expect(holds({ env: "prod" }, "env", "eq", "prod")).toBe(true);
    expect(holds({ env: "prod" }, "env", "ne", "prod")).toBe(false);
    expect(holds({ env: "test" }, "env", "eq", "prod")).toBe(false);
    expect(holds({ env: "test" }, "env", "ne", "prod")).toBe(true);
    // the JSON string matches its text
    expect(holds({ env: "prod" }, "env", "eq", '"prod"')).toBe(true);
  });

  test("a boolean : JSON's true, or Python's True", () => {
    expect(holds({ deploy: true }, "deploy", "eq", "true")).toBe(true);
    expect(holds({ deploy: true }, "deploy", "eq", "True")).toBe(true);
    expect(holds({ deploy: false }, "deploy", "eq", "true")).toBe(false);
    expect(holds({ deploy: false }, "deploy", "ne", "true")).toBe(true);
    expect(holds({ deploy: false }, "deploy", "eq", "False")).toBe(true);
  });

  test("true is not 1, and 1 is not true", () => {
    expect(holds({ flag: true }, "flag", "eq", "1")).toBe(false);
    expect(holds({ flag: 1 }, "flag", "eq", "true")).toBe(false);
    expect(holds({ flag: 1 }, "flag", "ne", "true")).toBe(true);
    expect(holds({ flag: 0 }, "flag", "eq", "false")).toBe(false);
  });

  test("numbers : as JSON, and a string of digits as text", () => {
    expect(holds({ count: 3 }, "count", "eq", "3")).toBe(true);
    expect(holds({ count: 3.5 }, "count", "eq", "3.5")).toBe(true);
    expect(holds({ count: 3 }, "count", "eq", "4")).toBe(false);
    expect(holds({ version: "3" }, "version", "eq", "3")).toBe(true);
  });

  test("lists and maps : as JSON, in order for a list", () => {
    expect(holds({ hosts: ["a", "b"] }, "hosts", "eq", '["a", "b"]')).toBe(true);
    expect(holds({ hosts: ["a", "b"] }, "hosts", "eq", '["b", "a"]')).toBe(false);
    expect(holds({ cfg: { k: 1, j: [true] } }, "cfg", "eq", '{"j": [true], "k": 1}')).toBe(true);
    expect(holds({ cfg: { k: 1 } }, "cfg", "eq", '{"k": true}')).toBe(false);
    // the text fallback is Python's repr
    expect(holds({ hosts: ["a", "b"] }, "hosts", "eq", "['a', 'b']")).toBe(true);
  });

  test("null : JSON's null, or Python's None", () => {
    expect(holds({ v: null }, "v", "eq", "null")).toBe(true);
    expect(holds({ v: null }, "v", "eq", "None")).toBe(true);
    expect(holds({ v: null }, "v", "eq", "")).toBe(false);
    expect(holds({ v: "" }, "v", "eq", "")).toBe(true);
  });

  test("Python's str() of each kind of value", () => {
    expect([true, false, null, 3, 2.5, "x"].map((v) => pyStr(v))).toEqual(["True", "False", "None", "3", "2.5", "x"]);
    expect(pyStr(["a", 1, true, null])).toBe("['a', 1, True, None]");
    expect(pyStr({ k: "it's" })).toBe(`{'k': "it's"}`);
  });
});

// ---------------------------------------------------------------------------------------------
describe("when a conditional link fires", () => {
  const parent = (status, artifacts = { k: "v" }, extra = {}) => ({ status, doNotRun: false, artifacts, ...extra });

  test("its trigger, by the parent's outcome, when the condition holds", () => {
    const table = [
      // trigger, status, fires
      ["success", "successful", true],
      ["success", "failed", false],
      ["success", "skipped", true],
      ["failure", "successful", false],
      ["failure", "failed", true],
      ["failure", "skipped", false],
      ["always", "successful", true],
      ["always", "failed", true],
      ["always", "skipped", true],
    ];
    for (const [trigger, status, expected] of table) {
      expect(fires(cond({ trigger, value: "v" }), parent(status)), `${trigger} on ${status}`).toBe(expected);
      // the condition not holding : never
      expect(fires(cond({ trigger, value: "w" }), parent(status)), `${trigger} on ${status}, unmet`).toBe(false);
    }
  });

  test("not known while the parent runs ; never out of a canceled or a do not run parent", () => {
    expect(fires(cond({ value: "v" }), parent("running"))).toBe(null);
    expect(fires(cond({ value: "v" }), parent("pending"))).toBe(null);
    expect(fires(cond({ trigger: "always", value: "v" }), parent("canceled"))).toBe(false);
    expect(fires(cond({ value: "v" }), parent("pending", {}, { doNotRun: true }))).toBe(false);
  });

  test("the plain links as before", () => {
    expect(fires({ kind: "success" }, parent("successful"))).toBe(true);
    expect(fires({ kind: "failure" }, parent("successful"))).toBe(false);
    expect(fires({ kind: "always" }, parent("failed"))).toBe(true);
    expect(fires({ kind: "success" }, parent("skipped"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("the next step", () => {
  test("the branch whose condition holds starts ; the other will never run", () => {
    const state = stateOf(release.nodes, { build: { status: "successful", artifacts: { target_env: "prod" } } });
    const step = nextStep(release.nodes, state);
    expect(step.start.sort()).toEqual(["deploy-prod", "notify"]);
    expect(step.skip).toEqual(["deploy-test"]);
  });

  test("the key not passed on : neither branch runs, ne included", () => {
    const state = stateOf(release.nodes, { build: { status: "successful", artifacts: {} } });
    const step = nextStep(release.nodes, state);
    expect(step.start).toEqual(["notify"]);
    expect(step.skip.sort()).toEqual(["deploy-prod", "deploy-test"]);
  });

  test("a parent skipped on its if_extra_var counts as a success", () => {
    const state = stateOf(release.nodes, { build: { status: "skipped", artifacts: { target_env: "test" } } });
    expect(nextStep(release.nodes, state).start.sort()).toEqual(["deploy-test", "notify"]);
  });

  test("a carried-over parent (a relaunch) follows its links as a success, with its earlier artifacts", () => {
    const state = stateOf(release.nodes, { build: { status: "successful", carried: true, artifacts: { target_env: "prod" } } });
    expect(nextStep(release.nodes, state).start).toContain("deploy-prod");
  });

  describe("all parents must converge, plain and conditional links mixed", () => {
    const [wf] = workflowsOf(`
controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
        related: { success_nodes: [{ identifier: c }] }
      - identifier: b
        unified_job_template: { name: b.yaml, type: job_template }
        related: { condition_nodes: [{ identifier: c, artifact_key: go, expected_value: "true" }] }
      - identifier: c
        unified_job_template: { name: c.yaml, type: job_template }
        all_parents_must_converge: true
`);
    test("met only once the conditional link fires too", () => {
      const waiting = stateOf(wf.nodes, { a: { status: "successful" }, b: { status: "running" } });
      expect(nextStep(wf.nodes, waiting)).toEqual({ start: [], skip: [] });
      const both = stateOf(wf.nodes, { a: { status: "successful" }, b: { status: "successful", artifacts: { go: true } } });
      expect(nextStep(wf.nodes, both).start).toEqual(["c"]);
    });
    test("never, when its condition does not hold", () => {
      const unmet = stateOf(wf.nodes, { a: { status: "successful" }, b: { status: "successful", artifacts: { go: false } } });
      expect(nextStep(wf.nodes, unmet)).toEqual({ start: [], skip: ["c"] });
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe("the artifacts a node gets", () => {
  test("only through the links that fired", () => {
    const state = stateOf(release.nodes, { build: { status: "successful", artifacts: { target_env: "prod", version: "1.2" } } });
    expect(ancestorArtifacts(release.nodes, state, "deploy-prod")).toEqual({ target_env: "prod", version: "1.2" });
    expect(ancestorArtifacts(release.nodes, state, "deploy-test")).toEqual({});
  });
});

// ---------------------------------------------------------------------------------------------
describe("whether the workflow failed", () => {
  const onFailure = (value) =>
    workflowsOf(`
controller_workflows:
  - name: x
    workflow_nodes:
      - identifier: a
        unified_job_template: { name: a.yaml, type: job_template }
        related:
          condition_nodes:
            - { identifier: b, trigger: failure, artifact_key: rollback, expected_value: "${value}" }
      - identifier: b
        unified_job_template: { name: b.yaml, type: job_template }
`)[0].nodes;

  test("a failed node is handled by a failure link that fires : the workflow did not fail", () => {
    const nodes = onFailure("true");
    const state = stateOf(nodes, { a: { status: "failed", artifacts: { rollback: true } }, b: { status: "successful" } });
    expect(workflowFailed(nodes, state)).toBe(false);
  });

  test("not by one whose condition does not hold : the workflow failed", () => {
    const nodes = onFailure("true");
    const state = stateOf(nodes, { a: { status: "failed", artifacts: { rollback: false } }, b: { doNotRun: true } });
    expect(workflowFailed(nodes, state)).toBe(true);
  });

  test("not by a success one, whatever its condition", () => {
    const nodes = release.nodes;
    const state = stateOf(nodes, { build: { status: "failed", artifacts: { target_env: "prod" } } });
    // build has a plain success link only, and conditional success ones : unhandled
    expect(workflowFailed(nodes, state)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("the line that says why a branch did not run", () => {
  const build = release.nodes.find((n) => n.identifier === "build");

  test("the condition that did not hold, with the link's own value", () => {
    expect(unmetConditionLines(build, { status: "successful", artifacts: { target_env: "prod" } })).toEqual(["skipping: [deploy-test] target_env = prod"]);
    expect(unmetConditionLines(build, { status: "successful", artifacts: { target_env: "test" } })).toEqual(["skipping: [deploy-prod] target_env ≠ prod"]);
    expect(unmetConditionLines(build, { status: "successful", artifacts: {} })).toEqual([
      "skipping: [deploy-prod] target_env is not set",
      "skipping: [deploy-test] target_env is not set",
    ]);
  });

  test("none for a link its outcome does not take, nor out of a canceled node", () => {
    expect(unmetConditionLines(build, { status: "failed", artifacts: {} })).toEqual([]);
    expect(unmetConditionLines(build, { status: "canceled", artifacts: {} })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("the workflow's hash (a relaunch from the failed node compares it)", () => {
  test("a changed condition is a changed workflow", () => {
    expect(workflowHash(workflowsOf(RELEASE("prod"))[0])).not.toBe(workflowHash(workflowsOf(RELEASE("staging"))[0]));
  });

  test("a workflow without conditional links keeps the hash it had before them", () => {
    const [wf] = workflowsOf(RELEASE().replace(/ {12}condition_nodes:[\s\S]*?expected_value: prod\n[\s\S]*?expected_value: prod\n/, ""));
    expect(wf.nodes.every((n) => n.conditions.length === 0)).toBe(true);
    const before = { ...wf, nodes: wf.nodes.map(({ conditions, ...rest }) => rest) }; // eslint-disable-line no-unused-vars
    expect(workflowHash(wf)).toBe(workflowHash(before));
  });
});

// ---------------------------------------------------------------------------------------------
// ─── end to end : a run of the release ──────────────────────────────────────────
const root = fs.mkdtempSync(path.join(os.tmpdir(), "af-wf-cond-"));
Repository.getWorkflowsRoots = async () => [{ repository: null, root }];
fs.writeFileSync(path.join(root, "release.yml"), RELEASE());

/**
 * A fake job model : each node's job ends with the status `outcome` gives its playbook, its
 * artifacts (set_stats) the ones `stats` gives.
 *
 * Args:
 *   outcome (function): playbook -> the job's status.
 *   stats (object): playbook -> its artifacts.
 *
 * Returns:
 *   object: { FakeJob, launched, graphs, ended, printed }.
 */
function fakeJob(outcome, stats = {}) {
  let nextId = 5000 + Math.floor(Math.random() * 1000) * 10;
  const launched = [];
  const graphs = [];
  const ended = [];
  const printed = [];
  const FakeJob = {
    lastOrder: async () => 0,
    printJobOutput: async (line) => printed.push(line),
    update: async (rec, id) => {
      if (rec.workflow_hash) db.hashes[id] = rec.workflow_hash;
      if (rec.awx_workflow) graphs.push(JSON.parse(rec.awx_workflow));
    },
    isAbortRequested: async () => false,
    isPauseRequested: async () => false,
    requestAbort: async () => {},
    transitionStatus: async () => true,
    endJobStatus: async (...args) => ended.push(args),
    launch: async ({ formObj, extravars }) => {
      const id = ++nextId;
      launched.push({ playbook: formObj.playbook, extravars });
      db.status[id] = outcome(formObj.playbook);
      db.artifacts[id] = stats[formObj.playbook] || {};
      return { id, completionPromise: Promise.resolve() };
    },
  };
  return { FakeJob, launched, graphs, ended, printed };
}
const run = (FakeJob, jobid, extravars = {}) =>
  runWorkflow({ Job: FakeJob, form: "Release", formObj: { workflow: "release.yml" }, user: { username: "alice" }, extravars, credentials: {}, jobid });

describe("a run", () => {
  test("build passes on target_env: prod : deploy-prod runs with it, deploy-test does not run", async () => {
    db.status[800] = "running";
    const { FakeJob, launched, graphs, ended, printed } = fakeJob(() => "success", { "build.yaml": { target_env: "prod" } });
    await run(FakeJob, 800);
    expect(ended[0][3]).toBe("success");
    expect(launched.map((l) => l.playbook).sort()).toEqual(["build.yaml", "deploy-prod.yaml", "notify.yaml"]);
    expect(launched.find((l) => l.playbook === "deploy-prod.yaml").extravars.target_env).toBe("prod");
    // why deploy-test did not run, under build's banner
    const out = printed.join("\n");
    expect(out).toMatch(/WORKFLOW NODE \[build\] \(successful\) #1 \*+\n(?:.*\n)*?skipping: \[deploy-test\] target_env = prod/);
    // the jobs page's graph : the conditional links as Ascender's, deploy-test do not run
    const last = graphs[graphs.length - 1];
    const node = (name) => last.nodes.find((n) => n.name === name);
    expect(node("build").condition_edges).toEqual([
      { id: node("deploy-prod").id, trigger: "success", artifact_key: "target_env", operator: "eq", expected_value: "prod" },
      { id: node("deploy-test").id, trigger: "success", artifact_key: "target_env", operator: "ne", expected_value: "prod" },
    ]);
    expect(node("build").success_nodes).toEqual([node("notify").id]);
    expect(node("deploy-prod").status).toBe("successful");
    expect(node("deploy-test").do_not_run).toBe(true);
    // a node without conditional links : no condition_edges, its graph as before
    expect(node("notify")).not.toHaveProperty("condition_edges");
  }, 20000);

  test("relaunched from its failed node : the carried build's artifacts take the same branch", async () => {
    db.status[810] = "running";
    const first = fakeJob((p) => (p === "deploy-prod.yaml" ? "failed" : "success"), { "build.yaml": { target_env: "prod" } });
    await run(first.FakeJob, 810);
    expect(first.ended[0][3]).toBe("failed");
    db.status[820] = "running";
    const again = fakeJob(() => "success");
    await run(again.FakeJob, 820, { __relaunchOf__: { id: 810, scope: "failedNode" } });
    expect(again.ended[0][3]).toBe("success");
    // build and notify carried over ; deploy-prod runs again, from build's earlier artifacts
    expect(again.launched.map((l) => l.playbook)).toEqual(["deploy-prod.yaml"]);
    expect(again.launched[0].extravars.target_env).toBe("prod");
    const last = again.graphs[again.graphs.length - 1];
    expect(last.nodes.find((n) => n.name === "deploy-test").do_not_run).toBe(true);
  }, 20000);
});
