// OpenTelemetry tracing (lib/tracing.js, lib/traceSpans.js) : off it does nothing ; on, a launched
// job leaves its phases in the database and its whole trace is sent once, after it ended.
import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { AsyncResource } from "async_hooks";
import * as api from "@opentelemetry/api";
import * as sdk from "@opentelemetry/sdk-trace";
import { resourceFromAttributes } from "@opentelemetry/resources";

const queries = [];
let answer = () => [];
const run = vi.hoisted(() => (...args) => globalThis.runQuery(...args));
globalThis.runQuery = async (sql, params) => { queries.push({ sql, params }); return answer(sql, params) ?? []; };
vi.mock("../src/models/db.model.js", () => ({
  default: { do: run, tryDo: run, transaction: (fn) => fn(run) },
}));
const exported = [];
let exportResult = { code: 0 };
vi.mock("@opentelemetry/exporter-trace-otlp-proto", () => ({
  OTLPTraceExporter: class { export(spans, done) { exported.push(...spans); done(exportResult); } },
}));
const warnings = [];
vi.mock("../src/lib/logger.js", () => ({
  default: { debug() {}, info() {}, notice() {}, error() {}, warning: (m) => warnings.push(m) },
}));

let stop;
vi.mock("../src/lib/shutdown.js", () => ({ onShutdown: (name, fn) => { stop = fn; } }));

const { startTracing, parseTraceparent, sampled, startJobTrace, markJob, withTrace, sendEnded, cleanMarks } = await import("../src/lib/tracing.js");
const { tracingOn } = await import("../src/lib/traceCollectors.js");
const { phasesOf, tasksOf, hider, buildTrace } = await import("../src/lib/traceSpans.js");
const { requestContext, currentRequest } = await import("../src/lib/requestContext.js");

const ID = "0af7651916cd43dd8448eb211c80319c";
const SPAN = "b7ad6b7169203331";
const mark = (phase, at, detail) => ({ phase, at, detail: detail ? JSON.stringify(detail) : null });

beforeEach(() => {
  queries.length = exported.length = warnings.length = 0;
  exportResult = { code: 0 };
  answer = () => [];
  for (const name of Object.keys(process.env)) if (name.startsWith("OTEL_")) delete process.env[name];
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
});
afterEach(() => { delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT; });

describe("on and off", () => {
  test("without an endpoint, or disabled, nothing is written", async () => {
    process.env.OTEL_SDK_DISABLED = "true";
    expect(tracingOn()).toBe(false);
    delete process.env.OTEL_SDK_DISABLED;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    expect(tracingOn()).toBe(false);
    expect(await startJobTrace(1)).toBe(null);
    await markJob(1, "queued");
    expect(queries).toEqual([]);
  });

  test("an address that is no url turns it off, and says so", () => {
    for (const bad of ["http//collector:4318", "collector:4318", "nonsense", "http://"]) {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = bad;
      expect(tracingOn(), bad).toBe(false);
      startTracing();
    }
    expect(warnings).toHaveLength(4);
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "https://collector.example.com/otlp";
    expect(tracingOn()).toBe(true);
  });

  test("a database that fails never fails the launch", async () => {
    answer = () => { throw new Error("gone"); };
    expect(await startJobTrace(1)).toBe(null);
    await expect(markJob(1, "queued")).resolves.toBeUndefined();
  });

  test("a database that does not answer holds a job 2 seconds at most", async () => {
    vi.useFakeTimers();
    try {
      answer = () => new Promise(() => {});
      const work = Promise.all([startJobTrace(1), startJobTrace(2, 1), markJob(1, "queued")]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await work).toEqual([null, null, undefined]);
      // 2 seconds in all, whichever query is the slow one
      answer = (sql) => (/^SELECT/.test(sql) ? new Promise((resolve) => setTimeout(() => resolve([{ id: 1, trace_id: ID }]), 1900)) : new Promise(() => {}));
      const step = Promise.all([startJobTrace(2, 1), markJob(1, "queued")]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await step).toEqual([null, undefined]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the sampler", () => {
  test("the standard names, the caller's decision followed when parentbased", () => {
    const low = "0".repeat(19) + "0000000000001";
    const high = "0".repeat(19) + "fffffffffffff";
    expect(sampled(high)).toBe(true);
    expect(sampled(ID, { sampled: false })).toBe(false);
    process.env.OTEL_TRACES_SAMPLER = "always_on";
    expect(sampled(ID, { sampled: false })).toBe(true);
    process.env.OTEL_TRACES_SAMPLER = "always_off";
    expect(sampled(ID)).toBe(false);
    process.env.OTEL_TRACES_SAMPLER = "parentbased_traceidratio";
    process.env.OTEL_TRACES_SAMPLER_ARG = "0.5";
    expect(sampled(low)).toBe(true);
    expect(sampled(high)).toBe(false);
    expect(sampled(high, { sampled: true })).toBe(true);
    process.env.OTEL_TRACES_SAMPLER_ARG = "0";
    expect(sampled(low)).toBe(false);
  });

  test("a job not kept leaves nothing", async () => {
    process.env.OTEL_TRACES_SAMPLER = "always_off";
    expect(await startJobTrace(1)).toBe(null);
    expect(queries).toEqual([]);
  });
});

describe("the launch", () => {
  test("a traceparent is read, a wrong one is not", () => {
    expect(parseTraceparent(`00-${ID}-${SPAN}-01`)).toEqual({ traceId: ID, spanId: SPAN, sampled: true });
    for (const bad of ["", "nonsense", `ff-${ID}-${SPAN}-01`, `00-${"0".repeat(32)}-${SPAN}-01`, `00-${ID}-${SPAN}-01-more`]) {
      expect(parseTraceparent(bad)).toBe(null);
    }
  });

  let timer;
  test("in a request : the caller's trace, the request, and its answer once it is sent", async () => {
    let finish;
    let close;
    const res = { statusCode: 200, setHeader() {}, on: (e, fn) => { if (e === "finish") finish = fn; else close = fn; } };
    const req = { headers: { traceparent: `00-${ID}-${SPAN}-01` }, method: "POST", originalUrl: "/api/v2/job?x=secret" };
    await new Promise((resolve) => requestContext(req, res, async () => {
      expect(await startJobTrace(7)).toBe(ID);
      resolve();
      // a timer this request started, once it is over : its jobs are their own
      timer = async () => startJobTrace(9);
      timer = AsyncResource.bind(timer);
    }));
    expect(queries[0].sql).toMatch(/INSERT INTO .*job_trace_marks/);
    const detail = JSON.parse(queries[0].params[1]);
    expect(detail).toMatchObject({ parentSpanId: SPAN, request: { method: "POST", route: "/api/v2/job" } });
    expect(queries[1].params).toEqual([ID, 7]);
    answer = (sql) => (/^SELECT id/.test(sql) ? [{ id: 1 }] : []);
    finish();
    await new Promise((r) => setTimeout(r, 5));
    expect(queries.at(-1).params).toEqual([7, "response", null, JSON.stringify({ status: 200 })]);
    close();
    const later = await timer();
    expect(later).toMatch(/^[0-9a-f]{32}$/);
    expect(later).not.toBe(ID);
    expect(queries.at(-2).params).toEqual([9, '{"environment":true}']);
  });

  test("a step is part of its parent's trace, and has none when the parent has none", async () => {
    answer = (sql) => (/JOIN .*phase='launch'/.test(sql) ? [{ trace_id: ID }] : []);
    expect(await startJobTrace(8, 7)).toBe(ID);
    answer = (sql) => (/JOIN .*phase='launch'/.test(sql) ? [{ trace_id: null }] : []);
    expect(await startJobTrace(9, 7)).toBe(null);
  });

  test("the trace id is on the launch's log context only", () => {
    withTrace(ID, () => expect(currentRequest().traceId).toBe(ID));
    withTrace(null, () => expect(currentRequest()).toBe(null));
  });
});

describe("the phases", () => {
  const names = (r) => r.phases.map((p) => [p.name, p.start, p.end]);
  test("an approval, the wait for a runner, a run paused in between", () => {
    const r = phasesOf([mark("launch", 10), mark("response", 11), mark("approve", 20), mark("running", 100), mark("queued", 101),
      mark("started", 150), mark("paused", 200), mark("running", 300), mark("success", 400)], "ansible");
    expect(r).toMatchObject({ start: 10, end: 400 });
    expect(names(r)).toEqual([["approval", 20, 100], ["wait for runner", 101, 150], ["run", 150, 200], ["paused", 200, 300], ["run", 300, 400]]);
  });

  test("a workflow runs from its launch, and goes on after a rejected node", () => {
    const r = phasesOf([mark("launch", 0), mark("approve", 5), mark("rejected", 8), mark("running", 9), mark("failed", 20)], "workflow");
    expect(names(r)).toEqual([["run", 0, 5], ["approval", 5, 8], ["run", 9, 20]]);
  });

  test("a job given up on that ended after all ends there", () => {
    expect(phasesOf([mark("launch", 0), mark("started", 1), mark("abandoned", 5), mark("running", 6), mark("success", 9)], "awx").end).toBe(9);
    // its runner went on all the while : one run
    expect(phasesOf([mark("launch", 0), mark("started", 1), mark("abandoned", 5), mark("success", 9)], "ansible").phases).toEqual([{ name: "run", start: 1, end: 9 }]);
  });

  test("resumed from its checkpoints, it waits for its runner again", () => {
    const r = phasesOf([mark("launch", 0), mark("queued", 1), mark("started", 2), mark("paused", 5), mark("running", 20), mark("queued", 21), mark("started", 90), mark("success", 99)], "ansible");
    expect(names(r)).toEqual([["wait for runner", 1, 2], ["run", 2, 5], ["paused", 5, 20], ["wait for runner", 21, 90], ["run", 90, 99]]);
  });

  test("the wait noted just after a quick runner took the job is none", () => {
    const r = phasesOf([mark("launch", 0), mark("started", 5), mark("queued", 6), mark("success", 99)], "ansible");
    expect(names(r)).toEqual([["run", 5, 99]]);
  });

  test("a mark written after the end never makes a phase end before it starts", () => {
    const r = phasesOf([mark("launch", 0), mark("queued", 1), mark("success", 5), mark("started", 6)], "ansible");
    expect(r.phases.every((p) => p.end >= p.start)).toBe(true);
  });
});

describe("the tasks", () => {
  test("inside the run, a failed one marked, a field value hidden in the name", () => {
    const values = hider([{ raw_form_data: JSON.stringify({ __form__: "Start", vm: "web-prod-01", size: 2, on: true, more: [{ ip: "10.0.0.5" }] }) }]);
    const tasks = tasksOf([{ type: "play", time: 0.5 }, { type: "task", task: "Create web-prod-01", time: 0.9 }, { type: "failed", time: 2 },
      { type: "task", task: "Start", time: 3 }, { type: "failed", time: 4 }, { type: "ignored", time: 4 }, { type: "stats", time: 99 }], 1000, 5000, values);
    expect(tasks).toEqual([
      { name: "Create ***", start: 1000, end: 3000, failed: true },
      { name: "Start", start: 3000, end: 5000, failed: false },
    ]);
  });

  test("hidden in a name : a schedule's extravars and the hosts, the longest first, a host as a word", () => {
    const hide = hider([
      { raw_form_data: '{"__form__":"New user"}', extravars: '{"username":"jdoe","__playbook__":"site.yml","team":{"name":"a.b"}}', hosts: ["db", "jdoe-laptop"] },
      { raw_form_data: "broken", extravars: null },
    ]);
    expect(hide("Create jdoe on jdoe-laptop")).toBe("Create *** on ***");
    expect(hide("Send feedback to db, axb and a.b")).toBe("Send feedback to ***, axb and ***");
    expect(hide("Run site.yml for New user")).toBe("Run site.yml for New user");
    expect(hider([])("as it is")).toBe("as it is");
  });

  test("asked for known names, it hides the same", () => {
    const job = { raw_form_data: '{"vm":"web-01"}', hosts: ["db", "other"] };
    const names = ["Create web-01 on db", "Feedback"];
    expect(names.map(hider([job], names))).toEqual(names.map(hider([job])));
    expect(names.map(hider([job], names))).toEqual(["Create *** on ***", "Feedback"]);
  });

  test("a value of any length or in any number breaks nothing, and shows nothing", () => {
    const long = "secret line ".repeat(8000);
    const hide = hider([{ raw_form_data: JSON.stringify({ cert: long, name: "(jdoe" }), hosts: ["h1"] }]);
    expect(hide("Add (jdoe to h1")).toBe("Add *** to ***");
    expect(hide(`Write ${long}`.slice(0, 500))).toBe("***");
    const many = hider([{ extravars: JSON.stringify({ rows: Array.from({ length: 6000 }, (v, i) => `value ${i}`) }) }]);
    expect(many("Add value 1")).toBe("***");
  });
});

const jobs = () => [
  { id: 1, parent_id: null, form: "Deploy", job_type: "multistep", status: "failed", runner: null, trace_id: ID, user: "alice",
    raw_form_data: JSON.stringify({ host: "db-secret" }), tasks: [],
    marks: [mark("launch", 1000, { parentSpanId: SPAN, request: { method: "POST", route: "/api/v2/job", before: 100 } }), mark("response", 1050, { status: 200 }), mark("failed", 9000)] },
  { id: 2, parent_id: 1, form: "Deploy", target: "Prepare", job_type: "ansible", status: "failed", runner: "rte-1", runner_kind: "rte", trace_id: ID, raw_form_data: null,
    tasks: [{ type: "task", task: "Reach db-secret", time: 4 }, { type: "unreachable", time: 5 }],
    marks: [mark("launch", 2000, {}), mark("queued", 2100), mark("started", 3000), mark("failed", 8000)] },
];

describe("the trace", () => {
  test("one trace : the request, the job, its step, the step's phases and tasks", () => {
    const spans = buildTrace({ api, sdk, resource: resourceFromAttributes({ "service.name": "ansibleforms" }) }, jobs());
    const byName = (n) => spans.find((s) => s.name === n);
    expect(spans.every((s) => s.spanContext().traceId === ID)).toBe(true);
    const parentOf = (s) => spans.find((p) => p.spanContext().spanId === s.parentSpanContext?.spanId)?.name;
    const request = byName("POST /api/v2/job");
    expect(request.parentSpanContext.spanId).toBe(SPAN);
    expect(request.attributes["http.response.status_code"]).toBe(200);
    expect(spans.map((s) => [s.name, parentOf(s)])).toEqual(expect.arrayContaining([
      ["job Deploy", "POST /api/v2/job"], ["step Prepare", "job Deploy"], ["wait for runner", "step Prepare"], ["run", "step Prepare"], ["run", "job Deploy"], ["Reach ***", "run"],
    ]));
    expect(byName("Reach ***").status.code).toBe(api.SpanStatusCode.ERROR);
    // what never leaves
    expect(JSON.stringify(spans.map((s) => [s.name, s.attributes]))).not.toMatch(/alice|db-secret/);
  });

  test("a launch without a caller keeps the id the job shows", () => {
    const [root] = jobs();
    root.marks[0] = mark("launch", 1000, {});
    const spans = buildTrace({ api, sdk, resource: resourceFromAttributes({}) }, [root]);
    expect(spans.at(-1).spanContext().traceId).toBe(ID);
    expect(spans.at(-1).parentSpanContext).toBeUndefined();
  });
});

describe("sending", () => {
  const NOW = 10000000;
  const serve = ({ claimed = 1, ended = [{ id: 1 }], last = [], children = [] } = {}) => (sql) => {
    if (/NOT EXISTS/.test(sql)) return ended.map((e) => ({ status: "failed", job_type: "multistep", now_ms: NOW, end_ms: null, trace_id: ID, ...e }));
    if (/phase<>'response'/.test(sql)) return ended.map((e) => ({ job_id: e.id, phase: e.status || "failed", at: 9000 })).concat(last);
    if (/WHERE id=\?$/.test(sql)) return [{ ...jobs()[0], marks: undefined, tasks: undefined }];
    if (/WHERE parent_id IN/.test(sql)) return children.splice(0);
    if (/^SELECT job_id, phase/.test(sql)) return jobs()[0].marks.map((m) => ({ job_id: 1, ...m }));
    if (/^DELETE/.test(sql)) return { affectedRows: claimed };
    return [];
  };

  test("sent once : the node that removes the first mark sends it", async () => {
    answer = serve();
    expect(await sendEnded()).toBe(1);
    expect(exported.length).toBeGreaterThan(1);
    exported.length = 0;
    answer = serve({ claimed: 0 });
    expect(await sendEnded()).toBe(0);
    expect(exported).toEqual([]);
  });

  test("ended by something that writes no marks : its end is noted, sent at the next pass", async () => {
    answer = serve({ ended: [{ id: 1, status: "failed" }], last: [{ job_id: 1, phase: "running", at: 9500 }] });
    const noted = async (end) => {
      const serving = answer;
      answer = (sql) => (/^SELECT id/.test(sql) ? [{ id: 1 }] : /NOT EXISTS/.test(sql) ? serving(sql).map((r) => ({ ...r, end_ms: end })) : serving(sql));
      expect(await sendEnded()).toBe(0);
      answer = serving;
      return queries.at(-1).params;
    };
    // now ; the job's own end ; one from before its last phase is no end of it
    expect(await noted(null)).toEqual([1, "failed", NOW, null]);
    expect(await noted(20000)).toEqual([1, "failed", 20000, null]);
    expect(await noted(1000)).toEqual([1, "failed", NOW, null]);
    expect(exported).toEqual([]);
  });

  test("an abandoned job, and a workflow whose node was rejected, wait : they may go on", async () => {
    for (const [status, wait] of [["abandoned", 600000], ["rejected", 60000]]) {
      const at = (now) => serve({ ended: [{ id: 1, status, job_type: "workflow", now_ms: now }] });
      answer = at(9000 + wait - 1);
      expect(await sendEnded()).toBe(0);
      answer = at(9000 + wait);
      expect(await sendEnded()).toBe(1);
    }
  });

  test("a long playbook : its last task shown ends where the next one starts", async () => {
    const serving = serve();
    const events = Array.from({ length: 1001 }, (v, i) => ({ type: "task", task: `Task ${i}`, time: 1 + i / 1000 }));
    answer = (sql) => {
      if (/SELECT type, task/.test(sql)) return events;
      if (/^SELECT job_id, phase, at, detail/.test(sql)) return [mark("launch", 1000, {}), mark("started", 1000), mark("failed", 9000)].map((m) => ({ job_id: 1, ...m }));
      return serving(sql).map?.((r) => ({ ...r, job_type: "ansible" })) ?? serving(sql);
    };
    expect(await sendEnded()).toBe(1);
    const tasks = exported.filter((s) => /^Task/.test(s.name));
    expect(tasks).toHaveLength(1000);
    expect(tasks.at(-1).name).toBe("Task 999");
    expect(Math.round(tasks.at(-1).duration[0] * 1000 + tasks.at(-1).duration[1] / 1e6)).toBe(1);
  });

  test("not while a step of a step still runs", async () => {
    answer = serve({ children: [{ id: 2, parent_id: 1, status: "running" }] });
    expect(await sendEnded()).toBe(0);
    expect(queries.some((q) => /^DELETE/.test(q.sql))).toBe(false);
  });

  test("marks nothing will send any more are removed", async () => {
    answer = (sql) => (/p.id IS NULL/.test(sql) ? [{ id: 5 }, { id: 6 }] : []);
    expect(await cleanMarks()).toBe(2);
    expect(queries.at(-1).params).toEqual([[5, 6]]);
  });

  test("a trace that cannot be built : said without what it holds, the other jobs sent", async () => {
    const serving = serve({ ended: [{ id: 1 }, { id: 2 }] });
    let broken = true;
    answer = (sql) => {
      const rows = serving(sql);
      if (!broken || !/WHERE id=\?$/.test(sql)) return rows;
      broken = false;
      return rows.map((r) => ({ ...r, get form() { throw new TypeError("db-secret"); } }));
    };
    expect(await sendEnded()).toBe(1);
    expect(warnings).toEqual(["OpenTelemetry: the trace of job 1 could not be built (TypeError)"]);
  });

  test("a collector that does not answer : one warning, the other jobs kept for the next pass", async () => {
    exportResult = { code: 1, error: new Error("ECONNREFUSED") };
    answer = serve({ ended: [{ id: 1 }, { id: 2 }] });
    expect(await sendEnded()).toBe(0);
    expect(queries.filter((q) => /^DELETE.*phase='launch'/.test(q.sql))).toHaveLength(1);
    await sendEnded();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/ECONNREFUSED/);
  });

  test("a stop waits 3 seconds at most for a collector that hangs", async () => {
    // a process of its own : another test started this one's
    vi.resetModules();
    const { startTracing } = await import("../src/lib/tracing.js");
    vi.useFakeTimers();
    try {
      // a pass that never ends
      answer = () => new Promise(() => {});
      startTracing();
      await vi.advanceTimersByTimeAsync(10000);
      let stopped = false;
      stop().then(() => { stopped = true; });
      await vi.advanceTimersByTimeAsync(2900);
      expect(stopped).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(stopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
