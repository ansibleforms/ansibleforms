// The HTTP requests this server gets and makes, for the Network page (Observability > Resources, GET
// /api/v2/system/network) : how many a minute, how many failed and how long they took.
//
// Counted by Node itself, which announces every request on its diagnostics channels : those of its own
// http and https (axios, the web sockets' opening) and those of undici (fetch). So a new caller is
// counted without a word of its own. What is not HTTP is not counted : the database, LDAP, mail over SMTP.
//
// Only counts are kept, by SLOT_MS, those of the last HISTORY_MS and in this process's memory : never a
// whole address (its host, or its path without its query and its ids), nor anything sent. Each process
// counts its own : with several app nodes, the one that answers. They are added up by the hour beside it,
// for the history every node keeps in the database (takeRequests, lib/usageHistory.js).
import diagnostics from 'node:diagnostics_channel';

export const SLOT_MS = 15 * 1000;
export const HISTORY_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
// the most hosts or paths told apart in one slot : beyond, their requests count but not by name
const MAX_NAMES = 100;
const HOUR_MS = 60 * MINUTE_MS;

// ─── by the hour, until they are kept ────────────────────────────────────────

// hour, way and name -> { hour, way, name, requests, failed, ended, ms, highest (the slowest one's ms) }
let ledger = new Map();
// the names told apart in the hour under way, each way's
let told = { hour: 0, in: new Set(), out: new Set() };

/**
 * Adds to what an hour counted.
 *
 * Args:
 *   what (object): { hour, way, name, requests, failed, ended, ms, highest }.
 */
function add({ hour, way, name, highest = 0, ...counts }) {
  const key = `${hour} ${way} ${name}`;
  const row = ledger.get(key) || { hour, way, name, requests: 0, failed: 0, ended: 0, ms: 0, highest: 0 };
  for (const [what, n] of Object.entries(counts)) row[what] += n;
  row.highest = Math.max(row.highest, highest);
  ledger.set(key, row);
}

/**
 * Counts in the hour under way. Beyond MAX_NAMES paths or hosts, the others count without their name.
 *
 * Args:
 *   way (string): in or out.
 *   name (string|null): the path or the host.
 *   counts (object): { requests, failed, ended, ms, highest }, those it adds.
 */
function note(way, name, counts) {
  const hour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  if (told.hour !== hour) told = { hour, in: new Set(), out: new Set() };
  const known = told[way];
  if (name && known.size < MAX_NAMES) known.add(name);
  add({ hour, way, name: name && known.has(name) ? name : '', ...counts });
}

/**
 * Takes what was counted by the hour since the last time.
 *
 * Returns:
 *   object[]: { hour (its start, ms), way, name, requests, failed, ended, ms, highest }.
 */
export function takeRequests() {
  const rows = [...ledger.values()];
  ledger = new Map();
  return rows;
}

/**
 * Takes back what could not be kept : it goes with the next ones.
 *
 * Args:
 *   rows (object[]): takeRequests'.
 */
export function giveBackRequests(rows) {
  rows.forEach(add);
}

// ─── the last hour ───────────────────────────────────────────────────────────

/**
 * The path a request asks for, as it is counted : without its query, and an id or a key in it as :id, so
 * the requests of one kind count together and no secret of a link is kept.
 *
 * Args:
 *   url (string): the request's address (/api/v2/job/12?x=1).
 *
 * Returns:
 *   string: the path (/api/v2/job/:id).
 */
export function pathOf(url) {
  return String(url || '/')
    .split(/[?#]/)[0]
    .split('/')
    .map((part) => (/^\d+$/.test(part) || part.length > 24 ? ':id' : part))
    .join('/');
}

/**
 * A count of requests one way, in or out.
 *
 * Args:
 *   way (string|null): in or out, for those counted by the hour too ; none : not.
 *
 * Returns:
 *   object: { begin, end, describe }.
 */
export function createCounter(way = null) {
  // { slot, requests, failed, ended, ms, names : Map host or path -> requests }, the oldest first
  let slots = [];
  const startedAt = Date.now();
  // each request under way, by the object that stands for it : when it started, and its name
  const open = new Map();

  /**
   * The slot of now, the old ones gone.
   *
   * Returns:
   *   object: the slot.
   */
  function current() {
    const slot = Math.floor(Date.now() / SLOT_MS);
    if (slots.at(-1)?.slot !== slot) {
      slots.push({ slot, requests: 0, failed: 0, ended: 0, ms: 0, names: new Map() });
      slots = slots.filter((s) => (slot - s.slot) * SLOT_MS <= HISTORY_MS);
    }
    return slots.at(-1);
  }

  /**
   * A request started.
   *
   * Args:
   *   key (object): what stands for it until its end.
   *   name (string|null): what it counts under : its host (one going out) or its path (one coming in).
   */
  function begin(key, name = null) {
    if (open.has(key)) return;
    open.set(key, { at: performance.now(), name });
    if (way) note(way, name, { requests: 1 });
    const slot = current();
    slot.requests += 1;
    if (name && (slot.names.has(name) || slot.names.size < MAX_NAMES)) slot.names.set(name, (slot.names.get(name) || 0) + 1);
  }

  /**
   * A request ended, once : what is said of it afterwards does not count.
   *
   * Args:
   *   key (object): what stands for it.
   *   options (object): { failed, timed } : timed, false for one held open on purpose (an event stream,
   *     a web socket), whose time says nothing.
   */
  function end(key, { failed = false, timed = true } = {}) {
    const started = open.get(key);
    if (started === undefined) return;
    open.delete(key);
    const slot = current();
    const ms = performance.now() - started.at;
    if (failed) slot.failed += 1;
    if (timed) {
      slot.ended += 1;
      slot.ms += ms;
    }
    if (way && (failed || timed)) note(way, started.name, { failed: failed ? 1 : 0, ...(timed ? { ended: 1, ms, highest: ms } : {}) });
  }

  /**
   * The requests of the last hour.
   *
   * Returns:
   *   object: { perMinute, underWay, requests, failed, averageMs (null when none ended), top (its most
   *     requested host or path, { name, requests } or null), history ([{ at, perMinute }], the oldest first) }.
   */
  function describe() {
    current();
    const bySlot = new Map(slots.map((s) => [s.slot, s]));
    const last = slots.at(-1).slot;
    // a point for each whole slot since the count began, a minute's requests up to its end
    const first = Math.max(Math.floor(startedAt / SLOT_MS), last - HISTORY_MS / SLOT_MS);
    const history = [];
    for (let slot = first; slot < last; slot++) {
      let perMinute = 0;
      for (let i = 0; i < MINUTE_MS / SLOT_MS; i++) perMinute += bySlot.get(slot - i)?.requests || 0;
      history.push({ at: new Date((slot + 1) * SLOT_MS).toISOString(), perMinute });
    }
    const sum = (key) => slots.reduce((total, s) => total + s[key], 0);
    const names = new Map();
    for (const s of slots) for (const [name, n] of s.names) names.set(name, (names.get(name) || 0) + n);
    const [top] = [...names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const ended = sum('ended');
    return {
      perMinute: history.at(-1)?.perMinute ?? 0,
      underWay: open.size,
      requests: sum('requests'),
      failed: sum('failed'),
      averageMs: ended ? Math.round(sum('ms') / ended) : null,
      top: top ? { name: top[0], requests: top[1] } : null,
      history,
    };
  }

  return { begin, end, describe };
}

let counters = null;

/**
 * Starts counting, once per process.
 */
export function startRequestCounts() {
  if (counters) return;
  counters = { incoming: createCounter('in'), outgoing: createCounter('out') };
  const { incoming, outgoing } = counters;
  const on = (channel, heard) => diagnostics.subscribe(channel, heard);

  // step 1 : those it gets. Failed : the server's own fault (500 and over), not a caller's
  on('http.server.request.start', ({ request, response }) => {
    incoming.begin(request, pathOf(request.url));
    // its connection closed before the answer's end (a page left) : no longer under way, not timed
    response.once('close', () => incoming.end(request, { timed: false }));
  });
  on('http.server.response.finish', ({ request, response }) => {
    const stream = String(response.getHeader('content-type') || '').startsWith('text/event-stream');
    incoming.end(request, { failed: response.statusCode >= 500, timed: !stream });
  });

  // step 2 : those it makes, with Node's http and https. Failed : no answer, or a refusal (400 and over)
  on('http.client.request.start', ({ request }) => {
    outgoing.begin(request, request.getHeader('host') || request.host || null);
    // a web socket opened, or given up without an answer
    request.once('close', () => outgoing.end(request, { timed: false }));
  });
  on('http.client.response.finish', ({ request, response }) => outgoing.end(request, { failed: response.statusCode >= 400 }));
  on('http.client.request.error', ({ request }) => outgoing.end(request, { failed: true, timed: false }));

  // step 3 : and with fetch
  on('undici:request:create', ({ request }) => {
    let host = null;
    try {
      host = new URL(String(request.origin)).host;
    } catch {
      // counted without its host
    }
    outgoing.begin(request, host);
  });
  on('undici:request:headers', ({ request, response }) => outgoing.end(request, { failed: response.statusCode >= 400 }));
  on('undici:request:error', ({ request }) => outgoing.end(request, { failed: true, timed: false }));
}

/**
 * The requests this server got and made in the last hour.
 *
 * Returns:
 *   object: { everySeconds, incoming, outgoing } : each as a counter describes it.
 */
export function describeNetwork() {
  startRequestCounts();
  return { everySeconds: SLOT_MS / 1000, incoming: counters.incoming.describe(), outgoing: counters.outgoing.describe() };
}

export default { startRequestCounts, describeNetwork };
