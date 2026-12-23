/******************************************************************/
/*                                                                */
/*  The request a line of the log belongs to : every request gets */
/*  an id - the X-Request-Id a proxy sent, or a new one - returned */
/*  in the response's X-Request-Id and carried by every log line  */
/*  written while it is served (AsyncLocalStorage). One request   */
/*  can then be followed through the log, across a proxy's log.   */
/*                                                                */
/******************************************************************/
import { AsyncLocalStorage } from "async_hooks";
import { randomUUID } from "crypto";
import { routeLabel } from "./metrics.js";
import { tracingOn } from "./traceCollectors.js";

const storage = new AsyncLocalStorage();

// what a request id may be : a proxy's, kept as it is when it looks like one
const SAFE_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * The request being served now.
 *
 * Returns:
 *   object|null: { requestId, traceId, http }, or null outside a request : traceId once it launched
 *     a traced job, http ({ method, route, traceparent, startedAt, onEnd, over }) only with tracing on.
 */
export function currentRequest() {
  return storage.getStore() || null;
}

/**
 * The express middleware : the request's id, in the response and in the log context.
 *
 * Args:
 *   req (object): the request.
 *   res (object): the response.
 *   next (function): the next handler.
 */
export function requestContext(req, res, next) {
  const given = String(req.headers?.["x-request-id"] || "");
  const requestId = SAFE_ID.test(given) ? given : randomUUID();
  res.setHeader("X-Request-Id", requestId);
  storage.run({ requestId, ...(tracingOn() ? { http: httpOf(req, res) } : {}) }, next);
}

/**
 * What the trace of a job launched by this request says of it (lib/tracing.js). The response is not
 * kept : the context outlives the request, a launched job runs on in it.
 *
 * Args:
 *   req (object): the request.
 *   res (object): the response.
 *
 * Returns:
 *   object: { method, route, traceparent, startedAt, onEnd, over }, onEnd set by the launch.
 */
function httpOf(req, res) {
  const http = { method: req.method, route: routeLabel(req.originalUrl || req.url), traceparent: req.headers?.traceparent, startedAt: Date.now(), onEnd: null };
  res.on("finish", () => http.onEnd?.(res.statusCode));
  // over : what runs on in its context (a timer it started) launches jobs of its own
  res.on("close", () => { http.over = true; });
  return http;
}

/**
 * Runs a function with more in its context : what it had, and these.
 *
 * Args:
 *   more (object): what to add ({ traceId }).
 *   fn (function): the work.
 *
 * Returns:
 *   any: what fn returns.
 */
export function runInContext(more, fn) {
  return storage.run({ ...(storage.getStore() || {}), ...more }, fn);
}

export default { currentRequest, requestContext, runInContext };
