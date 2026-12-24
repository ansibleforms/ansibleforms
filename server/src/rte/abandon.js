// A job an RTE can no longer finish ends as abandoned : the RTE restarted while it ran (its own
// start in database mode, rte/server.js), came back without it (runners/rteHub.js abandonLost),
// or said so itself (an abandon item, rteHub.js storeItem). One statement for all of them, so
// they leave the job alike : abandoned, its abort answered, no process and no RTE on it.
//
// The time it was abandoned at is kept with it, as the other sweeps do (models/job.model.js,
// rte/server.js) : its notification is sent from there, once (Job.notifyAbandoned).
//
// A database module : the controller and a database-mode RTE load it, never a socket-mode RTE.
import mysql from "../models/db.model.js";
import { markJob } from "../lib/tracing.js";

/**
 * Ends running jobs as abandoned : one job (id), or every job an RTE holds (host), or both. A
 * playbook paused on that RTE too : its process is gone. A resumable one with its checkpoints is
 * parked instead, paused (parkResumable) : a Resume starts it again at its first unfinished task.
 *
 * Args:
 *   where (object): { id : the job, host : the RTE's node id (jobs.host), runner : the runner
 *     the job runs on } ; at least id or host.
 *
 * Returns:
 *   Promise<number>: the jobs abandoned (0 when they had ended already).
 *
 * Raises:
 *   Error: neither id nor host given (it would abandon every running job).
 */
/**
 * Parks the resumable playbooks among the jobs an RTE lost (every playbook since 7.10.0, its
 * checkpoints kept) : paused, no process and no RTE on them, so a Resume starts them again at their
 * first unfinished task - rather than abandoned. Each says so in its output, or says why it cannot
 * resume (only Abort is left then).
 *
 * Args:
 *   where (string): the SQL condition on the jobs (alias j), its values in params.
 *   params (any[]): the condition's values.
 *
 * Returns:
 *   Promise<number[]>: the jobs parked.
 */
export async function parkResumable(where, params = []) {
  // step 1 : the playbooks of a resumable form that kept their progress
  const rows = await mysql.do(
    "SELECT j.id, c.value AS progress FROM AnsibleForms.`jobs` j JOIN AnsibleForms.`job_checkpoints` c ON c.job_id=j.id AND c.host='' AND c.kind='progress' AND c.name='' " +
      `WHERE j.job_type='ansible' AND COALESCE(j.resumable,0)=1 AND (${where})`,
    params
  );
  const parked = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    // step 2 : paused, nothing runs it ; one statement, so of two writers only one parks it
    const res = await mysql.do(
      "UPDATE AnsibleForms.`jobs` SET status='paused', pause_requested=0, abort_requested=0, host=NULL, pid=NULL, paused_at=COALESCE(paused_at, UTC_TIMESTAMP()) " +
        "WHERE id=? AND status IN ('running','paused') AND host IS NOT NULL",
      [row.id]
    );
    if (!res?.affectedRows) continue;
    parked.push(Number(row.id));
    await markJob(row.id, "paused");
    // step 3 : its line, after the last one (nothing else writes the job now)
    let progress = null;
    try {
      progress = JSON.parse(row.progress);
    } catch {
      // read as none
    }
    const why = (progress?.blockers || []).filter(Boolean).join("; ");
    const line = why
      ? `[ERROR]: the runner lost the playbook and it cannot resume (${why}): abort it`
      : `[ERROR]: the runner lost the playbook: paused, Resume starts it again at ${progress?.next ? `task ${progress.next}` : "its start"}`;
    const last = await mysql.do("SELECT COALESCE(MAX(`order`),0) AS last FROM AnsibleForms.`job_output` WHERE job_id=?", [row.id]);
    await mysql.do("INSERT INTO AnsibleForms.`job_output` set ?", [{ output: line, output_type: "stderr", job_id: row.id, order: (Number(last?.[0]?.last) || 0) + 1 }]);
  }
  return parked;
}

export async function abandonJobs({ id, host, runner } = {}) {
  if (id == null && !host) throw new Error("abandonJobs needs a job id or a runner's host");
  // step 1 : only jobs under way on an RTE (running, or a playbook paused there : its process is
  // gone with it), narrowed by what was given
  const where = ["status IN ('running','paused')"];
  const params = [];
  if (id != null) {
    where.push("id=?");
    params.push(id);
  }
  if (host) {
    where.push("host=?");
    params.push(host);
  }
  if (runner) {
    where.push("runner=?");
    params.push(runner);
  }
  // step 2 : a resumable playbook with its checkpoints is parked, paused, rather than abandoned
  // (a failure there never keeps the others from ending : they are abandoned as before)
  const parked = await parkResumable(where.map((w) => w.replace(/^(status|id|host|runner)\b/, "j.$1")).join(" AND "), params).catch(() => []);
  // the ones parked are paused now : never abandoned in the same breath
  if (parked.length) {
    where.push("id NOT IN (?)");
    params.push(parked);
  }
  // step 3 : the others abandoned, the abort flag answered, the process and the RTE let go
  const res = await mysql.do(
    "UPDATE AnsibleForms.`jobs` SET status='abandoned', abandoned_at=UTC_TIMESTAMP(), abort_requested=0, pause_requested=0, host=NULL, pid=NULL WHERE " + where.join(" AND "),
    params
  );
  return res?.changedRows || 0;
}

export default { abandonJobs, parkResumable };
