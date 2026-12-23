'use strict';

import logger from "../lib/logger.js";
import Job, { guardLaunch, filterRawFormDataOf, declaredReservedFields } from "./job.model.js";
import yaml from 'yaml';
import CrudModel from './crud.model.js';
import mysql from './db.model.js';
import cronService from '../services/cron.service.js';
import { Cron } from 'croner';
import { nodeId, NODE_DEAD_SECONDS, uptimeSeconds } from '../lib/role.js';

// a schedule launch older than this is released whatever its node says
const LAUNCH_MAX_MINUTES = 10;
import Form from './form.model.js';
import Errors from '../lib/errors.js';
import ScheduleRepo from './scheduleRepo.model.js';
import { nextRun as rruleNextRun, nextRunAsync as rruleNextRunAsync, validateRruleAsync, normalizeRrule } from '../lib/scheduleRrule.js';
import { runsUntil } from '../lib/scheduleUpcoming.js';
import { oneTimeRunOf, tableMoment } from '../lib/oneTimeRun.js';
// how a schedule ends : never, on a date or after a number of runs, then turned off or removed
import { checkEnd, endReached, runsBeforeEnd, endActionOf, onceActionOf } from '../lib/scheduleEnd.js';

// where a schedule comes from and what its file says : the schedules repository's to write
// (models/scheduleRepo.model.js), never a request body's
const REPOSITORY_FIELDS = ['repository', 'repo_file', 'launch_options'];
import Audit from './audit.model.js';
import { storedJobOfLaunch } from '../lib/storedJobUse.js';
import { takeCheckToggle, assertCheckAllowed } from '../lib/checkMode.js';

/**
 * Adds when a schedule runs next (next_run, an ISO string or null) : its cron's next occurrence,
 * in the scheduler's timezone, a repository schedule's next rrule occurrence, in the rrule's own
 * zone, or its one time run while that is still ahead. Computed, never stored - the schedules
 * table shows it.
 *
 * Args:
 *   row (object): a schedule as read from the table.
 *   rruleNext (Date|null): its rrule's next run, when it was worked out already (withNextRunAsync).
 *
 * Returns:
 *   object: the schedule with next_run.
 */
function withNextRun(row, rruleNext = undefined) {
  let next = null;
  // turned off : it does not run next
  if (row.enabled !== undefined && row.enabled !== null && !Number(row.enabled)) return { ...row, next_run: null };
  // at its end (its date passed, or its runs done) : it does not run again
  if (endReached(row)) return { ...row, next_run: null };
  try {
    if (row.one_time_run) {
      // its one run, while it is ahead
      if (new Date(row.one_time_run) > new Date()) next = new Date(row.one_time_run);
    } else if (row.rrule) {
      next = rruleNext === undefined ? rruleNextRun(row.rrule) : rruleNext;
    } else if (row.cron) {
      const cron = new Cron(row.cron, { paused: true, timezone: cronService.timezone });
      next = cron.nextRun();
      cron.stop();
    }
  } catch {
    next = null;
  }
  // a run after its end (its end_at, or its runs left none) is no next run
  if (next && !row.one_time_run && !runsBeforeEnd([next], row).length) next = null;
  return { ...row, next_run: next ? next.toISOString() : null };
}

/**
 * The user a planned job was planned by (Schedule.plan), as its owner column records it, for the
 * audit entry of a launch that failed : the failure is theirs, not the Schedule Service's.
 *
 * Args:
 *   schedule (object): the schedule row (owner : the user, as JSON ; empty for a schedule).
 *
 * Returns:
 *   object|null: the owner ; null for a schedule, or an owner that cannot be read.
 */
function plannedOwnerOf(schedule) {
  if (!schedule?.owner) return null;
  try {
    const owner = JSON.parse(schedule.owner);
    return owner && typeof owner === 'object' && owner.username ? owner : null;
  } catch {
    return null;
  }
}

/**
 * Whether a launch failed because it was refused (an AccessDeniedError from Job.launch : the
 * owner's roles no longer allow the form), as the MCP entries tell a refusal (mcp/tools.js
 * isRefusal), so the audit log says denied, not failure.
 *
 * Args:
 *   err (Error): what the launch threw.
 *
 * Returns:
 *   boolean: true for a refusal.
 */
function isLaunchRefusal(err) {
  return err?.name === 'AccessDeniedError' || err?.name === 'ForbiddenError';
}

/**
 * withNextRun, a rrule's next run awaited (lib/scheduleRrule.js nextRunAsync) : the process goes
 * on while the schedules list is worked out.
 *
 * Args:
 *   row (object): a schedule as read from the table.
 *
 * Returns:
 *   Promise<object>: the schedule with next_run.
 */
async function withNextRunAsync(row) {
  const on = row.enabled === undefined || row.enabled === null || !!Number(row.enabled);
  if (on && !row.one_time_run && row.rrule) return withNextRun(row, await rruleNextRunAsync(row.rrule));
  return withNextRun(row);
}

/**
 * Checks the timing a schedule kept in the app is given and leaves it exactly one : a one time run
 * (one_time_run, its moment), a rrule (checked) or a cron. A rrule sent with a one time run is
 * refused ; a rrule wins over a cron sent with it ; the timing given replaces the one it had (the
 * other two cleared). None of them given, nothing changes ; a one time run taken off without a
 * cron or a rrule in its place is refused. The pair before 7.8.0 (one_time_run true with run_at)
 * is read as a one time run at run_at (lib/oneTimeRun.js, deprecated).
 *
 * Args:
 *   data (object): the request body (changed in place).
 *   current (object|null): the schedule as it is (an update), null for a new one.
 *
 * Returns:
 *   Promise<void>
 *
 * Raises:
 *   Errors.BadRequestError: the rrule or the moment is refused, a rrule sent with a one time run,
 *     or a one time run taken off with nothing in its place.
 */
async function checkAppTiming(data, current = null) {
  oneTimeRunOf(data, 'api');
  const given = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  const rrule = data.rrule !== undefined ? normalizeRrule(data.rrule) : undefined;
  if (given(data.one_time_run)) {
    if (rrule) throw new Errors.BadRequestError("A one time run has no rrule: send either, not both.");
    data.one_time_run = tableMoment(data.one_time_run);
    data.cron = null;
    data.rrule = null;
    return;
  }
  if (rrule) {
    const errors = await validateRruleAsync(rrule);
    if (errors.length) throw new Errors.BadRequestError(`The rrule is refused: ${errors.join(" ")}`);
    data.rrule = rrule;
    data.cron = null;
    data.one_time_run = null;
    return;
  }
  if (data.rrule !== undefined) data.rrule = null;
  if (given(data.cron)) {
    data.rrule = null;
    data.one_time_run = null;
    return;
  }
  // a one time run taken off, nothing in its place
  if (data.one_time_run !== undefined && current?.one_time_run && !current?.cron && !current?.rrule) {
    throw new Errors.BadRequestError("A schedule needs a cron, a rrule or a one time run.");
  }
  if (data.one_time_run !== undefined) data.one_time_run = null;
}

/**
 * Writes a scheduled launch to the audit log. No request launches it, so the audit middleware
 * never sees it, and once the job history is pruned this entry is the record of what ran.
 *
 * Args:
 *   schedule (object): the schedule row (id, name, owner).
 *   form (string): the form it launches.
 *   user (object|null): the user it ran as (a planned job's owner, or the schedule service) ;
 *       null for the schedule service (a schedule, or an owner that cannot be read).
 *   planned (boolean): whether it is a job planned by a user (Schedule.plan).
 *   outcome (string): success, failure, or denied (the launch was refused).
 *   jobId (number|undefined): the job it started.
 *   error (string|undefined): why it failed.
 *
 * Returns:
 *   Promise<void>: resolved once written ; Audit.log never throws.
 */
async function auditScheduledLaunch(schedule, form, user, planned, outcome, jobId, error) {
  await Audit.log({
    user: user && user.username ? user : { username: 'Schedule Service', type: 'schedule' },
    action: 'schedule.launch',
    targetType: 'job',
    target: jobId ?? null,
    outcome,
    detail: {
      schedule: schedule?.name,
      scheduleId: schedule?.id,
      form,
      planned,
      ...(error ? { error } : {}),
    },
  });
}

class Schedule extends CrudModel {
  static modelName = 'schedule';

  /** A schedule with when it runs next (next_run), as the list shows it : for one row read alone. */
  static withNextRun(row) {
    return withNextRun(row);
  }

  static async create(data) {
    logger.info(`Creating schedule ${data.name}`);
    // where it comes from is never a request body's
    for (const key of REPOSITORY_FIELDS) delete data[key];
    // the pair before 7.8.0 (one_time_run true with run_at) read as a one time run at run_at
    oneTimeRunOf(data, 'api');
    // a schedule while a schedules repository is used : saved, and written there as a new entry
    // waiting for its Push, with its own timing (a cron, a rrule or a one time run). A job a user
    // plans ("Run later") is plan()'s, never written there
    const active = await ScheduleRepo.activeRepository();
    if (active) return ScheduleRepo.create(active, data);
    // kept in the app : a cron, a rrule (checked) or a one time run
    await checkAppTiming(data);
    // how it ends (checked) : never, on a date or after a number of runs ; a one time run has
    // no end, only whether it is removed after its run
    checkEnd(data, null, !!data.one_time_run);
    // `owner` is written by plan() alone. A request body that carries one is somebody
    // choosing which user a schedule runs as - drop it, like the internal fields below.
    delete data.owner
    // nor its raw form data : an admin-level schedule runs with its own extra vars, the form's
    // values are only kept for a planned run (plan), which is checked against them when it fires
    delete data.raw_form_data
    // nor a stored job : a schedule made from a stored job keeps its own copy of the values (its
    // extra vars), edited apart from the stored job, so its runs are no uses of that stored job
    // and do not keep it from expiring. Only a planned run (plan) names one.
    delete data.stored_job_id
    // a new schedule waits for its time : idle, not without a state
    data.state = 'idle'
    return super.create(this.modelName, data);
  }

  /**
   * Plan a one-time run of a form : "Run later" for a user with allowPlannedJobs but
   * without allowScheduledJobs.
   *
   * A schedule launches as the 'Schedule Service' user with the admin role, and its
   * extra_vars are trusted as server-side configuration (reserved `__x__` keys are kept,
   * no launch validation). That is right for allowScheduledJobs, which is an admin-level
   * right, and exactly wrong for a planner : the form's role filter, the reserved-key
   * strip and the `ansibleforms_user` a playbook asserts on would all be bypassed by
   * waiting a minute. So a planned job is held to what launching the form right now
   * would allow :
   *   - one-time only, with its moment (one_time_run) ; no cron, no rrule, nothing recurring ;
   *   - only a form the user may run (Form.load with the user's roles), checked here ;
   *   - verbose only with allowVerboseMode, and check mode only with allowCheckMode, as a launch ;
   *   - only the fields below are taken from the request - not status, state, output,
   *     queue_id, and above all not owner ;
   *   - `owner` records the user, and launch() runs the job AS that user, through the
   *     same reserved-key strip and launch validation as a launch from the browser ;
   *   - `stored_job_id`, the stored job the values came from (the form opened with
   *     ?storedJob=<id>, or Load), is kept only when this user sees it and it is of this form
   *     (lib/storedJobUse.js) ; launch() names it to Job.launch, which checks it again and
   *     records its last use when the run fires, not now.
   *
   * @param {object} user the authenticated user (req.user.user)
   * @param {object} data the request body
   * @returns {Promise<number>} the id of the new schedule
   * @throws {Errors.BadRequestError} no name or moment, extra_vars or raw_form_data not a
   *   dictionary
   * @throws {Errors.ValidationError} launch validation 'enforce' refuses the field values
   * @throws {Errors.AccessDeniedError} no allowPlannedJobs, not one-time, a form the user may
   *   not run, verbose mode without allowVerboseMode, or check mode without allowCheckMode
   */
  static async plan(user, data = {}) {
    if (!user?.options?.allowPlannedJobs) {
      throw new Errors.AccessDeniedError("You do not have permission to plan jobs.");
    }
    // recurring (a cron, a rrule, or the old flag saying not once) : not a plan
    const notOnce = [false, 0, '0', 'false'].includes(data.one_time_run) || (data.one_time_run === undefined && !data.run_at);
    if (notOnce || data.cron || data.rrule) {
      throw new Errors.AccessDeniedError("You can only plan a one-time run. Recurring schedules need the 'allowScheduledJobs' role option.");
    }
    // its moment : one_time_run, or the pair before 7.8.0 (one_time_run true with run_at)
    if ([true, 1, '1', 'true'].includes(data.one_time_run) && !data.run_at) throw new Errors.BadRequestError("A planned job needs the moment of its run (one_time_run).");
    oneTimeRunOf(data, 'api');
    if (!data.one_time_run) throw new Errors.BadRequestError("A planned job needs the moment of its run (one_time_run).");
    const moment = tableMoment(data.one_time_run);
    if (!data.name) throw new Errors.BadRequestError("A planned job needs a name.");
    const formName = data.form || '';
    // the same role filter the launch applies. Form.load throws its own AccessDeniedError
    // for a form that exists but is not this user's ; an unknown form comes back empty.
    // Both answer the same, so planning does not reveal which forms exist.
    const noAccess = new Errors.AccessDeniedError(`You do not have access to form '${formName}'`);
    let formConfig;
    try {
      formConfig = await Form.load(user?.roles || [], formName);
    } catch (err) {
      if (err?.name === 'AccessDeniedError') throw noAccess;
      throw err;
    }
    if (!formName || !formConfig?.forms?.length) throw noAccess;
    let extravars;
    try {
      extravars = yaml.parse(data.extra_vars || '{}');
    } catch (e) {
      throw new Errors.BadRequestError(`Extra vars is not valid yaml: ${e.message}`);
    }
    if (extravars === null || extravars === undefined) extravars = {};
    if (typeof extravars !== 'object' || Array.isArray(extravars)) {
      throw new Errors.BadRequestError("Extra vars is not a valid dictionary.");
    }
    if (extravars.__verbose__ && !user?.options?.allowVerboseMode) {
      throw new Errors.AccessDeniedError("You do not have permission to run jobs in verbose mode.");
    }
    // A planned run is launched like a browser launch, with launch validation, so it keeps
    // the raw field values that validation reads. They are checked now as well : under
    // 'enforce' a run that would be refused when it fires - with nobody there to see it, a
    // one-time schedule is deleted after its run - is refused while the user is looking.
    let rawFormData = data.raw_form_data ?? {};
    if (typeof rawFormData === 'string') {
      try {
        rawFormData = rawFormData.trim() ? JSON.parse(rawFormData) : {};
      } catch (e) {
        throw new Errors.BadRequestError(`Raw form data is not valid json: ${e.message}`);
      }
    }
    if (rawFormData === null || typeof rawFormData !== 'object' || Array.isArray(rawFormData)) {
      throw new Errors.BadRequestError("Raw form data is not a valid dictionary.");
    }
    // the check toggle (lib/checkMode.js) : allowed now as when the run fires, and no form output
    const checked = structuredClone(extravars);
    if (takeCheckToggle(checked, declaredReservedFields(formConfig.forms[0]))) assertCheckAllowed(user, formConfig.forms[0]);
    await guardLaunch({ form: formName, formConfig, formObj: formConfig.forms[0], user, rawFormData, extravars: checked });
    // the stored job the values came from : kept when this user may use it for this form, else
    // dropped (logged by storedJobOfLaunch) and the run is planned without one. Its last use is
    // not written here : planning is no launch, the run counts when it fires (launch below).
    const storedJobId = await storedJobOfLaunch(user, data.stored_job_id, formName, formConfig.forms[0]);
    // the identity the job will run as : the user object of the token, as it is now - the
    // same object a launch from the browser puts in `ansibleforms_user`, so a playbook sees
    // the same fields either way (displayName, the oid of an Entra ID user...). It is the
    // signed payload's `user`, not the token : no secrets in it. Its groups are not in the
    // token (#1036) : the jwt strategy put them back on it (lib/userGroups.js), and the
    // planned run keeps them here, as they are now.
    const owner = { ...user, groups: user.groups || [], roles: user.roles || [], options: user.options || {} };
    logger.info(`Planning a one-time run of form '${formName}' for ${user.username} at ${moment} UTC`);
    return super.create(this.modelName, {
      name: data.name,
      form: formName,
      one_time_run: moment,
      extra_vars: data.extra_vars || '',
      // filtered on the server as a job's are : no password, even one in a list row, and
      // nothing the form does not declare
      raw_form_data: Object.keys(rawFormData).length ? JSON.stringify(filterRawFormDataOf(formConfig.forms[0], rawFormData)) : null,
      owner: JSON.stringify(owner),
      // the stored job it was planned from, checked above ; none without one
      stored_job_id: storedJobId,
      // the user's job : removed after its run, always (lib/scheduleEnd.js onceActionOf)
      remove_after_run: 1,
      // it waits for its time : idle
      state: 'idle',
    });
  }

  static async update(data, id) {
    // drop unwanted fields from update, used internal only
    // last_run, output, state, status, queue_id
    delete data.last_run
    delete data.output
    delete data.state
    delete data.queue_id
    // nobody re-assigns who a planned job runs as ; clearing it would turn it into an
    // admin-level schedule. Nor the values it was planned with, checked when it was planned
    delete data.owner
    delete data.raw_form_data
    // nor the stored job it was planned from : set by plan() alone (a schedule never has one)
    delete data.stored_job_id
    // nor the jobs it started : counted by launch() alone
    delete data.run_count
    logger.info(`Updating schedule ${(data.name) ? data.name : id}`);
    // where it comes from is never changed by an edit
    for (const key of REPOSITORY_FIELDS) delete data[key];
    // the pair before 7.8.0 (one_time_run true with run_at) read as a one time run at run_at
    oneTimeRunOf(data, 'api');
    // (an id that is not there is answered by the update below)
    const current = await super.findById(this.modelName, id).catch(() => null);
    // a repository's : its file is written (only what changed), then its row
    if (current?.repository) {
      return ScheduleRepo.update(current, data);
    }
    // an app's : timed by a cron, a rrule or once (checked), exactly one
    await checkAppTiming(data, current);
    // how it ends (checked, merged with the end it had) : none for a one time run
    const once = data.one_time_run !== undefined ? !!data.one_time_run : !!current?.one_time_run;
    checkEnd(data, current, once);
    return super.update(this.modelName, data, id);
  }
  static async delete(id) {
    logger.info(`Deleting schedule ${id}`);
    const current = await super.findById(this.modelName, id).catch(() => null);
    // a repository's : its file goes too (the repository's Push sends the removal to git)
    if (current?.repository) {
      return ScheduleRepo.delete(current);
    }
    return super.delete(this.modelName, id);
  }
  static async findAll() {
    logger.info("Finding all schedules");
    const rows = await super.findAll(this.modelName);
    return Array.isArray(rows) ? Promise.all(rows.map(withNextRunAsync)) : rows;
  }
  /**
   * Every run the schedules have ahead up to a moment, one entry per run.
   *
   * Args:
   *   until (Date): the moment they come before.
   *
   * Returns:
   *   Promise<object[]>: { id, name, form, next_run } of each run, the next one first.
   */
  static async upcoming(until) {
    const rows = await Schedule.findAll();
    const runs = await Promise.all((Array.isArray(rows) ? rows : []).map(async (row) =>
      (await runsUntil(row, until, cronService.timezone)).map((at) => ({ id: row.id, name: row.name, form: row.form, next_run: at.toISOString() }))
    ));
    return runs.flat().sort((a, b) => a.next_run.localeCompare(b.next_run));
  }
  static async findById(id) {
    logger.info(`Finding schedule ${id}`);
    return super.findById(this.modelName, id);
  }

  static async findByName(name) {
    logger.info(`Finding schedule ${name}`);
    return super.findByName(this.modelName, name);
  }

  static async queue(id) {
    // set to queued
    logger.info(`Queuing schedule ${id}`);
    // One statement, so the next queue number is read and written atomically. Reading every
    // row, computing max+1 and writing it back let a cron tick and a manual queue interleave
    // and hand two schedules the same queue_id, which is the ordering the processor depends
    // on (ORDER BY queue_id LIMIT 1).
    //
    // The derived table is required: MySQL refuses a subquery reading the same table an
    // UPDATE targets unless it is wrapped one level deeper.
    //
    // Its subquery takes shared locks on every row, then the UPDATE wants its own row : two
    // schedules queued in the same instant (cron ticks of the same minute) deadlock, and
    // InnoDB rolls one back. Run again, or that occurrence of the schedule was lost (#1214).
    // Safe to run twice : it only sets the state and a fresh queue number.
    await mysql.doRetryingDeadlock(
      "UPDATE AnsibleForms.`schedule` SET state='queued', queue_id=(SELECT n FROM (SELECT COALESCE(MAX(queue_id),0)+1 AS n FROM AnsibleForms.`schedule`) t) WHERE id=?",
      [id]);
    logger.info(`Queued schedule ${id}`);
  }

  // Back to idle, the launches nobody will finish : the node launching it stopped answering, it
  // is older than LAUNCH_MAX_MINUTES (a launch only hands the job over, it takes seconds), or -
  // atStart, the worker's start - its own from before this process started and those from before
  // 7. A launch an app node (or this process) is doing right now is left alone.
  static async releaseStale({ atStart = false } = {}) {
    const res = await mysql.do(
      "UPDATE AnsibleForms.`schedule` s SET s.state='idle', s.claim_node=NULL WHERE s.state='running' AND (" +
        "(s.claim_node IS NOT NULL AND NOT EXISTS (SELECT 1 FROM AnsibleForms.`nodes` n WHERE n.id = s.claim_node AND n.last_seen > (NOW() - INTERVAL ? SECOND)))" +
        " OR s.claim_since < (NOW() - INTERVAL ? MINUTE)" +
        (atStart ? " OR (s.claim_node = ? AND s.claim_since < (NOW() - INTERVAL ? SECOND)) OR s.claim_node IS NULL" : "") + ")",
      atStart ? [NODE_DEAD_SECONDS, LAUNCH_MAX_MINUTES, nodeId, uptimeSeconds()] : [NODE_DEAD_SECONDS, LAUNCH_MAX_MINUTES], true);
    if (res?.affectedRows) CrudModel.changed(this.modelName);
    return res?.affectedRows || 0;
  }

  static async launch(id) {
    let status = "success";
    let output;
    // whether it started a job : run_count counts those
    let started = false;
    const schedule = await super.findById(this.modelName, id);
    const currentDate = new Date()

    // Claim the schedule before doing any work.
    //
    // Nothing ever wrote state='running', so both guards that test for it were dead: the
    // queue processor's "is one still running" check in init/index.js (which exists for
    // two instances sharing a database) and the cron trigger's own check. The row stayed
    // 'queued' for the whole run, so the processor's next pass - 10 seconds later - saw
    // the same queued schedule and launched it again.
    //
    // And a CONDITIONAL claim : only a schedule still 'queued' is taken, so two processes
    // reading the same queued row launch it once - the one whose update matched.
    // It names the node that launches it : a node that goes away mid-launch (an app node handling
    // POST /schedule/:id/launch during a deploy) would otherwise leave it 'running', and the
    // queue processor refuses to start anything while one is (Schedule.releaseStale).
    const claimed = await mysql.do(
      "UPDATE AnsibleForms.`schedule` SET state='running', claim_node=?, claim_since=NOW() WHERE id=? AND state='queued'", [nodeId, id], true);
    if (!claimed?.affectedRows) {
      logger.info(`Schedule ${id} is no longer queued, another process launched it`);
      return;
    }
    CrudModel.changed(this.modelName);

    try {
      // All of this is inside the try now. It used to run before it, so a schedule whose
      // extra_vars were not a dictionary THREW out of launch() with the row still
      // 'queued' - and the processor picked it straight back up, every 10 seconds,
      // forever, logging the same failure each time. A bad schedule must fail once and
      // be recorded as failed, not spin.
      const form = schedule.form;
      let user = {};
      let extravars = yaml.parse(schedule.extra_vars || '{}');
      // null and arrays are also typeof 'object' ; those reached the spread below and
      // died with an unhelpful TypeError
      if (typeof extravars !== 'object' || extravars === null || Array.isArray(extravars)) {
        throw new Error("Extra vars is not a valid dictionary.");
      }
      // a repository schedule's prompts (its file's limit, job_tags, inventory ...) as the
      // reserved extra vars the job reads ; over the extra data, as the prompts are apart
      // from its extra vars
      if (schedule.launch_options) {
        let options;
        try {
          options = JSON.parse(schedule.launch_options);
        } catch (e) {
          throw new Error(`The launch options of this schedule cannot be read: ${e.message}`, { cause: e });
        }
        if (options && typeof options === 'object' && !Array.isArray(options)) extravars = { ...extravars, ...options };
      }
      // A planned job (Schedule.plan) runs as the user who planned it ; anything else is
      // an admin-level schedule and runs as the Schedule Service. A planned job whose
      // owner cannot be read FAILS - falling back to the admin user would hand it exactly
      // the rights plan() exists to keep from it.
      const planned = !!schedule.owner;
      if (planned) {
        user = JSON.parse(schedule.owner);
        if (!user || typeof user !== 'object' || !user.username) {
          throw new Error("The user this job was planned for cannot be read.");
        }
      } else {
        user.id = 0;
        user.username = 'Schedule Service';
        user.type = 'schedule';
        user.groups = [];
        user.roles = ['admin'];
      }
      // the schedule's own record, for the playbook : added by the server after the launch
      // validation (serverExtravars), it is not form output
      const scheduleInfo = { ...schedule };
      delete scheduleInfo.owner;
      delete scheduleInfo.output;
      delete scheduleInfo.status;
      delete scheduleInfo.state;
      delete scheduleInfo.last_run;
      delete scheduleInfo.cron;
      delete scheduleInfo.rrule;
      delete scheduleInfo.launch_options;
      delete scheduleInfo.extra_vars;
      delete scheduleInfo.raw_form_data;
      // run_at : the moment of its one run as a playbook read it before 7.8.0 (one_time_run holds
      // it now) - a copy kept for those playbooks, deprecated, removed in 8
      scheduleInfo.run_at = schedule.one_time_run ?? null;
      delete scheduleInfo.stored_job_id;
      // a planned job's raw field values, for the launch validation (Schedule.plan)
      let rawFormData = {};
      if (planned && schedule.raw_form_data) {
        try {
          rawFormData = JSON.parse(schedule.raw_form_data) || {};
        } catch (e) {
          throw new Error(`The raw form data of this planned job cannot be read: ${e.message}`, { cause: e });
        }
      }
      // Job.launch is fire-and-forget and returns { id } - always truthy - so the else
      // below was unreachable and a schedule whose playbook failed still read 'success'.
      // Report what is actually known: the job was STARTED, and name it so the operator
      // can follow it. The job's own status is the verdict on the run.
      //
      // fromClient for a planned job : its extra_vars came from a request body, so they get
      // the reserved-key strip and launch validation a launch from the browser gets.
      // Job.launch loads the form with the owner's roles, so a role taken off the form
      // since the planning is honoured too.
      //
      // A planned run names the stored job it was planned from : Job.launch checks it again, as
      // the owner (it may have been deleted, or unshared, since), and records its last use now
      // that the run fires. A schedule names none, even one made from a stored job : it keeps
      // its own copy of the values, so its runs are no uses of that stored job.
      const storedJobId = planned ? (schedule.stored_job_id ?? null) : null;
      // the job keeps the schedule that started it (jobs.schedule_id) : its Runs tab lists those
      // jobs, and run_count counts them
      const launched = await Job.launch({ form, user, extravars, rawFormData, fromClient: planned, serverExtravars: { schedule: scheduleInfo }, storedJobId, scheduleId: schedule.id });
      if (launched?.id) {
        output = `The schedule started job ${launched.id}.\nThis says the job was launched, not that it succeeded - open that job to see how it ended.`;
      } else {
        output = `The schedule ran but no job was created.\nCheck the job log that launched the schedule for more details.`;
        status = "failed";
      }
      // no request launched it, so the audit middleware never sees it : written here, as the
      // user it ran as (a planned job's owner, or the schedule service), naming the job
      await auditScheduledLaunch(schedule, form, user, planned, launched?.id ? 'success' : 'failure', launched?.id, launched?.id ? undefined : 'no job was created');
      // a job started : counted, toward the end after a number of runs (lib/scheduleEnd.js)
      if (launched?.id) started = true;
    } catch (err) {
      logger.error("Errors in schedule launch: ", err);
      output = "Failed to launch: " + err.message;
      status = "failed";
      // as the user it would have run as : a planned job's owner when it can be read (else the
      // Schedule Service) ; denied when the launch was refused, failure for anything else
      await auditScheduledLaunch(schedule, schedule.form, plannedOwnerOf(schedule), !!schedule.owner, isLaunchRefusal(err) ? 'denied' : 'failure', undefined, err.message || String(err));
    }
    // A one-time schedule is deleted after its run, BEFORE anything sets it idle : idle, its
    // moment passed and still enabled, it is exactly what the cron's every-minute check queues,
    // so a delete that failed after the idle write launched it again, every minute, for ever.
    if(schedule.one_time_run){
      await this.endOneTime(schedule, { output, status, last_run: currentDate, started });
      return;
    }
    await super.update(this.modelName, { output, status, state: 'idle', last_run: currentDate }, id);
    if (started) {
      // counted in the row itself, never from the copy read before the launch : a run now and
      // the scheduler's own may both count
      await mysql.do("UPDATE AnsibleForms.`schedule` SET run_count = COALESCE(run_count,0) + 1 WHERE id=?", [id], true);
      // that run its last one (its end_count reached) : it ends now, rather than at its next time
      const counted = (await mysql.do("SELECT * FROM AnsibleForms.`schedule` WHERE id=?", [id], true))?.[0];
      const reason = endReached(counted);
      if (reason) await this.endSchedule(counted, reason);
    }
  }

  /**
   * Ends a schedule timed by a cron or a rrule that reached its end (lib/scheduleEnd.js
   * endReached) : turned off (enabled 0) or removed, as its end_action says, and dropped from the
   * cron or rrule registry either way. Written to the log and the audit, as the Schedule Service.
   *
   * A schedule from a schedules repository is managed by its file : it is only ever turned off
   * here, its row never removed, even when its end_action says remove - removing the row would
   * have the next pull bring it back from its entry, and only a change of its file removes it.
   * Its next pull keeps it off while its end is reached (lib/repoObjects/schedules.js valuesOf).
   *
   * Args:
   *   schedule (object): the schedule row ({ id, name, end_action, repository, ... }).
   *   reason (string): what ended it : 'date' or 'count'.
   *
   * Returns:
   *   Promise<string|null>: 'disable' or 'remove', what was done ; null when it failed (logged).
   */
  static async endSchedule(schedule, reason) {
    const id = schedule.id;
    const action = endActionOf(schedule);
    const why = reason === 'count' ? `its ${schedule.end_count} run(s) are done` : `its end date passed`;
    let done = null;
    try {
      if (action === 'remove') {
        logger.info(`Removing schedule '${schedule.name}' (ID: ${id}): ${why}`);
        try {
          await super.delete(this.modelName, id);
          done = 'remove';
        } catch (err) {
          // a seeded schedule is read only, the database refused it : turned off instead
          logger.error(`Could not remove schedule '${schedule.name}', turning it off instead: ${err.message || err}`);
        }
      }
      if (!done) {
        logger.info(`Turning off schedule '${schedule.name}' (ID: ${id}): ${why}`);
        // straight to the row : the scheduler's own state, not an edit of its configuration (the
        // crud update refuses a seeded schedule, and a repository's is written to its file)
        await mysql.do("UPDATE AnsibleForms.`schedule` SET enabled=0 WHERE id=?", [id], true);
        CrudModel.changed(this.modelName);
        done = 'disable';
      }
    } catch (err) {
      logger.error(`Could not end schedule '${schedule.name}' (ID: ${id}): ${err.message || err}`);
    }
    // no longer fired, either way
    cronService.removeSchedule(id);
    await Audit.log({
      user: { username: 'Schedule Service', type: 'schedule' },
      action: 'schedule.end',
      targetType: 'schedule',
      target: schedule.name,
      outcome: done ? 'success' : 'failure',
      detail: { scheduleId: id, reason, action: done || action, ...(schedule.repository ? { repository: schedule.repository } : {}) },
    });
    return done;
  }

  /**
   * Ends the schedules timed by a cron or a rrule whose end is reached and that are still on :
   * their end date passed meanwhile (between two of their runs), or their runs done (a pull put
   * one back on). The scheduler's sweep, every minute (services/cron.service.js).
   *
   * Returns:
   *   Promise<number>: how many were ended.
   */
  static async endReachedSchedules() {
    const rows = await mysql.do(
      "SELECT * FROM AnsibleForms.`schedule` WHERE COALESCE(enabled,1)=1 AND one_time_run IS NULL AND " +
        "((ends='date' AND end_at IS NOT NULL AND end_at <= ?) OR (ends='count' AND end_count IS NOT NULL AND COALESCE(run_count,0) >= end_count))",
      [new Date()], true);
    let ended = 0;
    for (const row of rows || []) {
      const reason = endReached(row);
      if (!reason) continue;
      if (await this.endSchedule(row, reason)) ended++;
    }
    return ended;
  }

  /**
   * Ends a one-time schedule after its run, dropped from the cron registry either way : deleted
   * when its remove_after_run says so (the default ; always a job a user planned), else turned off
   * (enabled 0 : the cron skips it, Run now still runs it) and kept with its outcome. A schedule
   * from a schedules repository is managed by its file : only ever turned off, never deleted here
   * (its next pull drops it when its entry says remove_after_run, lib/scheduleEnd.js
   * onceActionOf). When the delete fails (a seeded schedule is read only, the database refused
   * it), it is turned off instead, with its outcome, in one statement - never idle and enabled,
   * which would launch it again.
   *
   * Args:
   *   schedule (object): the schedule row ({ id, name, remove_after_run, owner, repository }).
   *   outcome (object): { output, status, last_run, started (whether it started a job) } of this
   *     run.
   *
   * Returns:
   *   Promise<void>: once it is deleted or turned off (a failure of both is logged).
   */
  static async endOneTime(schedule, outcome) {
    const id = schedule.id;
    const action = onceActionOf(schedule);
    let done = null;
    if (action === 'remove') {
      logger.info(`Deleting one-time schedule '${schedule.name}' after execution`);
      try {
        await super.delete(this.modelName, id);
        done = 'remove';
      } catch (err) {
        logger.error(`Could not delete one-time schedule '${schedule.name}', turning it off instead: ${err.message || err}`);
      }
    } else {
      logger.info(`Turning off one-time schedule '${schedule.name}' after execution, kept with its outcome`);
    }
    if (!done) {
      try {
        // straight to the row : the crud update refuses a seeded schedule, and this is the
        // scheduler's own state, not an edit of its configuration
        await mysql.do(
          "UPDATE AnsibleForms.`schedule` SET output=?, status=?, last_run=?, state='idle', enabled=0, claim_node=NULL, run_count=COALESCE(run_count,0)+? WHERE id=?",
          [outcome.output, outcome.status, outcome.last_run, outcome.started ? 1 : 0, id], true);
        CrudModel.changed(this.modelName);
        done = 'disable';
      } catch (e) {
        logger.error(`Could not turn off one-time schedule '${schedule.name}' either: ${e.message || e}`);
      }
    }
    // Remove from cron service to stop checking
    cronService.removeSchedule(id);
    // a schedule's own end in the audit, as the other ends (endSchedule) ; a job a user planned
    // is that user's job, its launch entry says enough
    if (!schedule.owner) {
      await Audit.log({
        user: { username: 'Schedule Service', type: 'schedule' },
        action: 'schedule.end',
        targetType: 'schedule',
        target: schedule.name,
        outcome: done ? 'success' : 'failure',
        detail: { scheduleId: id, reason: 'once', action: done || action, ...(schedule.repository ? { repository: schedule.repository } : {}) },
      });
    }
  }
}

export default  Schedule;
