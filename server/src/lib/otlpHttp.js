/******************************************************************/
/*                                                                */
/*  Sends spans to a collector of Connections > Tracing, over     */
/*  OTLP http/protobuf. Not the OpenTelemetry exporter : it adds  */
/*  the OTEL_* variables' headers to every address it is given,   */
/*  and the token of the environment's collector would go to the  */
/*  others.                                                       */
/*                                                                */
/******************************************************************/
import axios from "axios";

// the longest a send takes, its retries included
const SEND_MS = 10000;
// waits before each retry
const RETRY_MS = [1000, 2000];
// answers and failures that may pass
const RETRY_STATUS = [429, 502, 503, 504];
// answers about what was sent, not about the collector : it may take the next
export const REFUSED_STATUS = [400, 413, 422];
const RETRY_CODES = ["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "ENETUNREACH", "EHOSTUNREACH"];
// spans sent in one request
const BATCH = 512;

/**
 * Where a collector takes traces : /v1/traces under its address, unless the address says it.
 *
 * Args:
 *   url (string): the collector's address.
 *
 * Returns:
 *   string: the address to post to.
 */
export function tracesUrl(url) {
  const target = new URL(url);
  const path = target.pathname.split("/").filter(Boolean);
  if (path.slice(-2).join("/") !== "v1/traces") path.push("v1", "traces");
  target.pathname = `/${path.join("/")}`;
  return target.toString();
}

/**
 * Posts one request, once.
 *
 * Args:
 *   url (string): the address.
 *   data (Buffer): the spans, serialized.
 *   headers (object): the collector's token.
 *   timeout (number): the longest it may take, in milliseconds.
 *   serializer (object): reads its answer.
 *
 * Returns:
 *   Promise<void>: settles when the collector took every span.
 *
 * Raises:
 *   Error: it did not ; retry says whether it may take them later, refused that it is about these
 *     spans.
 */
async function post(url, data, headers, timeout, serializer) {
  let res;
  try {
    res = await axios.post(url, data, {
      // the signal : axios's timeout alone does not cover the connection
      timeout, signal: AbortSignal.timeout(timeout),
      headers: { ...headers, "Content-Type": "application/x-protobuf" },
      responseType: "arraybuffer", validateStatus: () => true,
      // a redirect would take the token to another server
      maxRedirects: 0, maxContentLength: 1024 * 1024,
    });
  } catch (err) {
    const late = err.code === "ERR_CANCELED" || err.code === "ECONNABORTED";
    // never the error itself : it holds the request, its token included
    const failure = new Error(late ? `no answer within ${Math.max(Math.round(timeout / 1000), 1)} seconds` : err.message || err.code || "no answer");
    failure.retry = RETRY_CODES.includes(err.code);
    throw failure;
  }
  if (res.status < 200 || res.status > 299) {
    const failure = new Error(`it answered ${res.status} ${res.statusText || ""}`.trim());
    failure.retry = RETRY_STATUS.includes(res.status);
    failure.refused = REFUSED_STATUS.includes(res.status);
    throw failure;
  }
  const type = String(res.headers?.["content-type"] || "").toLowerCase();
  // a web page : a proxy or another program answers there
  if (type.includes("html")) throw new Error("it answered a web page: is it a collector?");
  if (!type.includes("protobuf") || !res.data?.length) return;
  let partial = null;
  try {
    partial = serializer.deserializeResponse(new Uint8Array(res.data))?.partialSuccess;
  } catch {
    // an answer that cannot be read : its status said it took them
  }
  if (Number(partial?.rejectedSpans) > 0) {
    throw Object.assign(new Error(`it refused spans: ${partial.errorMessage || "no reason given"}`), { refused: true });
  }
}

/**
 * Sends spans to a collector, 512 in a request at most ; a part it refuses does not stop the next.
 *
 * Args:
 *   url (string): its address.
 *   spans (object[]): the finished spans.
 *   options (object): { headers (its token), timeout (ms, in all), retry (false : one try) }.
 *
 * Returns:
 *   Promise<void>: settles when it took them.
 *
 * Raises:
 *   Error: it did not take them, or not all of them.
 */
export async function sendSpans(url, spans, { headers = {}, timeout = SEND_MS, retry = true } = {}) {
  const target = tracesUrl(url);
  // loaded by the first send : nothing of OpenTelemetry is while tracing is off
  const { ProtobufTraceSerializer: serializer } = await import("@opentelemetry/otlp-transformer");
  const until = Date.now() + timeout;
  let refusal = null;
  for (let i = 0; i < spans.length; i += BATCH) {
    const data = Buffer.from(serializer.serializeRequest(spans.slice(i, i + BATCH)));
    for (let attempt = 0; ; attempt++) {
      try {
        await post(target, data, headers, Math.max(until - Date.now(), 1), serializer);
        break;
      } catch (err) {
        if (err.refused) {
          refusal ||= err;
          break;
        }
        const wait = RETRY_MS[attempt];
        if (!retry || !err.retry || !wait || Date.now() + wait >= until) throw err;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }
  if (refusal) throw refusal;
}
