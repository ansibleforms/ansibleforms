// A workflow file lists its workflows under controller_workflows (what the designer writes a new
// file with) or workflow_job_templates (AWX's export, the files of before) : both are read, run
// and found alike (lib/workflowDefs.js, models/workflowRun.js) ; a file giving both is no
// workflow file the app guesses at.
import { describe, test, expect, vi, beforeAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

process.env.DB_HOST ||= "127.0.0.1";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";
vi.mock("../src/models/db.model.js", () => ({ default: { do: async () => [] } }));
vi.mock("../src/lib/logger.js", async () => await import("./__mocks__/logger.js"));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "af-wf-key-"));
// the workflow files : the local ones, kept in the test's folder (helpers/diskContent.mjs)
vi.mock("../src/lib/contentStore.js", async () => await import("./helpers/diskContent.mjs"));
vi.mock("../src/models/repository.model.js", () => ({ default: { findFormsRepositories: async () => [] } }));
const { default: appConfig } = await import("../config/app.config.js");
appConfig.workflowsPath = root;

// one workflow of two nodes, under the key given
const file = (key, name) =>
  `${key}:\n  - name: ${name}\n    related:\n      workflow_nodes:\n` +
  "        - identifier: build\n          unified_job_template: { name: build.yaml, type: job_template }\n" +
  "          related: { success_nodes: [{ identifier: deploy }] }\n" +
  "        - identifier: deploy\n          unified_job_template: { name: deploy.yaml, type: job_template }\n";

beforeAll(() => {
  fs.writeFileSync(path.join(root, "new.yml"), file("controller_workflows", "new-style"));
  fs.writeFileSync(path.join(root, "old.yml"), file("workflow_job_templates", "old-style"));
  fs.writeFileSync(path.join(root, "both.yml"), file("controller_workflows", "twice-a") + file("workflow_job_templates", "twice-b"));
  fs.writeFileSync(path.join(root, "vars.yml"), "env: prod\n");
});

const { workflowsOf, workflowsKeyOf, mentionsWorkflowsKey, WORKFLOWS_KEYS } = await import("../src/lib/workflowDefs.js");
const { findWorkflow, listWorkflows } = await import("../src/models/workflowRun.js");

describe("a workflow file's key", () => {
  test("controller_workflows first, then workflow_job_templates", () => {
    expect(WORKFLOWS_KEYS).toEqual(["controller_workflows", "workflow_job_templates"]);
  });

  test("is the one the file gives, none for a file giving neither", () => {
    expect(workflowsKeyOf({ controller_workflows: [] })).toBe("controller_workflows");
    expect(workflowsKeyOf({ workflow_job_templates: [] })).toBe("workflow_job_templates");
    expect(workflowsKeyOf({ env: "prod" })).toBeNull();
    expect(workflowsKeyOf(null)).toBeNull();
    expect(workflowsKeyOf([])).toBeNull();
  });

  test("both given are refused, the message naming them", () => {
    expect(() => workflowsKeyOf({ controller_workflows: [], workflow_job_templates: [] })).toThrow(
      "it gives both controller_workflows: and workflow_job_templates:, a workflow file gives one of them",
    );
    expect(() => workflowsOf(file("controller_workflows", "a") + file("workflow_job_templates", "b"))).toThrow(/both controller_workflows/);
  });

  test("is seen in a text without parsing it", () => {
    expect(mentionsWorkflowsKey(file("controller_workflows", "a"))).toBe(true);
    expect(mentionsWorkflowsKey(file("workflow_job_templates", "a"))).toBe(true);
    expect(mentionsWorkflowsKey("env: prod\n")).toBe(false);
  });
});

describe("a controller_workflows file", () => {
  test("is parsed as the workflow_job_templates one", () => {
    const strip = (wfs) => wfs.map(({ name: _name, ...rest }) => rest);
    const [wf] = workflowsOf(file("controller_workflows", "new-style"));
    expect(wf.name).toBe("new-style");
    expect(wf.nodes.map((n) => n.identifier)).toEqual(["build", "deploy"]);
    expect(wf.nodes[0].success).toEqual(["deploy"]);
    expect(strip(workflowsOf(file("controller_workflows", "x")))).toEqual(strip(workflowsOf(file("workflow_job_templates", "y"))));
  });

  test("is found to run, by its file and by its name ; the old key's still is", async () => {
    expect((await findWorkflow("new.yml")).workflow.name).toBe("new-style");
    expect((await findWorkflow("new-style")).workflow.name).toBe("new-style");
    expect((await findWorkflow("old.yml")).workflow.name).toBe("old-style");
    expect((await findWorkflow("old-style")).workflow.name).toBe("old-style");
  });

  test("is listed for a workflow form ; a file giving both keys is left out", async () => {
    const names = (await listWorkflows()).map((w) => w.name);
    expect(names).toContain("new-style");
    expect(names).toContain("old-style");
    expect(names).not.toContain("twice-a");
    expect(names).not.toContain("twice-b");
  });
});
