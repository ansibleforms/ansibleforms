// A running AWX, AAP or Ascender workflow node's start (#1530) : the graph counts its time up
// from it. AWX's workflow nodes say nothing of their job's start, so the running nodes' jobs are
// read from the unified jobs, all in one request (id__in), and none while no node runs.
import { describe, test, expect, vi, afterEach } from "vitest";
import axios from "axios";

// the models the tracker imports read the database settings at load ; never reached here
process.env.DB_HOST ||= "localhost";
process.env.DB_PORT ||= "3306";
process.env.DB_USER ||= "test";
process.env.DB_PASSWORD ||= "test";

const { Awx, workflowNodeOf, runningNodeJobs, runningJobStarts } = await import("../src/runners/awx/api.js");

// ─── a workflow job and its nodes, as AWX returns them ───────────────────────
const runner = { name: "awx", type: "awx", uri: "https://awx.example.com", token: "t" };
const wfJob = { id: 9, status: "running", finished: null, related: { workflow_nodes: "/api/v2/workflow_jobs/9/workflow_nodes/" } };

/**
 * A workflow node as AWX lists it.
 *
 * Args:
 *   id (number): the node's id.
 *   job (number|null): its job's id, null before it started.
 *   status (string|undefined): its job's status, none before it started.
 *
 * Returns:
 *   object: the node.
 */
function awxNode(id, job, status) {
  return {
    id,
    job,
    summary_fields: { job: status ? { name: `node ${id}`, type: "job", status, elapsed: status === "running" ? 0 : 3 } : undefined },
    success_nodes: [],
    failure_nodes: [],
    always_nodes: [],
  };
}

/**
 * Answers the nodes' list and the unified jobs, and keeps every url asked.
 *
 * Args:
 *   nodes (object[]): the nodes the list returns.
 *   starts (object): job id -> when it started.
 *
 * Returns:
 *   string[]: the urls asked, as they are asked.
 */
function fakeAwx(nodes, starts = {}) {
  const asked = [];
  vi.spyOn(axios, "get").mockImplementation(async (url) => {
    asked.push(url);
    if (url.includes("/workflow_nodes/")) return { data: { results: nodes, next: null } };
    if (url.includes("/unified_jobs/")) {
      const ids = new URL(url).searchParams.get("id__in").split(",").map(Number);
      return { data: { results: ids.map((id) => ({ id, started: starts[id] ?? null })) } };
    }
    throw new Error(`unexpected ${url}`);
  });
  return asked;
}

afterEach(() => vi.restoreAllMocks());

// ─── the node, as the graph stores it ────────────────────────────────────────
describe("workflowNodeOf : a node's start", () => {
  test("a running node has the start it is given", () => {
    expect(workflowNodeOf(awxNode(1, 11, "running"), true, "2026-12-04T10:00:00Z").started).toBe("2026-12-04T10:00:00Z");
  });
  test("an ended or pending node has none, even given one", () => {
    expect(workflowNodeOf(awxNode(1, 11, "successful"), true, "2026-12-04T10:00:00Z")).not.toHaveProperty("started");
    expect(workflowNodeOf(awxNode(2, null), true, "2026-12-04T10:00:00Z")).not.toHaveProperty("started");
  });
  test("a running node without a known start has none", () => {
    expect(workflowNodeOf(awxNode(1, 11, "running"), true)).not.toHaveProperty("started");
  });
});

// ─── the jobs whose start is read ────────────────────────────────────────────
describe("runningNodeJobs", () => {
  test("the running nodes' jobs only, each once", () => {
    const nodes = [awxNode(1, 11, "running"), awxNode(2, 12, "successful"), awxNode(3, null), awxNode(4, 14, "running"), awxNode(5, 14, "running")];
    expect(runningNodeJobs(nodes)).toEqual([11, 14]);
  });
  test("none for no node running", () => {
    expect(runningNodeJobs([awxNode(1, 11, "waiting"), awxNode(2, null)])).toEqual([]);
    expect(runningNodeJobs(undefined)).toEqual([]);
  });
});

// ─── the request ─────────────────────────────────────────────────────────────
describe("the running nodes' starts", () => {
  test("two nodes running : one request for both, each node with its own start", async () => {
    const nodes = [awxNode(1, 11, "running"), awxNode(2, 12, "running"), awxNode(3, 13, "successful")];
    const asked = fakeAwx(nodes, { 11: "2026-12-04T10:00:00Z", 12: "2026-12-04T10:00:05Z" });
    const graph = await Awx.getWorkflowNodes(runner, wfJob);
    const unified = asked.filter((u) => u.includes("/unified_jobs/"));
    expect(unified).toEqual(["https://awx.example.com/api/v2/unified_jobs/?id__in=11,12&page_size=2"]);
    expect(graph.map((n) => n.started)).toEqual(["2026-12-04T10:00:00Z", "2026-12-04T10:00:05Z", undefined]);
  });

  test("no node running : no request beyond the nodes' list", async () => {
    const asked = fakeAwx([awxNode(1, 11, "successful"), awxNode(2, null)]);
    const graph = await Awx.getWorkflowNodes(runner, wfJob);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/\/workflow_nodes\//);
    expect(graph.every((n) => !("started" in n))).toBe(true);
  });

  test("a uri with its own API path (AAP 2.5) asks the unified jobs there", async () => {
    const asked = fakeAwx([awxNode(1, 11, "running")], { 11: "2026-12-04T10:00:00Z" });
    await runningJobStarts({ uri: "https://aap.example.com/api/controller/v2" }, [awxNode(1, 11, "running")], {});
    expect(asked).toEqual(["https://aap.example.com/api/controller/v2/unified_jobs/?id__in=11&page_size=1"]);
  });

  test("a read that fails costs the start only, never the poll", async () => {
    vi.spyOn(axios, "get").mockImplementation(async (url) => {
      if (url.includes("/workflow_nodes/")) return { data: { results: [awxNode(1, 11, "running")], next: null } };
      throw new Error("ECONNRESET");
    });
    const graph = await Awx.getWorkflowNodes(runner, wfJob);
    expect(graph[0].status).toBe("running");
    expect(graph[0]).not.toHaveProperty("started");
  });
});
