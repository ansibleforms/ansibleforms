/******************************************************************/
/*                                                                */
/*  A job's light read, handed from the start-up screen to the    */
/*  job's page                                                    */
/*                                                                */
/*  A reload of a job's page (/jobs/42) shows the start-up screen */
/*  (AppLoadingScreen) while the app starts : it asks for the job */
/*  without its output (GET /api/v2/job/:id?output=0) right away  */
/*  and draws its facts. The job's page (pages/jobs.vue) then     */
/*  takes that read instead of asking again : already answered,   */
/*  its first frame shows the facts the start-up screen showed ;  */
/*  still on its way, the page waits for it.                      */
/*                                                                */
/*  Short-lived and taken once : a read older than a few seconds, */
/*  or one the page took already, is asked again, so a job opened */
/*  later never shows an old state of it.                         */
/*                                                                */
/******************************************************************/
import axios from 'axios';

// how long a read the start-up screen asked for is kept for the page, in milliseconds : the
// app's start takes a second or two, more on a slow link
export const SUMMARY_TTL_MS = 15000;

// the reads on hand, by the job's id : { at, promise, data } - data once answered
const entries = new Map();

/**
 * The read on hand for a job, when it is fresh ; an old one is forgotten.
 *
 * Args:
 *   id (number|string): the job.
 *
 * Returns:
 *   object|null: { at, promise, data }, or null.
 */
function fresh(id) {
  const key = String(id);
  const entry = entries.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > SUMMARY_TTL_MS) {
    entries.delete(key);
    return null;
  }
  return entry;
}

/**
 * The job's light read itself : its row without its output.
 *
 * Args:
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<object>: the job, as GET /api/v2/job/:id?output=0 sends it.
 */
async function lightRead(id) {
  const result = await axios.get(`/api/v2/job/${id}`, { params: { output: 0 } });
  return result.data;
}

/**
 * Asks for a job's light read and keeps it for the job's page (the start-up screen). The app's
 * token goes with it : the request interceptor of plugins/index.js is installed before the app
 * is drawn.
 *
 * Args:
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<object>: the job ; rejected when the read fails (the read is then forgotten).
 */
export function askJobSummary(id) {
  const key = String(id);
  const entry = { at: Date.now(), data: null, promise: null };
  entry.promise = lightRead(id).then((data) => {
    entry.data = data;
    return data;
  });
  // failed : nothing kept, the page asks for itself
  entry.promise.catch(() => {
    if (entries.get(key) === entry) entries.delete(key);
  });
  entries.set(key, entry);
  return entry.promise;
}

/**
 * The job's light read when it is already answered, taken (the job's page, as it is set up) :
 * the page draws it from its first frame.
 *
 * Args:
 *   id (number|string): the job.
 *
 * Returns:
 *   object|null: the job without its output, or null when none is on hand yet.
 */
export function answeredJobSummary(id) {
  const entry = fresh(id);
  if (!entry?.data) return null;
  entries.delete(String(id));
  return entry.data;
}

/**
 * The job's light read for the job's page : the start-up screen's when one is on hand (taken,
 * answered or still on its way), else asked now.
 *
 * Args:
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<object>: the job without its output.
 */
export function readJobSummary(id) {
  const entry = fresh(id);
  if (entry) {
    entries.delete(String(id));
    return entry.promise;
  }
  return lightRead(id);
}

export default { askJobSummary, answeredJobSummary, readJobSummary, SUMMARY_TTL_MS };
