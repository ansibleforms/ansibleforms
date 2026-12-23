/******************************************************************/
/*                                                                */
/*  A job's trace (lib/tracing.js), built once it ended from the  */
/*  marks it left : the request that launched it, the job, its    */
/*  phases in it, the steps or nodes it launched, and the tasks   */
/*  of its playbook. Real times throughout, though the spans are  */
/*  made afterwards.                                              */
/*                                                                */
/*  What is never sent : the user, the field values, the          */
/*  credentials, the hosts and the output.                        */
/*                                                                */
/******************************************************************/

// the statuses a job ends with
export const ENDED = ["success", "warning", "failed", "aborted", "rejected", "abandoned"];
// the ones a trace shows as an error ; an abort or a rejection is somebody's decision
const ERRORS = new Set(["failed", "abandoned"]);
// a job that runs others : no runner takes it, it runs from its launch
const COMPOSITE = new Set(["multistep", "workflow"]);
// a value shorter than this is not looked for in a task's name : it would hide half the words
const MIN_VALUE = 3;

/**
 * A stored JSON text, parsed.
 *
 * Args:
 *   text (string): the JSON.
 *
 * Returns:
 *   object: its value, or {} when it is none.
 */
function parse(text) {
  try {
    return JSON.parse(text) || {};
  } catch {
    return {};
  }
}

/**
 * The phases a job went through, from its marks.
 *
 * Args:
 *   marks (object[]): [{ phase, at }], in order.
 *   jobType (string): the job's type.
 *
 * Returns:
 *   object: { start, end, phases: [{ name, start, end }] }.
 */
export function phasesOf(marks, jobType) {
  const steps = marks.filter((m) => m.phase !== "response").map((m) => ({ phase: m.phase, at: Number(m.at) }));
  const start = steps[0]?.at ?? 0;
  // the last status it ended with : one given up on that ended after all ends there
  const end = Math.max(start, steps.filter((s) => ENDED.includes(s.phase)).at(-1)?.at ?? steps.at(-1)?.at ?? start);
  const phases = [];
  let open = null;
  const enter = (name, at) => {
    if (open?.name === name) return;
    if (open) phases.push({ ...open, end: Math.min(at, end) });
    open = name ? { name, start: Math.min(at, end) } : null;
  };
  let before = null;
  for (const { phase, at } of steps) {
    if (phase === "launch") enter(COMPOSITE.has(jobType) ? "run" : null, at);
    else if (phase === "approve") enter("approval", at);
    else if (phase === "queued") enter("wait for runner", at);
    else if (phase === "started") enter("run", at);
    else if (phase === "paused") enter("paused", at);
    // an approved job goes to its runner next (queued) ; any other goes on where it was
    else if (phase === "running") enter(COMPOSITE.has(jobType) || before !== "approve" ? "run" : null, at);
    else if (ENDED.includes(phase)) enter(null, at);
    before = phase;
  }
  enter(null, end);
  return { start, end, phases };
}

/**
 * The field values a user gave, as texts : what a task's name must not show.
 *
 * Args:
 *   rawFormData (string): the job's raw_form_data.
 *
 * Returns:
 *   string[]: the values, the longest first.
 */
export function fieldValues(rawFormData) {
  const values = new Set();
  const walk = (value) => {
    if (value === null || value === undefined || typeof value === "boolean") return;
    if (typeof value === "object") Object.values(value).forEach(walk);
    else if (String(value).trim().length >= MIN_VALUE) values.add(String(value).trim());
  };
  // the form's own name is stored with them, and is no value
  walk({ ...parse(rawFormData), __form__: null });
  return [...values].sort((a, b) => b.length - a.length);
}

/**
 * A playbook's tasks with their times, inside its run.
 *
 * Args:
 *   events (object[]): [{ type, task, time }], in order, time in seconds.
 *   from (number): the run's start, in ms.
 *   to (number): the job's end, in ms.
 *   values (string[]): the field values hidden in the names.
 *
 * Returns:
 *   object[]: [{ name, start, end, failed }].
 */
export function tasksOf(events, from, to, values = []) {
  const within = (ms) => Math.min(Math.max(ms, from), to);
  const tasks = [];
  let open = null;
  const close = (at) => {
    if (open) tasks.push({ name: open.name, start: open.start, end: Math.max(open.start, at), failed: open.failures > 0 });
    open = null;
  };
  for (const event of events) {
    const at = within(Number(event.time) * 1000);
    if (["failed", "unreachable", "ignored"].includes(event.type)) {
      // ignore_errors : the plugin writes the failure, then that it is ignored
      if (open) open.failures += event.type === "ignored" ? -1 : 1;
      continue;
    }
    close(at);
    if (event.type !== "task") continue;
    let name = String(event.task || "task");
    for (const value of values) name = name.split(value).join("***");
    open = { name, start: at, failures: 0 };
  }
  close(to);
  return tasks;
}

/**
 * Builds the spans of a job and of the jobs it launched.
 *
 * Args:
 *   otel (object): { api, sdk, resource }, the loaded packages.
 *   jobs (object[]): the jobs, the root first ({ id, parent_id, form, target, job_type, status, runner,
 *     runner_kind, schedule_id, check_mode, trace_id, raw_form_data, marks, tasks }).
 *
 * Returns:
 *   object[]: the finished spans.
 */
export function buildTrace({ api, sdk, resource }, jobs) {
  const { ROOT_CONTEXT, SpanKind, SpanStatusCode, TraceFlags, trace } = api;
  const [root] = jobs;
  const spans = [];
  const ids = new sdk.RandomIdGenerator();
  const provider = new sdk.TracerProvider({
    resource,
    sampler: new sdk.AlwaysOnSampler(),
    // a trace without a caller takes the id the job was given at its launch
    idGenerator: { generateTraceId: () => root.trace_id, generateSpanId: () => ids.generateSpanId() },
    spanProcessors: [{
      onStart() {},
      onEnd: (span) => spans.push(span),
      forceFlush: async () => {},
      shutdown: async () => {},
    }],
  });
  const tracer = provider.getTracer("ansibleforms");
  const error = { code: SpanStatusCode.ERROR };

  /**
   * One job : its span, its phases, its tasks, then the jobs it launched.
   *
   * Args:
   *   job (object): the job.
   *   parent (object): the context it belongs to.
   */
  const addJob = (job, parent) => {
    const { start, end, phases } = phasesOf(job.marks, job.job_type);
    // a step or a node carries the form's name too : its own tells them apart
    const span = tracer.startSpan(job.parent_id ? `step ${job.target || job.form}` : `job ${job.form}`, {
      startTime: start,
      attributes: {
        "ansibleforms.job.id": job.id,
        "ansibleforms.job.type": job.job_type || "",
        "ansibleforms.job.status": job.status,
        "ansibleforms.form": job.form || "",
        ...(job.runner ? { "ansibleforms.runner": job.runner } : {}),
        ...(job.runner_kind ? { "ansibleforms.runner.type": job.runner_kind } : {}),
        ...(job.schedule_id ? { "ansibleforms.schedule.id": job.schedule_id } : {}),
        ...(job.check_mode ? { "ansibleforms.check_mode": true } : {}),
      },
    }, parent);
    const inJob = trace.setSpan(parent, span);
    const values = fieldValues(jobs[0].raw_form_data).concat(job === jobs[0] ? [] : fieldValues(job.raw_form_data));
    const runs = phases.filter((p) => p.name === "run");
    const tasks = runs.length ? tasksOf(job.tasks || [], runs[0].start, end, values) : [];
    for (const phase of phases) {
      const phaseSpan = tracer.startSpan(phase.name, { startTime: phase.start }, inJob);
      if (phase.name === "run") {
        const inRun = trace.setSpan(inJob, phaseSpan);
        // the tasks that started in this run : one paused in between has several
        const next = runs[runs.indexOf(phase) + 1];
        for (const task of tasks.filter((t) => t.start >= phase.start && (!next || t.start < next.start))) {
          const taskSpan = tracer.startSpan(task.name, { startTime: task.start }, inRun);
          if (task.failed) taskSpan.setStatus(error);
          // one before a pause ends with its run, not at the next task after it
          taskSpan.end(Math.min(task.end, phase.end));
        }
      }
      phaseSpan.end(phase.end);
    }
    for (const child of jobs.filter((j) => j.parent_id === job.id && j.marks.length)) addJob(child, inJob);
    if (ERRORS.has(job.status)) span.setStatus(error);
    span.end(end);
  };

  const launch = parse(root.marks[0]?.detail);
  // the caller's own trace (its traceparent) goes on here
  let context = !launch.parentSpanId ? ROOT_CONTEXT : trace.setSpanContext(ROOT_CONTEXT, {
    traceId: root.trace_id, spanId: launch.parentSpanId, traceFlags: TraceFlags.SAMPLED, isRemote: true,
  });
  let request = null;
  const at = Number(root.marks[0]?.at) || 0;
  if (launch.request) {
    request = tracer.startSpan(`${launch.request.method} ${launch.request.route}`, {
      kind: SpanKind.SERVER,
      startTime: at - (Number(launch.request.before) || 0),
      attributes: { "http.request.method": launch.request.method, "http.route": launch.request.route },
    }, context);
    context = trace.setSpan(context, request);
  }
  addJob(root, context);
  if (request) {
    const answer = root.marks.find((m) => m.phase === "response");
    const status = Number(parse(answer?.detail).status) || 0;
    if (status) request.setAttribute("http.response.status_code", status);
    if (status >= 500) request.setStatus(error);
    request.end(Number(answer?.at) || at);
  }
  return spans;
}
