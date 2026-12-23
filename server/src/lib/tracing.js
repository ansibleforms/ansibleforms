/******************************************************************/
/*                                                                */
/*  OpenTelemetry tracing : one trace per launched job, from the  */
/*  request (or the schedule) that launched it to its end, with   */
/*  the time each phase took - its approval, the wait for a       */
/*  runner, the run, a pause. It goes to every enabled collector  */
/*  of Connections > Tracing and to the environment's one         */
/*  (OTEL_EXPORTER_OTLP_ENDPOINT). Off without any : no           */
/*  OpenTelemetry package is loaded then, and a job makes no      */
/*  query for it.                                                 */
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
import { REFUSED_STATUS, sendSpans } from "./otlpHttp.js";
import { ENVIRONMENT_ID, SERVICE_NAME, environmentOn, isCollectorUrl, setStoredCollectors, storedCollectors, tracingOn } from "./traceCollectors.js";

// how often a node looks for ended jobs to send
const EXPORT_MS = 10000;
// how many ended jobs one pass works on at most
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

// how often the collectors are read again
const RELOAD_MS = 60000;

// the longest a job waits for a mark to be written
const MARK_MS = 2000;
// ended jobs read at once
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
 * Whether a trace is one of a share of them : from its id's own low bits, so the same trace always
 * gets the same answer, on any node.
 *
 * Args:
 *   traceId (string): the trace.
 *   ratio (number): the share, 0 to 1.
 *
 * Returns:
 *   boolean: true when it is.
 */
function inShare(traceId, ratio) {
  return ratio >= 1 || parseInt(traceId.slice(-13), 16) / 2 ** 52 < ratio;
}

/**
 * Whether the environment's collector gets a trace (OTEL_TRACES_SAMPLER, OTEL_TRACES_SAMPLER_ARG) :
 * the standard names, read here because the packages used do not read them.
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
  return !Number.isFinite(ratio) || inShare(traceId, ratio);
}

/**
 * Whether a collector of Connections > Tracing gets a trace : its share of the jobs, whatever the
 * caller of the launch decided for its own traces.
 *
 * Args:
 *   collector (object): its row.
 *   traceId (string): the trace.
 *
 * Returns:
 *   boolean: true when it does.
 */
const takes = (collector, traceId) => inShare(traceId, Number(collector.sample_percent ?? 100) / 100);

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
    // the environment's sampler looks at the caller, known only here : its answer is noted
    const environment = !environmentOn() || sampled(traceId, parent);
    if (!(environmentOn() && environment) && !storedCollectors().some((c) => takes(c, traceId))) return null;
    await shortly(firstMark(jobId, traceId, {
      ...(environmentOn() ? { environment } : {}),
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
let envCollector = null;
let timer = null;
let pass = null;
let stopping = false;
// when each collector's last warning was
const warned = new Map();
let passes = 0;
let pollTimer = null;
// the collectors as last read, to say a change once
let known = "[]";
// the reads of them, numbered : how many were started, and the last one that counted
let reads = 0;
let lastRead = 0;

/**
 * Removes the marks of the running jobs, tracing being off : their next phases are not noted, and a
 * collector turned on later would get traces with a part missing. Not while a node with a collector
 * in its environment, which this one has not, still notes them.
 *
 * Returns:
 *   Promise<void>
 */
async function dropMarks() {
  const others = await mysql.tryDo("SELECT id FROM AnsibleForms.`job_trace_marks` WHERE phase='launch' AND detail LIKE '%\"environment\":true%' LIMIT 1");
  if (!others?.length) {
    // asked again in the delete : one may just have been turned on
    await mysql.tryDo("DELETE FROM AnsibleForms.`job_trace_marks` WHERE NOT EXISTS (SELECT 1 FROM AnsibleForms.`trace_collectors` WHERE enabled=1)");
  }
}

/**
 * Reads the enabled collectors of Connections > Tracing : this process traces to them from now on. A
 * database that cannot be read changes nothing.
 *
 * Returns:
 *   Promise<void>: never throws.
 */
export async function reloadTraceCollectors() {
  const turn = ++reads;
  try {
    const rows = await mysql.tryDo("SELECT id, name, url, credential, service_name, sample_percent FROM AnsibleForms.`trace_collectors` WHERE enabled=1 ORDER BY id");
    // a read that began later was answered first : what this one holds is older
    if (turn < lastRead) return;
    lastRead = turn;
    setStoredCollectors(rows || []);
    if (!tracingOn()) await dropMarks();
    const names = JSON.stringify((rows || []).map((r) => r.name));
    if (names === known) return;
    known = names;
    logger.notice(rows.length
      ? `OpenTelemetry: the trace of each launched job is sent to ${rows.map((r) => `'${r.name}'`).join(", ")} (Connections > Tracing)`
      : "OpenTelemetry: no collector of Connections > Tracing is on");
  } catch (err) {
    logger.debug(`Could not read the trace collectors: ${err.message || err}`);
  }
}

/**
 * Reads the collectors at start, and again every minute : an RTE learns of a change that way. The app
 * and the worker follow the epochs too (init/cluster.js), at once ; the minute makes up for a read
 * the database did not answer.
 *
 * Returns:
 *   Promise<void>
 */
export async function startTraceCollectors() {
  await reloadTraceCollectors();
  if (pollTimer) return;
  pollTimer = setInterval(reloadTraceCollectors, RELOAD_MS);
  pollTimer.unref?.();
}

/**
 * Loads the OpenTelemetry packages, once.
 *
 * Returns:
 *   Promise<object>: { api, sdk, res, resource }, resource the app's own.
 */
async function load() {
  if (otel) return otel;
  const [api, sdk, res] = await Promise.all([
    import("@opentelemetry/api"),
    import("@opentelemetry/sdk-trace"),
    import("@opentelemetry/resources"),
  ]);
  otel = { api, sdk, res, resource: res.resourceFromAttributes({ "service.name": SERVICE_NAME, "service.version": appVersion }) };
  return otel;
}

/**
 * Loads the environment's exporter, once : it reads the OTEL_* variables itself.
 *
 * Returns:
 *   Promise<object>: { exporter, resource }.
 */
async function loadEnvironment() {
  if (envCollector) return envCollector;
  const { res, resource } = await load();
  const { OTLPTraceExporter } = await import("@opentelemetry/exporter-trace-otlp-proto");
  // OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES win over the app's own name
  envCollector = { exporter: new OTLPTraceExporter(), resource: resource.merge(res.detectResources({ detectors: [res.envDetector] })) };
  return envCollector;
}

/**
 * Says that traces do not reach a collector, once a minute at most for each.
 *
 * Args:
 *   collector (object): the collector.
 *   err (Error): why.
 */
function warnNotSent({ id, name }, err) {
  if (Date.now() - (warned.get(id) || 0) < WARN_EVERY_MS) return;
  warned.set(id, Date.now());
  logger.warning(`OpenTelemetry: a trace could not be sent to the collector '${name}': ${err?.message || err || "unknown error"}`);
}

/**
 * Spans under a collector's own resource (its service name).
 *
 * Args:
 *   spans (object[]): the finished spans.
 *   resource (object): the resource.
 *
 * Returns:
 *   object[]: the same spans, with it.
 */
const withResource = (spans, resource) => spans.map((span) => Object.create(span, { resource: { value: resource } }));

/**
 * The header that carries a collector's token, its credential read : Authorization: Bearer <token>
 * (Basic when the credential has a user too, as it is when it names its own scheme : Api-Token
 * <token>), or the token alone in the header the credential names.
 *
 * Args:
 *   collector (object): its row.
 *
 * Returns:
 *   Promise<object>: the headers, empty without a credential.
 *
 * Raises:
 *   Error: its credential is not found, cannot be read, or holds no token.
 */
async function headersOf({ credential }) {
  if (!credential) return {};
  // read when needed : the credentials' model reads this file back
  const { default: Credential } = await import("../models/credential.model.v2.js");
  const { password, token_header: header } = (await Credential.resolveByName(credential)) || {};
  // the user typed on the credential : a secret store gives the account the token is kept under
  const user = (await Credential.findRowByName(credential))?.user;
  const token = String(password || "").trim();
  if (!token) throw new Error(`its credential '${credential}' holds no token`);
  if (header && header.toLowerCase() !== "authorization") return { [header]: token };
  if (user) return { Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}` };
  return { Authorization: /\s/.test(token) ? token : `Bearer ${token}` };
}

/**
 * Sends spans to a collector.
 *
 * Args:
 *   collector (object): its row, or the environment's.
 *   spans (object[]): the finished spans.
 *   options (object): as sendSpans takes them (lib/otlpHttp.js).
 *
 * Returns:
 *   Promise<void>: rejects when the collector did not take them.
 */
async function send(collector, spans, options = {}) {
  if (collector.id !== ENVIRONMENT_ID) {
    const { res, resource } = await load();
    const own = collector.service_name ? resource.merge(res.resourceFromAttributes({ "service.name": collector.service_name })) : resource;
    await sendSpans(collector.url, withResource(spans, own), { ...options, headers: await headersOf(collector) });
    return;
  }
  const { exporter, resource } = await loadEnvironment();
  const all = withResource(spans, resource);
  for (let i = 0; i < all.length; i += BATCH) {
    await new Promise((resolve, reject) => {
      exporter.export(all.slice(i, i + BATCH), (result) => (result.code === 0 ? resolve() : reject(result.error || new Error("refused"))));
    });
  }
}

/**
 * Sends a test trace to a collector, enabled or not : one span.
 *
 * Args:
 *   collector (object): its row, or the environment's.
 *
 * Returns:
 *   Promise<void>: settles when the collector took it.
 *
 * Raises:
 *   Error: it did not.
 */
export async function sendTestTrace(collector) {
  if (!isCollectorUrl(collector.url)) throw new Error("its address is no http or https url");
  const spans = [];
  const { sdk, resource } = await load();
  const provider = new sdk.TracerProvider({
    resource,
    sampler: new sdk.AlwaysOnSampler(),
    spanProcessors: [{ onStart() {}, onEnd: (span) => spans.push(span), forceFlush: async () => {}, shutdown: async () => {} }],
  });
  provider.getTracer(SERVICE_NAME).startSpan("connection test").end();
  await send(collector, spans, { retry: false });
}

/**
 * The ended jobs whose trace can be sent : their steps ended too, and long enough ago for one that may
 * go on (abandoned, or a workflow whose node was rejected).
 *
 * Args:
 *   after (number): only the jobs with a higher id.
 *
 * Returns:
 *   Promise<object>: { ended, next } : ended the jobs ({ id, status, traceId, detail, endAt, endedAt } :
 *     endAt null when no mark says when it ended, endedAt then the time to note), next the id to go
 *     on after, null when there are no more.
 */
async function findEnded(after) {
  const rows = await mysql.do(
    `SELECT j.id, j.status, j.job_type, j.trace_id, m.detail, ${NOW_MS} AS now_ms, ${msOf("j.`end`")} AS end_ms
     FROM AnsibleForms.\`job_trace_marks\` m JOIN AnsibleForms.\`jobs\` j ON j.id=m.job_id
     WHERE m.phase='launch' AND j.parent_id IS NULL AND j.status IN (?) AND j.id > ?
       AND NOT EXISTS (SELECT 1 FROM AnsibleForms.\`jobs\` c WHERE c.parent_id=j.id AND c.status IN ('running','paused','approve'))
     ORDER BY j.id LIMIT ?`,
    [ENDED, after, LOOK_LIMIT]
  );
  if (!rows.length) return { ended: [], next: null };
  const marks = await mysql.do(
    "SELECT job_id, phase, at FROM AnsibleForms.`job_trace_marks` WHERE job_id IN (?) AND phase<>'response' ORDER BY at, id",
    [rows.map((r) => r.id)]
  );
  // the last phase of each : an earlier end of a job that went on since is not its end
  const last = new Map(marks.map((m) => [m.job_id, { phase: m.phase, at: Number(m.at) }]));
  const ended = [];
  for (const { id, status, job_type: type, trace_id: traceId, detail, now_ms: now, end_ms: end } of rows) {
    const mark = last.get(id);
    if (mark?.phase !== status) {
      // the job's own end when it has one, else now. Not the end of before : one that waited for an
      // approval has it from then, and an abandoned one gets none (jobs.end has no milliseconds)
      const own = end !== null && status !== "abandoned" && Number(end) > (mark?.at || 0) - 1000;
      const endedAt = Math.max(own ? Math.min(Number(end), Number(now)) : Number(now), mark?.at || 0);
      ended.push({ id, status, traceId, detail, endAt: null, endedAt });
      continue;
    }
    const wait = status === "abandoned" ? ABANDONED_WAIT_MS : status === "rejected" && type === "workflow" ? REJECTED_WAIT_MS : 0;
    if (Number(now) - mark.at >= wait) ended.push({ id, status, traceId, detail, endAt: mark.at });
  }
  return { ended, next: rows.length < LOOK_LIMIT ? null : rows.at(-1).id };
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
 * The collectors a job's trace goes to : the environment's unless its sampler left it out at the
 * launch, and each of Connections > Tracing whose share it is in.
 *
 * Args:
 *   job (object): { traceId, detail }, its trace and what its first mark noted (JSON).
 *
 * Returns:
 *   object[]: the collectors.
 */
function collectorsFor({ traceId, detail }) {
  // its launch could not write it (the database failed there) : there is no trace to send
  if (!traceId) return [];
  let noted = {};
  try {
    noted = JSON.parse(detail || "{}") || {};
  } catch {
    // unread : as if nothing was noted
  }
  return [
    ...(environmentOn() && noted.environment !== false ? [{ id: ENVIRONMENT_ID, name: ENVIRONMENT_ID }] : []),
    ...storedCollectors().filter((c) => takes(c, traceId)),
  ];
}

/**
 * Sends the trace of one ended job to its collectors, at the same time : the node that removes its
 * first mark sends it.
 *
 * Args:
 *   id (number): the job.
 *   up (object[]): the collectors ; none : its marks are removed, nothing is sent.
 *   failed (Set): the ids of the collectors that failed in this pass ; those that fail now are added.
 *
 * Returns:
 *   Promise<boolean>: whether a collector took it.
 */
async function sendJob(id, up, failed) {
  const jobs = await readTree(id);
  // a step of a step may still run
  if (!jobs) return false;
  // all of its marks or none : what is left of a half removed trace would never be sent
  const claimed = await mysql.transaction(async (query) => {
    const claim = await query("DELETE FROM AnsibleForms.`job_trace_marks` WHERE job_id=? AND phase='launch'", [id]);
    if (!claim?.affectedRows) return false;
    await query("DELETE FROM AnsibleForms.`job_trace_marks` WHERE job_id IN (?)", [jobs.map((j) => j.id)]);
    return true;
  });
  // no collector wants it any more : its marks are gone, and that is all
  if (!claimed || !up.length) return false;
  let spans;
  try {
    spans = buildTrace(await load(), jobs);
  } catch (err) {
    // its name only : a message may quote what the job ran with
    logger.warning(`OpenTelemetry: the trace of job ${id} could not be built (${err?.name || "Error"})`);
    return false;
  }
  const taken = await Promise.all(up.map(async (collector) => {
    try {
      await send(collector, spans);
      return true;
    } catch (err) {
      // refused for what this one holds (code : the environment's exporter's) : it may take the next
      if (!err?.refused && !REFUSED_STATUS.includes(err?.code)) failed.add(collector.id);
      warnNotSent(collector, err);
      return false;
    }
  }));
  return taken.includes(true);
}

/**
 * Sends the trace of each ended job, once (sendJob). A collector that does not answer loses the trace
 * it was sent and gets no other in this pass ; a job whose collectors all failed in it waits for the
 * next one, and holds none of the jobs after it. Nor does a job that cannot be read.
 *
 * Returns:
 *   Promise<number>: the traces sent.
 */
export async function sendEnded() {
  let sent = 0;
  let worked = 0;
  const failed = new Set();
  for (let after = 0; after !== null; ) {
    const { ended, next } = await findEnded(after);
    for (const job of ended) {
      const collectors = collectorsFor(job);
      const up = collectors.filter((c) => !failed.has(c.id));
      // all of them failed : passed over, without a query
      if (collectors.length && !up.length) continue;
      if (stopping || worked >= PASS_LIMIT) return sent;
      worked += 1;
      if (job.endAt === null) {
        // ended by a sweep or by a runner that writes no marks : its end is noted, sent at the next pass
        await markJob(job.id, job.status, null, job.endedAt);
        continue;
      }
      try {
        if (await sendJob(job.id, up, failed)) sent += 1;
      } catch (err) {
        logger.debug(`OpenTelemetry: the trace of job ${job.id} waits for the next pass: ${err?.message || err}`);
      }
    }
    after = next;
  }
  return sent;
}

/**
 * Starts sending the traces of ended jobs from this node, whenever tracing is on. Every node does :
 * a job is still sent once.
 */
export function startTracing() {
  const endpoint = String(process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "").trim();
  if (endpoint && !isCollectorUrl(endpoint)) {
    logger.warning("OpenTelemetry: OTEL_EXPORTER_OTLP_ENDPOINT is no http or https url, no job is traced to it");
  }
  if (timer) return;
  const protocol = String(process.env.OTEL_EXPORTER_OTLP_PROTOCOL || "").trim();
  if (environmentOn() && protocol && protocol !== "http/protobuf") {
    logger.warning(`OpenTelemetry: the protocol ${protocol} is not supported, http/protobuf is used`);
  }
  if (environmentOn()) logger.notice("OpenTelemetry: the trace of each launched job is sent to the collector (OTEL_EXPORTER_OTLP_ENDPOINT)");
  timer = setInterval(() => {
    // off, or a slow collector : never two passes at once
    if (pass || !tracingOn()) return;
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

export default { startJobTrace, markJob, withTrace, sendEnded, sendTestTrace, reloadTraceCollectors, startTraceCollectors, startTracing };
