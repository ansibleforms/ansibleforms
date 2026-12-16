// Fewer requests to AWX, AAP and Ascender : a template is found by one lookup whatever its kind
// (the unified job templates), the template's own credentials are read only when the form adds
// some to a job template, and a running node's start is asked once, not on every read.
import { describe, test, expect, vi, afterEach } from "vitest";
import axios from "axios";

// the models the tracker imports read the database settings at load ; never reached here
process.env.DB_HOST ||= "localhost";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { default: Job } = await import("../src/models/job.model.js");
const { Awx, runningJobStarts } = await import("../src/runners/awx/api.js");

const runner = { name: "awx", type: "awx", uri: "https://awx.example.com", token: "t" };

/**
 * A unified job template as AWX lists it.
 *
 * Args:
 *   id (number): its id.
 *   type (string): job_template, workflow_job_template, project, ...
 *   name (string): its name.
 *
 * Returns:
 *   object: the template.
 */
function template(id, type, name) {
  const kind = type === "workflow_job_template" ? "workflow_job_templates" : `${type}s`;
  return { id, type, name, related: { launch: `/api/v2/${kind}/${id}/launch/` } };
}

/**
 * Answers the unified job templates lookup with the templates given, and counts the requests.
 *
 * Args:
 *   results (object[]): the templates AWX lists for the name.
 *
 * Returns:
 *   object: the spy (its calls are the requests).
 */
function unifiedAnswer(results) {
  return vi.spyOn(axios, "get").mockImplementation(async () => ({ data: { count: results.length, results } }));
}

afterEach(() => vi.restoreAllMocks());

// ─── one lookup for both kinds of template ──────────────────────────────────
describe("the template lookup", () => {
  test("a workflow job template is found by one request", async () => {
    const get = unifiedAnswer([template(238, "workflow_job_template", "deploy")]);
    const t = await Awx.findJobTemplateByName(runner, "deploy");
    expect(t.id).toBe(238);
    expect(t.type).toBe("workflow_job_template");
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe("https://awx.example.com/api/v2/unified_job_templates/?name=deploy");
  });

  test("a job template wins over a workflow template of the same name ; other kinds are left out", async () => {
    unifiedAnswer([template(3, "project", "deploy"), template(238, "workflow_job_template", "deploy"), template(232, "job_template", "deploy")]);
    expect((await Awx.findJobTemplateByName(runner, "deploy")).id).toBe(232);
  });

  test("only the exact name, and none of the template kinds : not found", async () => {
    unifiedAnswer([template(5, "job_template", "deploy-old"), template(3, "project", "deploy")]);
    await expect(Awx.findJobTemplateByName(runner, "deploy")).rejects.toThrow(/could not find job template deploy/);
  });

  test("the name is sent encoded", async () => {
    const get = unifiedAnswer([template(1, "job_template", "a b&c")]);
    await Awx.findJobTemplateByName(runner, "a b&c");
    expect(get.mock.calls[0][0]).toContain("?name=a%20b%26c");
  });
});

// ─── the template's own credentials ─────────────────────────────────────────
describe("the template's credentials at launch", () => {
  /**
   * Launches a template with the lookups stubbed, and says whether the template's credentials
   * were read and which ones the launch sent.
   *
   * Args:
   *   t (object): the template.
   *   formCredentials (string[]): the AWX credentials the form adds.
   *
   * Returns:
   *   Promise<{read: number, sent: number[]|undefined}>
   */
  async function launch(t, formCredentials) {
    const read = vi.spyOn(Awx, "findCredentialsByTemplate").mockResolvedValue([7]);
    vi.spyOn(Awx, "findCredentialByName").mockResolvedValue(8);
    vi.spyOn(Awx, "findInventoryByName").mockResolvedValue(null);
    vi.spyOn(Awx, "findExecutionEnvironmentByName").mockResolvedValue(null);
    vi.spyOn(Awx, "trackJob").mockResolvedValue(undefined);
    vi.spyOn(Awx, "trackWorkflowJob").mockResolvedValue(undefined);
    vi.spyOn(Job, "update").mockResolvedValue(undefined);
    vi.spyOn(Job, "printJobOutput").mockResolvedValue(undefined);
    vi.spyOn(Job, "endJobStatus").mockResolvedValue(undefined);
    const post = vi.spyOn(axios, "post").mockResolvedValue({ data: { id: 70, type: "job", name: t.name, status: "pending" } });
    await Awx.launchTemplate(runner, t, {}, null, "", "", false, false, 0, {}, formCredentials, null, [], "", 99, 0);
    return { read: read.mock.calls.length, sent: post.mock.calls[0][1].credentials };
  }

  test("no credentials added by the form : the template's are not read, it keeps its own", async () => {
    const r = await launch(template(232, "job_template", "deploy"), []);
    expect(r.read).toBe(0);
    expect(r.sent).toBeUndefined();
  });

  test("credentials added to a job template : its own are read and kept with them", async () => {
    const r = await launch(template(232, "job_template", "deploy"), ["vault"]);
    expect(r.read).toBe(1);
    expect(r.sent).toEqual([7, 8]);
  });

  test("a workflow job template : never read (it has none of its own), the form's sent", async () => {
    const r = await launch(template(238, "workflow_job_template", "deploy"), ["vault"]);
    expect(r.read).toBe(0);
    expect(r.sent).toEqual([8]);
  });
});

// ─── a running node's start, asked once ─────────────────────────────────────
describe("the running nodes' starts", () => {
  const running = (id, job) => ({ id, job, summary_fields: { job: { status: "running" } } });

  test("a start read once is not asked again ; a new running job is", async () => {
    const get = vi.spyOn(axios, "get").mockImplementation(async (url) => {
      const ids = /id__in=([\d,]+)/.exec(url)[1].split(",").map(Number);
      return { data: { results: ids.map((id) => ({ id, started: `2026-12-16T00:00:0${id % 10}Z` })) } };
    });
    const known = new Map();
    expect(await runningJobStarts(runner, [running(1, 11)], {}, known)).toEqual({ 11: "2026-12-16T00:00:01Z" });
    expect(await runningJobStarts(runner, [running(1, 11)], {}, known)).toEqual({ 11: "2026-12-16T00:00:01Z" });
    expect(get).toHaveBeenCalledTimes(1);
    // a second node starts : only its job is asked
    expect(await runningJobStarts(runner, [running(1, 11), running(2, 12)], {}, known)).toEqual({
      11: "2026-12-16T00:00:01Z",
      12: "2026-12-16T00:00:02Z",
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[1][0]).toContain("id__in=12&page_size=1");
  });

  test("a job still waiting has no start : asked again on the next read", async () => {
    let started = null;
    const get = vi.spyOn(axios, "get").mockImplementation(async () => ({ data: { results: [{ id: 11, started }] } }));
    const known = new Map();
    expect(await runningJobStarts(runner, [running(1, 11)], {}, known)).toEqual({});
    started = "2026-12-16T00:00:05Z";
    expect(await runningJobStarts(runner, [running(1, 11)], {}, known)).toEqual({ 11: started });
    expect(get).toHaveBeenCalledTimes(2);
  });

  test("a failed read keeps the starts known, and costs the poll nothing", async () => {
    const known = new Map([[11, "2026-12-16T00:00:01Z"]]);
    vi.spyOn(axios, "get").mockRejectedValue(new Error("down"));
    expect(await runningJobStarts(runner, [running(1, 11), running(2, 12)], {}, known)).toEqual({ 11: "2026-12-16T00:00:01Z" });
  });
});
