// A resumable playbook's checkpoints (every playbook, job_type ansible, since 7.10.0) : what its RTE recorded
// as it ran, so a paused playbook whose process is gone (its RTE restarted) starts again at its
// first unfinished task with what it had.
//
//   facts      a host's fact cache (the af_facts cache plugin : gathered facts, set_fact and
//              include_vars with cacheable), one row per host
//   var        one variable of a host : a registered result, a set_fact, an include_vars result
//              (the af_events callback plugin), one row per host and name
//   progress   the playbook's first unfinished task, and why it could not resume from there (a
//              pending handler, a dynamic include before it, a duplicate or unnamed task ...)
//
// The facts and the variables are stored encrypted (the app's ENCRYPTION_SECRET), never shown and
// never in the job's output ; they travel sealed for the RTE over its socket (lib/sealedSecrets.js).
// The progress holds task names only, plain. All of it goes when the job ends.
import mysql from "../models/db.model.js";
import crypto from "./crypto.js";
import logger from "./logger.js";

// the rows written at once at most
const BATCH = 200;

/**
 * Stores what an RTE recorded (its checkpoints item) : a host's facts replace the ones before
 * (none : removed), a variable each its own row, the progress the playbook's one.
 *
 * Args:
 *   jobId (number): the job.
 *   entries (object[]): { type: facts | vars | progress, host, value }.
 *
 * Returns:
 *   Promise<number>: the rows written.
 */
export async function storeCheckpoints(jobId, entries) {
  const rows = [];
  const gone = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    const host = String(e?.host ?? "").slice(0, 255);
    if (e?.type === "facts") {
      if (e.value === null || e.value === undefined) gone.push(host);
      else rows.push([jobId, host, "facts", "", crypto.encrypt(JSON.stringify(e.value))]);
    } else if (e?.type === "vars" && e.value && typeof e.value === "object") {
      for (const [name, value] of Object.entries(e.value)) {
        rows.push([jobId, host, "var", String(name).slice(0, 255), crypto.encrypt(JSON.stringify(value ?? null))]);
      }
    } else if (e?.type === "progress" && e.value && typeof e.value === "object") {
      rows.push([jobId, "", "progress", "", JSON.stringify(e.value)]);
    }
  }
  for (const host of gone) {
    await mysql.do("DELETE FROM AnsibleForms.`job_checkpoints` WHERE job_id=? AND host=? AND kind='facts'", [jobId, host]);
  }
  for (let i = 0; i < rows.length; i += BATCH) {
    await mysql.do(
      "INSERT INTO AnsibleForms.`job_checkpoints` (job_id, host, kind, name, value) VALUES ? ON DUPLICATE KEY UPDATE value=VALUES(value)",
      [rows.slice(i, i + BATCH)]
    );
  }
  return rows.length;
}

/**
 * A job's progress : its first unfinished task and what stops a resume from there.
 *
 * Args:
 *   jobId (number): the job.
 *
 * Returns:
 *   Promise<object|null>: { next, play, blockers, failed, restart } ; null when it kept none.
 */
export async function checkpointProgress(jobId) {
  const rows = await mysql.do("SELECT value FROM AnsibleForms.`job_checkpoints` WHERE job_id=? AND host='' AND kind='progress' AND name=''", [jobId]);
  if (!rows?.length) return null;
  try {
    return JSON.parse(rows[0].value);
  } catch {
    return null;
  }
}

/**
 * Why a playbook cannot resume from its checkpoints, if it cannot : it kept none, it stopped where
 * nothing can be restored (its blockers), or it names no task to start at.
 *
 * Args:
 *   progress (object|null): its progress (checkpointProgress).
 *
 * Returns:
 *   string|null: the reason, null when it can resume.
 */
export function resumeRefusal(progress) {
  if (!progress) return "it kept no checkpoint";
  const blockers = Array.isArray(progress.blockers) ? progress.blockers.filter(Boolean) : [];
  if (blockers.length) return blockers.join("; ");
  if (!progress.restart && !progress.next) return "it names no task to start at";
  return null;
}

/**
 * Everything a job's checkpoints hold, decrypted : what its RTE restores before it starts the
 * playbook again (sealed for it, never shown).
 *
 * Args:
 *   jobId (number): the job.
 *
 * Returns:
 *   Promise<object>: { facts: { host: {...} }, vars: { host: { name: value } }, progress }.
 */
export async function loadCheckpoints(jobId) {
  const rows = await mysql.do("SELECT host, kind, name, value FROM AnsibleForms.`job_checkpoints` WHERE job_id=?", [jobId]);
  const out = { facts: {}, vars: {}, progress: null };
  for (const r of rows || []) {
    try {
      if (r.kind === "progress") out.progress = JSON.parse(r.value);
      else if (r.kind === "facts") out.facts[r.host] = JSON.parse(crypto.decrypt(r.value));
      else if (r.kind === "var") (out.vars[r.host] ||= {})[r.name] = JSON.parse(crypto.decrypt(r.value));
    } catch (e) {
      logger.warning(`Job ${jobId}: a checkpoint of ${r.host || "the playbook"} (${r.kind} ${r.name}) could not be read: ${e.message}`);
    }
  }
  return out;
}

/**
 * Removes a job's checkpoints : it ended, or can no longer resume.
 *
 * Args:
 *   jobId (number): the job.
 *
 * Returns:
 *   Promise<void>
 */
export async function removeCheckpoints(jobId) {
  await mysql.do("DELETE FROM AnsibleForms.`job_checkpoints` WHERE job_id=?", [jobId]);
}

/**
 * Removes the checkpoints of every job that is no longer under way : one abandoned (a sweep, an RTE
 * that came back without it) ends without going through its end.
 *
 * Returns:
 *   Promise<number>: the rows removed.
 */
export async function removeEndedCheckpoints() {
  // a plain DELETE with a subquery : a multi-table DELETE (DELETE c FROM ... c JOIN ...) resolves
  // its alias against the connection's default database, and the pool's has none ("No database
  // selected" on every run of the Paused jobs task)
  const res = await mysql.do(
    "DELETE FROM AnsibleForms.`job_checkpoints` WHERE job_id NOT IN (SELECT id FROM AnsibleForms.`jobs` WHERE status IN ('running','paused'))"
  );
  return res?.affectedRows || 0;
}

export default { storeCheckpoints, checkpointProgress, resumeRefusal, loadCheckpoints, removeCheckpoints, removeEndedCheckpoints };
