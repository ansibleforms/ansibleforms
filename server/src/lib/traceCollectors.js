/******************************************************************/
/*                                                                */
/*  The collectors the jobs' OpenTelemetry traces go to, as this  */
/*  process knows them : the enabled ones of Connections >        */
/*  Tracing (read by lib/tracing.js) and the one of the           */
/*  environment (OTEL_EXPORTER_OTLP_ENDPOINT). Only what they are */
/*  and whether tracing is on, without a query : every request    */
/*  and every phase of a job asks.                                */
/*                                                                */
/******************************************************************/

// the id the environment's collector has in the api and in its page's address
export const ENVIRONMENT_ID = "environment";
// the name the traces are listed under, unless another one is given
export const SERVICE_NAME = "ansibleforms";

// the enabled collectors of Connections > Tracing, as last read
let stored = [];

/**
 * Whether a collector's address is one : the exporter takes localhost for one it cannot read,
 * without a word.
 *
 * Args:
 *   url (string): the address.
 *
 * Returns:
 *   boolean: true for an http or https url.
 */
export function isCollectorUrl(url) {
  return /^https?:\/\//i.test(url) && URL.canParse(url);
}

const env = (name) => String(process.env[name] ?? "").trim();

/**
 * Whether the environment names a collector : a valid OTEL_EXPORTER_OTLP_ENDPOINT, and the SDK not
 * disabled.
 *
 * Returns:
 *   boolean: true when it does.
 */
export function environmentOn() {
  return isCollectorUrl(env("OTEL_EXPORTER_OTLP_ENDPOINT")) && env("OTEL_SDK_DISABLED").toLowerCase() !== "true";
}

/**
 * Whether tracing is on in this process : some collector is.
 *
 * Returns:
 *   boolean: true when jobs are traced.
 */
export function tracingOn() {
  return stored.length > 0 || environmentOn();
}

/**
 * The enabled collectors of Connections > Tracing, as last read.
 *
 * Returns:
 *   object[]: their rows.
 */
export const storedCollectors = () => stored;

/**
 * Takes the collectors just read.
 *
 * Args:
 *   rows (object[]): the enabled ones.
 */
export function setStoredCollectors(rows) {
  stored = rows;
}

/**
 * The share of the jobs the environment's sampler keeps, in percent (OTEL_TRACES_SAMPLER,
 * OTEL_TRACES_SAMPLER_ARG).
 *
 * Returns:
 *   number: 0 to 100.
 */
function environmentPercent() {
  const root = (env("OTEL_TRACES_SAMPLER") || "always_on").toLowerCase().replace(/^parentbased_/, "");
  if (root === "always_off") return 0;
  if (root !== "traceidratio" || env("OTEL_TRACES_SAMPLER_ARG") === "") return 100;
  const ratio = Number(env("OTEL_TRACES_SAMPLER_ARG"));
  return Number.isFinite(ratio) ? Math.round(Math.min(Math.max(ratio, 0), 1) * 10000) / 100 : 100;
}

/**
 * The environment's collector as the list and its page show it, read only : never what its address
 * or its headers hold of a login.
 *
 * Returns:
 *   object|null: the row, or null when OTEL_EXPORTER_OTLP_ENDPOINT is not set.
 */
export function environmentCollector() {
  const endpoint = env("OTEL_EXPORTER_OTLP_ENDPOINT");
  if (!endpoint) return null;
  let url = "";
  if (isCollectorUrl(endpoint)) {
    const { protocol, host, pathname } = new URL(endpoint);
    url = `${protocol}//${host}${pathname === "/" ? "" : pathname}`;
  }
  return {
    id: ENVIRONMENT_ID,
    name: ENVIRONMENT_ID,
    description: "OTEL_EXPORTER_OTLP_ENDPOINT",
    url,
    credential: null,
    service_name: env("OTEL_SERVICE_NAME") || SERVICE_NAME,
    sample_percent: environmentPercent(),
    enabled: environmentOn() ? 1 : 0,
    managed: 1,
    environment: true,
  };
}
