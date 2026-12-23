// The trace collectors of Connections > Tracing : what a save may hold, how spans are posted
// (lib/otlpHttp.js, to a real http server), which collectors a job's trace goes to, and the
// environment's one listed read only.
import http from "http";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import * as sdk from "@opentelemetry/sdk-trace";
import { resourceFromAttributes } from "@opentelemetry/resources";

const queries = [];
let answer = () => [];
const run = vi.hoisted(() => (...args) => globalThis.runCollectorQuery(...args));
globalThis.runCollectorQuery = async (sql, params) => { queries.push({ sql, params }); return answer(sql, params) ?? []; };
vi.mock("../src/models/db.model.js", () => ({ default: { do: run, tryDo: run, transaction: (fn) => fn(run) } }));
const exported = [];
vi.mock("@opentelemetry/exporter-trace-otlp-proto", () => ({
  OTLPTraceExporter: class { export(spans, done) { exported.push(...spans); done({ code: 0 }); } },
}));
const warnings = [];
vi.mock("../src/lib/logger.js", () => ({
  default: { debug() {}, info() {}, notice() {}, error() {}, warning: (m) => warnings.push(m) },
}));
// the credentials the collectors name
const CREDENTIALS = {
  token: { name: "token", credential_type: "tracing", user: "", password: "s3cret" },
  login: { name: "login", credential_type: "tracing", user: "tenant", password: "s3cret" },
  stored: { name: "stored", credential_type: "tracing", user: "account", password: "s3cret", secret_store: "cyberark" },
  scheme: { name: "scheme", credential_type: "tracing", user: "", password: "Api-Token dt0c01.x" },
  header: { name: "header", credential_type: "tracing", user: "", password: "s3cret", token_header: "x-honeycomb-team" },
  api: { name: "api", credential_type: "api" },
  empty: { name: "empty", credential_type: "tracing", user: "", password: "" },
  db: { name: "db", credential_type: "database" },
};
vi.mock("../src/models/credential.model.v2.js", () => ({
  default: {
    // the row : the user a secret store gives is not in it
    findRowByName: async (name) => (CREDENTIALS[name] ? { ...CREDENTIALS[name], ...(CREDENTIALS[name].secret_store ? { user: null } : {}) } : null),
    resolveByName: async (name) => { if (!CREDENTIALS[name]) throw new Error("No credential found"); return CREDENTIALS[name]; },
  },
}));

const { tracesUrl, sendSpans } = await import("../src/lib/otlpHttp.js");
const { default: TraceCollector } = await import("../src/models/traceCollector.model.js");
const { environmentCollector, setStoredCollectors, tracingOn } = await import("../src/lib/traceCollectors.js");
const { reloadTraceCollectors, sendEnded, sendTestTrace, startJobTrace } = await import("../src/lib/tracing.js");
const { requestContext } = await import("../src/lib/requestContext.js");

// a collector : what it was sent, and what it answers
const received = [];
let reply = () => ({ status: 200 });
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    const { status = 200, type = "application/x-protobuf", body = "", headers = {} } = reply(received.length);
    res.writeHead(status, { "Content-Type": type, ...headers });
    res.end(body);
  });
});
let url;
beforeAll(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  queries.length = exported.length = warnings.length = received.length = 0;
  answer = () => [];
  reply = () => ({ status: 200 });
  setStoredCollectors([]);
  for (const name of Object.keys(process.env)) if (name.startsWith("OTEL_")) delete process.env[name];
});

/**
 * Some finished spans.
 *
 * Args:
 *   count (number): how many.
 *
 * Returns:
 *   object[]: the spans.
 */
function spansOf(count = 1) {
  const spans = [];
  const provider = new sdk.TracerProvider({
    resource: resourceFromAttributes({ "service.name": "ansibleforms" }),
    sampler: new sdk.AlwaysOnSampler(),
    spanProcessors: [{ onStart() {}, onEnd: (s) => spans.push(s), forceFlush: async () => {}, shutdown: async () => {} }],
  });
  for (let i = 0; i < count; i++) provider.getTracer("t").startSpan(`span ${i}`).end();
  return spans;
}

describe("the address", () => {
  test("/v1/traces is added once, a path and a query kept", () => {
    expect(tracesUrl("http://c:4318")).toBe("http://c:4318/v1/traces");
    expect(tracesUrl("http://c:4318/")).toBe("http://c:4318/v1/traces");
    expect(tracesUrl("https://c/otlp/")).toBe("https://c/otlp/v1/traces");
    expect(tracesUrl("https://c/otlp/v1/traces")).toBe("https://c/otlp/v1/traces");
    expect(tracesUrl("https://c/otlp?key=1")).toBe("https://c/otlp/v1/traces?key=1");
  });
});

describe("a send", () => {
  test("the spans, as protobuf, 512 in a request at most", async () => {
    await sendSpans(url, spansOf(600), { headers: { "x-key": "k" } });
    expect(received).toHaveLength(2);
    expect(received[0].url).toBe("/v1/traces");
    expect(received[0].headers["content-type"]).toBe("application/x-protobuf");
    expect(received[0].headers["x-key"]).toBe("k");
    expect(received[0].body.includes("span 0")).toBe(true);
    expect(received[1].body.includes("span 599")).toBe(true);
  });

  test("a passing failure is tried again, a refusal is not", async () => {
    reply = (n) => ({ status: n === 1 ? 503 : 200 });
    await sendSpans(url, spansOf());
    expect(received).toHaveLength(2);
    received.length = 0;
    reply = () => ({ status: 401 });
    await expect(sendSpans(url, spansOf())).rejects.toThrow("it answered 401");
    expect(received).toHaveLength(1);
  });

  test("a part refused : the rest is sent all the same", async () => {
    reply = (n) => ({ status: n === 1 ? 413 : 200 });
    await expect(sendSpans(url, spansOf(600))).rejects.toThrow("413");
    expect(received).toHaveLength(2);
  });

  test("a web page, refused spans and a redirect are no success", async () => {
    reply = () => ({ type: "text/html; charset=utf-8", body: "<html>" });
    await expect(sendSpans(url, spansOf())).rejects.toThrow("web page");
    // partial_success { rejected_spans: 1, error_message: "no" }
    reply = () => ({ body: Buffer.from([0x0a, 0x06, 0x08, 0x01, 0x12, 0x02, 0x6e, 0x6f]) });
    await expect(sendSpans(url, spansOf())).rejects.toThrow("it refused spans: no");
    received.length = 0;
    reply = () => ({ status: 307, headers: { Location: `${url}/elsewhere` } });
    await expect(sendSpans(url, spansOf(), { headers: { Authorization: "Bearer s3cret" } })).rejects.toThrow("307");
    expect(received).toHaveLength(1);
  });

  test("nothing listening, or no answer in time : said without the token", async () => {
    await expect(sendSpans("http://127.0.0.1:1", spansOf(), { retry: false, headers: { Authorization: "Bearer s3cret" } })).rejects.toThrow("ECONNREFUSED");
    const hung = http.createServer(() => {});
    await new Promise((resolve) => hung.listen(0, "127.0.0.1", resolve));
    const err = await sendSpans(`http://127.0.0.1:${hung.address().port}`, spansOf(), { timeout: 100, headers: { Authorization: "Bearer s3cret" } }).catch((e) => e);
    hung.closeAllConnections();
    hung.close();
    expect(err.message).toMatch(/no answer/);
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain("s3cret");
  });
});

describe("a test trace", () => {
  test("under its service name, its token in the header it names", async () => {
    await sendTestTrace({ id: 1, name: "a", url, service_name: "forms-prod" });
    expect(received[0].headers.authorization).toBeUndefined();
    expect(received[0].body.includes("forms-prod")).toBe(true);
    await sendTestTrace({ id: 1, name: "a", url, credential: "token" });
    expect(received[1].headers.authorization).toBe("Bearer s3cret");
    expect(received[1].body.includes("ansibleforms")).toBe(true);
    await sendTestTrace({ id: 1, name: "a", url, credential: "login" });
    expect(received[2].headers.authorization).toBe(`Basic ${Buffer.from("tenant:s3cret").toString("base64")}`);
    await sendTestTrace({ id: 1, name: "a", url, credential: "header" });
    expect(received[3].headers["x-honeycomb-team"]).toBe("s3cret");
    expect(received[3].headers.authorization).toBeUndefined();
  });

  test("a token with its own scheme (Api-Token, ApiKey) goes as it is", async () => {
    await sendTestTrace({ id: 1, name: "a", url, credential: "scheme" });
    expect(received[0].headers.authorization).toBe("Api-Token dt0c01.x");
  });

  test("the account a secret store gives with the token makes it no Basic login", async () => {
    await sendTestTrace({ id: 1, name: "a", url, credential: "stored" });
    expect(received[0].headers.authorization).toBe("Bearer s3cret");
  });

  test("never the environment's token to another collector", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
    process.env.OTEL_EXPORTER_OTLP_HEADERS = "Authorization=Bearer%20env";
    await sendTestTrace({ id: 1, name: "a", url });
    expect(received[0].headers.authorization).toBeUndefined();
  });

  test("a credential gone or without a token : said", async () => {
    await expect(sendTestTrace({ id: 1, name: "a", url, credential: "gone" })).rejects.toThrow();
    await expect(sendTestTrace({ id: 1, name: "a", url, credential: "empty" })).rejects.toThrow("holds no token");
    expect(received).toHaveLength(0);
  });
});

describe("a save", () => {
  const normal = async (data, creating = true) => { await TraceCollector.normalise(data, creating); return data; };
  test("the defaults of a new one", async () => {
    expect(await normal({ name: " tempo ", url: " http://c:4318 " })).toEqual({ name: "tempo", url: "http://c:4318", sample_percent: 100, enabled: 1 });
  });

  test("a field that is not valid is refused, one not sent is left", async () => {
    for (const bad of [
      { url: "" }, { url: "collector:4318" }, { url: "ftp://c" }, { url: "http://user:pw@c:4318" }, { name: " " },
      { credential: "gone" }, { credential: "db" }, { credential: "api" },
      { sample_percent: 0 }, { sample_percent: 101 }, { sample_percent: 1.5 }, { sample_percent: "many" },
    ]) await expect(normal(bad, false), JSON.stringify(bad)).rejects.toThrow();
    expect(await normal({ enabled: 0 }, false)).toEqual({ enabled: 0 });
    expect(await normal({ credential: "", service_name: "", sample_percent: "" }, false))
      .toEqual({ credential: null, service_name: null, sample_percent: 100 });
  });
});

describe("the environment's collector", () => {
  test("listed without what its address holds of a login, off when the SDK is disabled", () => {
    expect(environmentCollector()).toBe(null);
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "https://user:pw@c.example.com/otlp?key=1";
    process.env.OTEL_TRACES_SAMPLER = "parentbased_traceidratio";
    process.env.OTEL_TRACES_SAMPLER_ARG = "0.25";
    expect(environmentCollector()).toMatchObject({ id: "environment", url: "https://c.example.com/otlp", sample_percent: 25, enabled: 1, managed: 1, service_name: "ansibleforms" });
    process.env.OTEL_SDK_DISABLED = "true";
    process.env.OTEL_TRACES_SAMPLER = "always_off";
    expect(environmentCollector()).toMatchObject({ enabled: 0, sample_percent: 0 });
  });
});

describe("the collectors in use", () => {
  test("read again, they turn tracing on and off ; a database that fails changes nothing", async () => {
    expect(tracingOn()).toBe(false);
    answer = () => [{ id: 1, name: "a", url }];
    await reloadTraceCollectors();
    expect(tracingOn()).toBe(true);
    answer = () => { throw new Error("gone"); };
    await reloadTraceCollectors();
    expect(tracingOn()).toBe(true);
    answer = () => [];
    await reloadTraceCollectors();
    expect(tracingOn()).toBe(false);
  });

  test("a slow read never puts back what a later one replaced", async () => {
    let late;
    answer = () => new Promise((resolve) => { late = resolve; });
    const first = reloadTraceCollectors();
    await vi.waitFor(() => expect(late).toBeTypeOf("function"));
    answer = () => [];
    await reloadTraceCollectors();
    late([{ id: 1, name: "deleted since", url }]);
    await first;
    expect(tracingOn()).toBe(false);
  });

  test("a job is traced when one of them takes it ; the environment's no is noted", async () => {
    const launch = () => queries.find((q) => q.sql.includes("'launch', "));
    setStoredCollectors([{ id: 1, name: "a", url, sample_percent: 100 }]);
    expect(await startJobTrace(1)).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(launch().params[1])).toEqual({});
    queries.length = 0;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
    process.env.OTEL_TRACES_SAMPLER = "always_off";
    expect(await startJobTrace(1)).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(launch().params[1])).toEqual({ environment: false });
    setStoredCollectors([]);
    expect(await startJobTrace(1)).toBe(null);
  });

  test("a share of the jobs : by the trace's id, whatever its caller decided", async () => {
    const launched = (id) => new Promise((resolve) => {
      const req = { method: "POST", originalUrl: "/api/v2/job", headers: { traceparent: `00-${id}-b7ad6b7169203331-00` } };
      requestContext(req, { setHeader() {}, on() {} }, async () => resolve(await startJobTrace(1)));
    });
    setStoredCollectors([{ id: 1, name: "a", url, sample_percent: 50 }]);
    const low = `${"a".repeat(19)}${"1".repeat(13)}`;
    const high = `${"a".repeat(19)}${"f".repeat(13)}`;
    expect(await launched(low)).toBe(low);
    expect(await launched(high)).toBe(null);
  });
});

describe("the traces of ended jobs", () => {
  const ID = `${"a".repeat(19)}${"8".repeat(13)}`;
  // jobs ended, each with its marks
  const jobs = (ids, detail = {}, traceOf = () => ID) => (sql, params) => {
    if (sql.includes("AS now_ms")) return ids.filter((id) => id > params[1]).slice(0, params[2]).map((id) => ({ id, status: "success", job_type: "ansible", trace_id: traceOf(id), detail: JSON.stringify(detail), now_ms: 9000, end_ms: 3000 }));
    if (sql.startsWith("SELECT job_id, phase, at FROM")) return ids.map((id) => ({ job_id: id, phase: "success", at: 3000 }));
    if (sql.includes("phase, at, detail")) {
      return params[0].flatMap((id) => [
        { job_id: id, phase: "launch", at: 1000, detail: JSON.stringify(detail) }, { job_id: id, phase: "started", at: 2000 }, { job_id: id, phase: "success", at: 3000 },
      ]);
    }
    if (sql.includes("WHERE id=?")) return [{ id: params[0], form: "Deploy", status: "success", trace_id: traceOf(params[0]), job_type: "ansible" }];
    if (sql.startsWith("DELETE")) return { affectedRows: 1 };
    return [];
  };

  test("to every collector that takes it, under the same id", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
    setStoredCollectors([
      { id: 1, name: "a", url: `${url}/a`, sample_percent: 100 },
      { id: 2, name: "b", url: `${url}/b`, sample_percent: 100, service_name: "forms-prod" },
      { id: 3, name: "c", url: `${url}/c`, sample_percent: 10 },
    ]);
    answer = jobs([7]);
    expect(await sendEnded()).toBe(1);
    expect(received.map((r) => r.url).sort()).toEqual(["/a/v1/traces", "/b/v1/traces"]);
    for (const r of received) expect(r.body.includes(Buffer.from(ID, "hex"))).toBe(true);
    expect(received.find((r) => r.url.startsWith("/b")).body.includes("forms-prod")).toBe(true);
    expect(exported.map((s) => s.spanContext().traceId)).toContain(ID);
    expect(exported[0].resource.attributes["service.name"]).toBe("ansibleforms");
  });

  test("not to the environment's when its sampler said no at the launch", async () => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
    setStoredCollectors([{ id: 1, name: "a", url, sample_percent: 100 }]);
    answer = jobs([7], { environment: false });
    expect(await sendEnded()).toBe(1);
    expect(exported).toEqual([]);
    expect(received).toHaveLength(1);
  });

  test("one that is down keeps the others going, and gets one warning", async () => {
    setStoredCollectors([
      { id: 11, name: "down", url: `${url}/down`, sample_percent: 100, credential: "empty" },
      { id: 12, name: "up", url: `${url}/up`, sample_percent: 100 },
    ]);
    answer = jobs([7, 8]);
    expect(await sendEnded()).toBe(2);
    expect(received.map((r) => r.url)).toEqual(["/up/v1/traces", "/up/v1/traces"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("'down'");
  });

  test("all down : the jobs after the first keep their marks for the next pass", async () => {
    setStoredCollectors([{ id: 21, name: "down", url, sample_percent: 100, credential: "empty" }]);
    answer = jobs([7, 8]);
    expect(await sendEnded()).toBe(0);
    expect(queries.filter((q) => q.sql.startsWith("DELETE") && q.sql.includes("phase='launch'")).map((q) => q.params[0])).toEqual([7]);
  });

  test("taken by none any more : its marks go, nothing is sent", async () => {
    setStoredCollectors([{ id: 31, name: "a", url, sample_percent: 10 }]);
    answer = jobs([7]);
    expect(await sendEnded()).toBe(0);
    expect(queries.some((q) => q.sql.startsWith("DELETE"))).toBe(true);
    expect(received).toHaveLength(0);
  });

  test("a job without its trace id, or that cannot be read, holds no other", async () => {
    setStoredCollectors([{ id: 41, name: "a", url, sample_percent: 60 }]);
    const good = jobs([5, 6, 7], {}, (id) => (id === 5 ? null : ID));
    answer = (sql, params) => {
      if (sql.includes("WHERE id=?") && params[0] === 5) return [{ id: 5, status: "success", trace_id: null, job_type: "ansible" }];
      if (sql.includes("WHERE id=?") && params[0] === 6) throw new Error("no such row");
      return good(sql, params);
    };
    expect(await sendEnded()).toBe(1);
    expect(received).toHaveLength(1);
    // the one without an id is given up on
    expect(queries.some((q) => q.sql.startsWith("DELETE") && q.params[0] === 5)).toBe(true);
  });

  test("a trace refused for what it holds : the collector still gets the others", async () => {
    setStoredCollectors([{ id: 51, name: "a", url, sample_percent: 100 }]);
    reply = (n) => ({ status: n === 1 ? 400 : 200 });
    answer = jobs([7, 8, 9]);
    expect(await sendEnded()).toBe(2);
    expect(received).toHaveLength(3);
  });

  test("hundreds of jobs waiting for one that is down do not hold the ones after them", async () => {
    // the share of 'up' is 10% : only the last job is in it
    const low = `${"a".repeat(19)}${"0".repeat(12)}1`;
    const ids = Array.from({ length: 1101 }, (_, i) => i + 1);
    setStoredCollectors([
      { id: 61, name: "down", url, sample_percent: 100, credential: "empty" },
      { id: 62, name: "up", url, sample_percent: 10 },
    ]);
    answer = jobs(ids, {}, (id) => (id === 1101 ? low : ID));
    expect(await sendEnded()).toBe(1);
    expect(received[0].body.includes(Buffer.from(low, "hex"))).toBe(true);
    // the first told that it is down, the others were passed over
    expect(queries.filter((q) => q.sql.includes("WHERE id=?")).map((q) => q.params[0])).toEqual([1, 1101]);
  });

  test("abandoned after an approval : its end is now, not when it began to wait", async () => {
    setStoredCollectors([{ id: 71, name: "a", url, sample_percent: 100 }]);
    const ended = (status, end) => (sql) => {
      if (sql.includes("AS now_ms")) return [{ id: 7, status, job_type: "ansible", trace_id: ID, detail: "{}", now_ms: 900000, end_ms: end }];
      if (sql.startsWith("SELECT job_id, phase, at FROM")) return [{ job_id: 7, phase: "started", at: 500000 }];
      if (sql.startsWith("SELECT id FROM")) return [{ id: 1 }];
      return [];
    };
    const noted = () => queries.splice(0).find((q) => q.sql.startsWith("INSERT"))?.params.slice(1, 3);
    for (const [status, end, at] of [
      ["abandoned", 100000, 900000], ["failed", 100000, 900000], ["success", 800000, 800000],
      // jobs.end has no milliseconds : a quick job's may be just before its last phase
      ["success", 499500, 500000],
    ]) {
      answer = ended(status, end);
      await sendEnded();
      expect(noted(), `${status} ${end}`).toEqual([status, at]);
    }
  });
});

describe("tracing turned off", () => {
  test("what the running jobs left goes : turned on again, they would miss phases", async () => {
    answer = () => [];
    await reloadTraceCollectors();
    expect(queries.some((q) => q.sql.startsWith("DELETE FROM AnsibleForms.`job_trace_marks`"))).toBe(true);
  });

  test("not while a collector is on, the database fails, or a node sends to its environment's", async () => {
    const removed = () => queries.splice(0).some((q) => q.sql.startsWith("DELETE"));
    answer = (sql) => (sql.includes("trace_collectors") ? [{ id: 1, name: "a", url }] : []);
    await reloadTraceCollectors();
    expect(removed()).toBe(false);
    answer = () => { throw new Error("gone"); };
    await reloadTraceCollectors();
    expect(removed()).toBe(false);
    answer = (sql) => (sql.includes("LIKE") ? [{ id: 1 }] : []);
    await reloadTraceCollectors();
    expect(removed()).toBe(false);
  });
});
