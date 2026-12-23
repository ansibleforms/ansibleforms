/******************************************************************/
/*                                                                */
/*  OpenTelemetry tracing : one trace per launched job, from the  */
/*  request (or the schedule) that launched it to its end, with   */
/*  the time each phase took - its approval, the wait for a       */
/*  runner, the run, a pause. Off unless                          */
/*  OTEL_EXPORTER_OTLP_ENDPOINT is set : no OpenTelemetry package */
/*  is loaded then, and no query is made.                         */
/*                                                                */
/*  How : each change of phase is a row (job_trace_marks), at the */
/*  database's own clock, so the nodes' clocks do not matter and  */
/*  a restart loses nothing. Once the job ended, one node reads   */
/*  its rows, builds the whole trace with its real times          */
/*  (lib/traceSpans.js), sends it and removes them.               */
/*                                                                */
/*  Nothing here may hold or fail a job : every function that a   */
/*  job calls catches its own errors, and waits 2 seconds at most.*/
/*                                                                */
/******************************************************************/
import { randomBytes } from "crypto";
import mysql from "../models/db.model.js";
import logger from "./logger.js";
import { currentRequest, runInContext } from "./requestContext.js";
import { onShutdown } from "./shutdown.js";
import { appVersion } from "./version.js";
import { ENDED, buildTrace } from "./traceSpans.js";

// how often a node looks for ended jobs to send
const EXPORT_MS = 10000;
// how many traces one pass sends at most
const PASS_LIMIT = 50;
// an abandoned job may be followed again (lib/jobResume.js) : its trace waits this long
const ABANDONED_WAIT_MS = 10 * 60 * 1000;
// a workflow whose approval node was rejected goes on : its status is only passing
const REJECTED_WAIT_MS = 60 * 1000;
// spans sent in one request
const BATCH = 512;
// what a stop waits for a trace being sent
const STOP_MS = 3000;
// one warning a minute about a collector that does not answer
const WARN_EVERY_MS = 60000;
// a playbook's events read for the tasks its trace shows
const MAX_TASKS = 1000;

// the longest a job waits for a mark to be written
const MARK_MS = 2000;
// ended jobs looked at in one pass, among them the ones that still wait
const LOOK_LIMIT = 500;
// every how many passes the marks nothing will send any more are removed (5 minutes)
const CLEAN_EVERY = 30;

// a moment of the database in unix milliseconds : from its UTC clock, so an hour that comes twice
// (the end of the summer time) is no problem
const msOf = (moment) => `(TIMESTAMPDIFF(MICROSECOND, '1970-01-01', ${moment}) DIV 1000)`;
const NOW_MS = msOf("UTC_TIMESTAMP(3)");

/**
 * Waits for work of the tracing a job goes through, a short while at most : a database that does not
 * answer never holds the job.
 *
 * Args:
 *   work (Promise): the work.
 *
 * Returns:
 *   Promise<any>: what it gives.
 *
 * Raises:
 *   Error: it failed, or took too long.
 */
async function shortly(work) {
  let timeout;
  const late = new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error("the database did not answer in time")), MARK_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Whether the collector's address is one : the exporter takes localhost for one it cannot read,
 * without a word.
 *
 * Args:
 *   endpoint (string): OTEL_EXPORTER_OTLP_ENDPOINT.
 *
 * Returns:
 *   boolean: true for an http or https url.
 */
function isCollectorUrl(endpoint) {
  return /^https?:\/\//i.test(endpoint) && URL.canParse(endpoint);
}

/**
 * Whether tracing is on : a valid OTLP endpoint is set and the SDK is not disabled.
 *
 * Returns:
 *   boolean: true when jobs are traced.
 */
export function tracingOn() {
  return isCollectorUrl(String(process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").trim()) &&
    String(process.env.OTEL_SDK_DISABLED || "").trim().toLowerCase() !== "true";
}

// ---------------------------------------------------------------------------------------------
// The trace's id and whether it is kept
// ---------------------------------------------------------------------------------------------

/**
 * Reads a W3C traceparent header.
 *
 * Args:
 *   header (string): 00-<trace id>-<span id>-<flags>.
 *
 * Returns:
 *   object|null: { traceId, spanId, sampled }, or null when it is none.
 */
export function parseTraceparent(header) {
  const m = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/.exec(String(header || "").trim());
  if (!m || m[1] === "ff" || (m[1] === "00" && m[5])) return null;
  if (/^0+$/.test(m[2]) || /^0+$/.test(m[3])) return null;
  return { traceId: m[2], spanId: m[3], sampled: (parseInt(m[4], 16) & 1) === 1 };
}

/**
 * Whether a trace is kept (OTEL_TRACES_SAMPLER, OTEL_TRACES_SAMPLER_ARG) : the standard names, read
 * here because the packages used do not read them.
 *
 * Args:
 *   traceId (string): the trace.
 *   parent (object|null): the caller's traceparent, parsed.
 *
 * Returns:
 *   boolean: true when it is sent.
 */
export function sampled(traceId, parent = null) {
  const name = String(process.env.OTEL_TRACES_SAMPLER || "parentbased_always_on").trim().toLowerCase();
  if (name.startsWith("parentbased_") && parent) return parent.sampled;
  const root = name.replace(/^parentbased_/, "");
  if (root === "always_off") return false;
  if (root !== "traceidratio") return true;
  const arg = String(process.env.OTEL_TRACES_SAMPLER_ARG ?? "").trim();
  const ratio = arg === "" ? 1 : Number(arg);
  if (!Number.isFinite(ratio) || ratio >= 1) return true;
  // from the id's own low bits : the same trace always gets the same answer
  return parseInt(traceId.slice(-13), 16) / 2 ** 52 < ratio;
}

// ---------------------------------------------------------------------------------------------
// The marks a job leaves
// ---------------------------------------------------------------------------------------------

/**
 * Starts a job's trace as it is launched : its id on the job (jobs.trace_id) and its first mark. A
 * step or a node belongs to its parent's trace, and has one only when the parent has.
 *
 * Args:
 *   jobId (number): the job.
 *   parentId (number|null): the multistep or workflow it is part of.
 *
 * Returns:
 *   Promise<string|null>: the trace id, or null when the job is not traced.
 */
export async function startJobTrace(jobId, parentId = null) {
  if (!tracingOn()) return null;
  try {
    if (parentId) {
      // only while the parent's own first mark is there : a trace sent already takes no more
      return await shortly((async () => {
        const rows = await mysql.tryDo(
          "SELECT j.trace_id FROM AnsibleForms.`jobs` j JOIN AnsibleForms.`job_trace_marks` m ON m.job_id=j.id AND m.phase='launch' WHERE j.id=?",
          [parentId]
        );
        const traceId = rows?.[0]?.trace_id || null;
        if (traceId) await firstMark(jobId, traceId, {});
        return traceId;
      })());
    }
    // a request answered long ago launches nothing : a timer it started does
    const context = currentRequest()?.http;
    const http = context && !context.over ? context : null;
    const parent = parseTraceparent(http?.traceparent);
    const traceId = parent?.traceId || randomBytes(16).toString("hex");
    if (!sampled(traceId, parent)) return null;
    await shortly(firstMark(jobId, traceId, {
      ...(parent ? { parentSpanId: parent.spanId } : {}),
      // the request : how long before the launch it came in, as this node's clock measured it
      ...(http ? { request: { method: http.method, route: http.route, before: Date.now() - http.startedAt } } : {}),
    }));
    // its answer comes after the launch : a mark of its own
    if (http) http.onEnd = (status) => markJob(jobId, "response", { status });
    return traceId;
  } catch (err) {
    logger.debug(`Job ${jobId}: its trace could not be started: ${err.message}`);
    return null;
  }
}

/**
 * Writes a job's trace id and its first mark.
 *
 * Args:
 *   jobId (number): the job.
 *   traceId (string): the trace.
 *   detail (object): what launched it.
 *
 * Returns:
 *   Promise<void>
 */
async function firstMark(jobId, traceId, detail) {
  await mysql.tryDo(
    `INSERT INTO AnsibleForms.\`job_trace_marks\` (job_id, phase, at, detail) VALUES (?, 'launch', ${NOW_MS}, ?)`,
    [jobId, JSON.stringify(detail)]
  );
  await mysql.tryDo("UPDATE AnsibleForms.`jobs` SET trace_id=? WHERE id=?", [traceId, jobId]);
}

/**
 * Notes that a job entered a phase, now. Nothing for a job without a trace.
 *
 * Args:
 *   jobId (number): the job.
 *   phase (string): queued, started, or the status it moved to.
 *   detail (object|null): more about it.
 *   at (number|null): when, in unix milliseconds ; none : now.
 *
 * Returns:
 *   Promise<void>: never throws.
 */
export async function markJob(jobId, phase, detail = null, at = null) {
  if (!tracingOn()) return;
  try {
    await shortly((async () => {
      // only while its first mark is there : not traced, or sent already, writes nothing. Two
      // statements : an INSERT ... SELECT on the same table fails under load on MariaDB (1467)
      const first = await mysql.tryDo("SELECT id FROM AnsibleForms.`job_trace_marks` WHERE job_id=? AND phase='launch' LIMIT 1", [jobId]);
      if (!first?.length) return;
      await mysql.tryDo(
        `INSERT INTO AnsibleForms.\`job_trace_marks\` (job_id, phase, at, detail) VALUES (?, ?, COALESCE(?, ${NOW_MS}), ?)`,
        [jobId, phase, at, detail ? JSON.stringify(detail) : null]
      );
    })());
  } catch (err) {
    logger.debug(`Job ${jobId}: its trace misses the phase ${phase}: ${err.message}`);
  }
}

/**
 * Runs a launch with its trace id on the log lines it writes (LOG_FORMAT=json).
 *
 * Args:
 *   traceId (string|null): the trace ; none runs it as it is.
 *   fn (function): the work.
 *
 * Returns:
 *   any: what fn returns.
 */
export function withTrace(traceId, fn) {
  return traceId ? runInContext({ traceId }, fn) : fn();
}

// ---------------------------------------------------------------------------------------------
// Sending the traces of the ended jobs
// ---------------------------------------------------------------------------------------------

let otel = null;
let timer = null;
let pass = null;
let stopping = false;
let warnedAt = 0;
let passes = 0;

/**
 * Loads the OpenTelemetry packages and builds the exporter, once.
 *
 * Returns:
 *   Promise<object>: { api, sdk, exporter, resource }.
 */
async function load() {
  if (otel) return otel;
  const [api, sdk, { OTLPTraceExporter }, res] = await Promise.all([
    import("@opentelemetry/api"),
    import("@opentelemetry/sdk-trace"),
    import("@opentelemetry/exporter-trace-otlp-proto"),
    import("@opentelemetry/resources"),
  ]);
  // OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES win over the app's own name
  const resource = res
    .resourceFromAttributes({ "service.name": "ansibleforms", "service.version": appVersion })
    .merge(res.detectResources({ detectors: [res.envDetector] }));
  otel = { api, sdk, resource, exporter: new OTLPTraceExporter() };
  return otel;
}

/**
 * Says that traces do not reach the collector, once a minute at most.
 *
 * Args:
 *   err (Error): why.
 */
function warnNotSent(err) {
  if (Date.now() - warnedAt < WARN_EVERY_MS) return;
  warnedAt = Date.now();
  logger.warning(`OpenTelemetry: a trace could not be sent to the collector: ${err?.message || err || "unknown error"}`);
}

/**
 * Sends spans to the collector.
 *
 * Args:
 *   spans (object[]): the finished spans.
 *
 * Returns:
 *   Promise<void>: rejects when the collector did not take them.
 */
async function send(spans) {
  const { exporter } = await load();
  for (let i = 0; i < spans.length; i += BATCH) {
    await new Promise((resolve, reject) => {
      exporter.export(spans.slice(i, i + BATCH), (result) => (result.code === 0 ? resolve() : reject(result.error || new Error("refused"))));
    });
  }
}

/**
 * The ended jobs whose trace can be sent : their steps ended too, and long enough ago for one that may
 * go on (abandoned, or a workflow whose node was rejected).
 *
 * Returns:
 *   Promise<object[]>: { id, status, endAt, endedAt } : endAt null when no mark says when it ended,
 *     endedAt then the time to note.
 */
async function findEnded() {
  const rows = await mysql.do(
    `SELECT j.id, j.status, j.job_type, ${NOW_MS} AS now_ms, ${msOf("j.`end`")} AS end_ms
     FROM AnsibleForms.\`job_trace_marks\` m JOIN AnsibleForms.\`jobs\` j ON j.id=m.job_id
     WHERE m.phase='launch' AND j.parent_id IS NULL AND j.status IN (?)
       AND NOT EXISTS (SELECT 1 FROM AnsibleForms.\`jobs\` c WHERE c.parent_id=j.id AND c.status IN ('running','paused','approve'))
     ORDER BY j.id LIMIT ?`,
    [ENDED, LOOK_LIMIT]
  );
  if (!rows.length) return [];
  const marks = await mysql.do(
    "SELECT job_id, phase, at FROM AnsibleForms.`job_trace_marks` WHERE job_id IN (?) AND phase<>'response' ORDER BY at, id",
    [rows.map((r) => r.id)]
  );
  // the last phase of each : an earlier end of a job that went on since is not its end
  const last = new Map(marks.map((m) => [m.job_id, { phase: m.phase, at: Number(m.at) }]));
  const ended = [];
  for (const { id, status, job_type: type, now_ms: now, end_ms: end } of rows) {
    const mark = last.get(id);
    if (mark?.phase !== status) {
      // the job's own end when it has one, never before its last phase nor after now
      const endedAt = Math.max(Math.min(end === null ? Number(now) : Number(end), Number(now)), mark?.at || 0);
      ended.push({ id, status, endAt: null, endedAt });
      continue;
    }
    const wait = status === "abandoned" ? ABANDONED_WAIT_MS : status === "rejected" && type === "workflow" ? REJECTED_WAIT_MS : 0;
    if (Number(now) - mark.at >= wait) ended.push({ id, status, endAt: mark.at });
  }
  return ended.slice(0, PASS_LIMIT);
}

/**
 * Removes the marks nothing will send any more : of a step launched just as its parent's trace was
 * sent.
 *
 * Returns:
 *   Promise<number>: the marks removed.
 */
export async function cleanMarks() {
  const rows = await mysql.do(
    `SELECT m.id FROM AnsibleForms.\`job_trace_marks\` m JOIN AnsibleForms.\`jobs\` j ON j.id=m.job_id
     LEFT JOIN AnsibleForms.\`job_trace_marks\` p ON p.job_id=COALESCE(j.parent_id, j.id) AND p.phase='launch'
     WHERE p.id IS NULL LIMIT 1000`
  );
  if (!rows.length) return 0;
  await mysql.do("DELETE FROM AnsibleForms.`job_trace_marks` WHERE id IN (?)", [rows.map((r) => r.id)]);
  return rows.length;
}

/**
 * Reads a job and the jobs it launched, with their marks and their playbooks' tasks.
 *
 * Args:
 *   rootId (number): the job.
 *
 * Returns:
 *   Promise<object[]|null>: the jobs, the root first ({ ..., marks, tasks, hosts }) ; null when one of
 *     them still runs.
 */
async function readTree(rootId) {
  const fields = "id, parent_id, form, target, job_type, status, runner, runner_kind, schedule_id, check_mode, trace_id, raw_form_data, extravars";
  const jobs = await mysql.do(`SELECT ${fields} FROM AnsibleForms.\`jobs\` WHERE id=?`, [rootId]);
  for (let ids = [rootId]; ids.length; ) {
    const children = await mysql.do(`SELECT ${fields} FROM AnsibleForms.\`jobs\` WHERE parent_id IN (?) AND trace_id IS NOT NULL ORDER BY id`, [ids]);
    if (children.some((c) => !ENDED.includes(c.status))) return null;
    jobs.push(...children);
    ids = children.map((c) => c.id);
  }
  const all = jobs.map((j) => j.id);
  const marks = await mysql.do("SELECT job_id, phase, at, detail FROM AnsibleForms.`job_trace_marks` WHERE job_id IN (?) ORDER BY at, id", [all]);
  for (const job of jobs) {
    job.marks = marks.filter((m) => m.job_id === job.id);
    job.tasks = [];
    job.hosts = [];
    if (job.job_type !== "ansible") continue;
    job.tasks = await mysql.do(
      "SELECT type, task, `time` FROM AnsibleForms.`job_events` WHERE job_id=? AND type IN ('play','task','failed','unreachable','ignored','stats') AND `time` IS NOT NULL ORDER BY `order` LIMIT ?",
      [job.id, MAX_TASKS + 1]
    );
    // more than that : the next one only ends the last task shown
    if (job.tasks.length > MAX_TASKS) job.tasks[MAX_TASKS] = { ...job.tasks[MAX_TASKS], type: "stats" };
    const hosts = await mysql.do("SELECT DISTINCT host FROM AnsibleForms.`job_events` WHERE job_id=? AND host IS NOT NULL", [job.id]);
    job.hosts = hosts.map((h) => h.host);
  }
  return jobs;
}

/**
 * Sends the trace of each ended job, once : the node that removes a job's first mark sends it. One
 * the collector does not take is lost, and the pass stops there : the others wait for the next one.
 *
 * Returns:
 *   Promise<number>: the traces sent.
 */
export async function sendEnded() {
  let sent = 0;
  for (const { id, status, endAt, endedAt } of await findEnded()) {
    if (stopping) break;
    if (endAt === null) {
      // ended by a sweep or by a runner that writes no marks : its end is noted, sent at the next pass
      await markJob(id, status, null, endedAt);
      continue;
    }
    const jobs = await readTree(id);
    // a step of a step may still run
    if (!jobs) continue;
    // all of its marks or none : what is left of a half removed trace would never be sent
    const claimed = await mysql.transaction(async (query) => {
      const claim = await query("DELETE FROM AnsibleForms.`job_trace_marks` WHERE job_id=? AND phase='launch'", [id]);
      if (!claim?.affectedRows) return false;
      await query("DELETE FROM AnsibleForms.`job_trace_marks` WHERE job_id IN (?)", [jobs.map((j) => j.id)]);
      return true;
    });
    if (!claimed) continue;
    let spans;
    try {
      spans = buildTrace(await load(), jobs);
    } catch (err) {
      // its name only : a message may quote what the job ran with
      logger.warning(`OpenTelemetry: the trace of job ${id} could not be built (${err?.name || "Error"})`);
      continue;
    }
    try {
      await send(spans);
      sent += 1;
    } catch (err) {
      warnNotSent(err);
      break;
    }
  }
  return sent;
}

/**
 * Starts sending the traces of ended jobs from this node, when tracing is on. Every node that has
 * it on does : a job is still sent once.
 */
export function startTracing() {
  const endpoint = String(process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").trim();
  if (endpoint && !isCollectorUrl(endpoint)) {
    logger.warning("OpenTelemetry: OTEL_EXPORTER_OTLP_ENDPOINT is no http or https url, no job is traced");
  }
  if (!tracingOn() || timer) return;
  const protocol = String(process.env.OTEL_EXPORTER_OTLP_PROTOCOL || "").trim();
  if (protocol && protocol !== "http/protobuf") {
    logger.warning(`OpenTelemetry: the protocol ${protocol} is not supported, http/protobuf is used`);
  }
  logger.notice("OpenTelemetry: the trace of each launched job is sent to the collector (OTEL_EXPORTER_OTLP_ENDPOINT)");
  timer = setInterval(() => {
    // a slow collector : never two passes at once
    if (pass) return;
    pass = sendEnded()
      .then(() => (passes++ % CLEAN_EVERY === 0 ? cleanMarks() : 0))
      .catch((err) => logger.debug(`OpenTelemetry: ${err.message}`))
      .finally(() => { pass = null; });
  }, EXPORT_MS);
  timer.unref?.();
  onShutdown("tracing", async () => {
    stopping = true;
    clearInterval(timer);
    // a trace being sent gets a moment ; the others are in the database, the next start sends them
    if (pass) await Promise.race([pass, new Promise((resolve) => setTimeout(resolve, STOP_MS))]);
  });
}

export default { tracingOn, startJobTrace, markJob, withTrace, sendEnded, startTracing };
