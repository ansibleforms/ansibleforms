'use strict';
// The app's own maintenance tasks (services/cron.service.js initializeSystemTasks), and the record
// of their runs (the system_task_runs table), as Jobs > System shows them.
//
// Each task is declared once here : its key, when it runs by default (its cron), what it does,
// the setting it applies and the setting of its cron. The scheduler registers it with that cron, and the
// API (models/systemTask.model.js) describes it from the same entry, so the two cannot disagree.
//
// Every task's cron is an admin's to change (its schedule setting, JOB_CLEANUP_CRON and the like,
// on the task's Schedule tab) : the declared cron is then only the default, and taskCron answers
// the one in force. The config seed reload's was a number of seconds before 7.8.0
// (CONFIG_SEED_RELOAD_SECONDS) : still read, deprecated, as a cron (lib/seedReloadCron.js).
//
// A task that only keeps things tidy (the backup, the cleanups, the config seed reload) may be
// turned off by an admin (canDisable : its switch setting, NIGHTLY_BACKUP_ENABLED and the like, on
// the task's Schedule tab) : it then does not run on its cron, Run now still runs it. The others
// keep the cluster working (jobs ended, locks freed, schedules ended and picked up) : never off.
//
// The runner hub's own loops (runners/rteHub.js : dispatch, inbound dial, ended jobs prune) are
// listed beside them (HUB_LOOPS) : they run every few seconds on their own timers (lib/hubLoops.js),
// each as often as its setting of seconds says (RUNNER_DISPATCH_SECONDS and the like, on the
// loop's Schedule tab : a cron's smallest step, a minute, is too coarse for them). What they did
// is kept in memory on each node (lib/hubLoops.js) ; their rows are a summary of each hour per
// node, a Run now pass each, and their timed failures, one per distinct error a minute at most.
//
// Each run writes one row : when it started and ended, its outcome (success or failed), a short
// result (removed 120 jobs, or the error) and the node that ran it ; every run, the ones of every
// minute that changed nothing too, so the Runs tab shows each of them. The table keeps itself
// small : its rows older than RUNS_KEEP_DAYS go, and a task keeps RUNS_KEEP_PER_TASK rows at most
// (a task of every minute : its last 16 hours or so).
import logger from './logger.js';
import mysql from '../models/db.model.js';
import { nodeId } from './role.js';
import { cronError } from './cronValidate.js';
import appConfig from '../../config/app.config.js';
import { secondsToCron } from './seedReloadCron.js';

// ─── the tasks ───────────────────────────────────────────────────────────────

// the page and tab of Settings > System of the retention settings
const RETENTION_TAB = 'general/retention';
// and of how the jobs run
const JOBS_TAB = 'jobs/limits';

/**
 * A task's schedule setting : the environment variable of its cron (changed on the task's own
 * page, Jobs > System > the task > Schedule) and its appConfig key ; for the config seed reload,
 * the deprecated variable of before it too.
 *
 * Args:
 *   env (string): the variable (JOB_CLEANUP_CRON).
 *   config (string): its appConfig key (jobCleanupCron).
 *   deprecated (object|null): the variable it replaces, still read while it is not set :
 *     { env, config, toCron } (toCron : the old value as { cron, off, exact }) ; null for none.
 *
 * Returns:
 *   object: { env, config, deprecated }.
 */
const scheduleSetting = (env, config, deprecated = null) => ({ env, config, deprecated });

/**
 * A task's switch setting : the environment variable that turns it off (false) or on (true, its
 * default), changed on the task's own page beside its cron, and its appConfig key.
 *
 * Args:
 *   env (string): the variable (NIGHTLY_BACKUP_ENABLED).
 *   config (string): its appConfig key (nightlyBackupEnabled).
 *
 * Returns:
 *   object: { env, config }.
 */
const switchSetting = (env, config) => ({ env, config });

/**
 * The maintenance tasks, in the order the scheduler registers them.
 *
 *   key: the task's name in the scheduler and in the table
 *   cron: when it runs by default (the app's timezone, LOG_TZ)
 *   name, description: what it is, in English, as the API answers it (the GUI says it in the user's
 *     language : client/src/locales, jobs.system.tasks)
 *   setting: the setting it applies - its environment variable (env), its appConfig key (config)
 *     and the page and tab of Settings > System it is changed on (tab) ; null for none
 *   schedule: the setting that changes its cron (scheduleSetting), the cron above then only its
 *     default
 *   canDisable: whether an admin may turn it off (its run only tidies up : backed up, cleaned up
 *     or reloaded some other way) ; enabledSetting is then its switch (switchSetting)
 */
export const SYSTEM_TASKS = [
  {
    key: 'abandonedJobs',
    cron: '0 * * * *',
    name: 'End abandoned jobs',
    description: 'Ends the jobs no runner took that wrote no output for a day.',
    setting: null,
    schedule: scheduleSetting('ABANDONED_JOBS_CRON', 'abandonedJobsCron'),
  },
  {
    key: 'deadNodes',
    cron: '* * * * *',
    name: 'Release stopped nodes',
    description: 'Releases what nodes and runners that stopped answering still held.',
    setting: null,
    schedule: scheduleSetting('DEAD_NODES_CRON', 'deadNodesCron'),
  },
  {
    key: 'pausedJobs',
    cron: '*/5 * * * *',
    name: 'Abort expired paused jobs',
    description: 'Aborts the jobs left paused longer than the pause time limit.',
    setting: { env: 'JOB_PAUSE_MAX_HOURS', config: 'jobPauseMaxHours', tab: JOBS_TAB },
    schedule: scheduleSetting('PAUSED_JOBS_CRON', 'pausedJobsCron'),
  },
  {
    key: 'scheduleEnds',
    cron: '* * * * *',
    name: 'End finished schedules',
    description: 'Turns off or deletes the schedules that reached their end.',
    setting: null,
    schedule: scheduleSetting('SCHEDULE_ENDS_CRON', 'scheduleEndsCron'),
  },
  {
    key: 'approvalTimeouts',
    cron: '* * * * *',
    name: 'End expired approvals',
    description: 'Approves or rejects the jobs whose approval timed out.',
    setting: { env: 'APPROVAL_MAX_HOURS', config: 'approvalMaxHours', tab: JOBS_TAB },
    schedule: scheduleSetting('APPROVAL_TIMEOUTS_CRON', 'approvalTimeoutsCron'),
  },
  {
    key: 'scheduleResync',
    cron: '*/5 * * * *',
    name: 'Sync schedules',
    description: 'Brings the scheduler in line with the saved schedules and repository pulls.',
    setting: null,
    schedule: scheduleSetting('SCHEDULE_RESYNC_CRON', 'scheduleResyncCron'),
  },
  {
    key: 'tokenCleanup',
    cron: '0 3 * * *',
    name: 'Remove expired tokens',
    description: 'Deletes expired sign-in tokens, API tokens and token revocations.',
    setting: null,
    schedule: scheduleSetting('TOKEN_CLEANUP_CRON', 'tokenCleanupCron'),
    canDisable: true,
    enabledSetting: switchSetting('TOKEN_CLEANUP_ENABLED', 'tokenCleanupEnabled'),
  },
  {
    key: 'auditCleanup',
    cron: '30 3 * * *',
    name: 'Remove old audit entries',
    description: 'Deletes the audit log entries older than the audit retention.',
    setting: { env: 'AUDIT_RETENTION_DAYS', config: 'auditRetentionDays', tab: RETENTION_TAB },
    schedule: scheduleSetting('AUDIT_CLEANUP_CRON', 'auditCleanupCron'),
    canDisable: true,
    enabledSetting: switchSetting('AUDIT_CLEANUP_ENABLED', 'auditCleanupEnabled'),
  },
  {
    key: 'jobCleanup',
    cron: '30 2 * * *',
    name: 'Remove old jobs',
    description: 'Deletes finished jobs older than the job retention, with their output.',
    setting: { env: 'JOB_RETENTION_DAYS', config: 'jobRetentionDays', tab: RETENTION_TAB },
    schedule: scheduleSetting('JOB_CLEANUP_CRON', 'jobCleanupCron'),
    canDisable: true,
    enabledSetting: switchSetting('JOB_CLEANUP_ENABLED', 'jobCleanupEnabled'),
  },
  {
    key: 'nightlyBackup',
    cron: '0 0 * * *',
    name: 'Back up the database',
    description: 'Backs up the database, keeping only the newest automatic backups.',
    setting: { env: 'NIGHTLY_BACKUP_RETENTION', config: 'nightlyBackupRetention', tab: RETENTION_TAB },
    schedule: scheduleSetting('NIGHTLY_BACKUP_CRON', 'nightlyBackupCron'),
    canDisable: true,
    enabledSetting: switchSetting('NIGHTLY_BACKUP_ENABLED', 'nightlyBackupEnabled'),
  },
  {
    key: 'storedJobsCleanup',
    cron: '0 4 * * *',
    name: 'Remove unused stored jobs',
    description: 'Deletes expired or unused stored jobs, and forgets long-gone nodes.',
    setting: { env: 'STORED_JOB_UNUSED_DAYS', config: 'storedJobUnusedDays', tab: RETENTION_TAB },
    schedule: scheduleSetting('STORED_JOB_CLEANUP_CRON', 'storedJobCleanupCron'),
    canDisable: true,
    enabledSetting: switchSetting('STORED_JOB_CLEANUP_ENABLED', 'storedJobCleanupEnabled'),
  },
  {
    key: 'configSeedReload',
    cron: '* * * * *',
    name: 'Reapply the config seed',
    description: 'Applies the config seed file again whenever its content changes.',
    setting: null,
    // before 7.8.0 a number of seconds (CONFIG_SEED_RELOAD_SECONDS) : deprecated, removed in 8.0.0,
    // still read as a cron while CONFIG_SEED_RELOAD_CRON is not set
    schedule: scheduleSetting('CONFIG_SEED_RELOAD_CRON', 'configSeedReloadCron', {
      env: 'CONFIG_SEED_RELOAD_SECONDS',
      config: 'configSeedReloadSeconds',
      toCron: secondsToCron,
    }),
    canDisable: true,
    enabledSetting: switchSetting('CONFIG_SEED_RELOAD_ENABLED', 'configSeedReloadEnabled'),
  },
];

// the tasks by their key
const TASKS = new Map(SYSTEM_TASKS.map((task) => [task.key, task]));

/**
 * A runner hub loop's schedule setting : the environment variable of its seconds (changed on the
 * loop's own page, Jobs > System > the loop > Schedule), its appConfig key, and the seconds it
 * takes, whole, from min to max.
 *
 * Args:
 *   env (string): the variable (RUNNER_DISPATCH_SECONDS).
 *   config (string): its appConfig key (runnerDispatchSeconds).
 *   min (number): the fewest seconds.
 *   max (number): the most seconds.
 *
 * Returns:
 *   object: { env, config, min, max }.
 */
const secondsSetting = (env, config, min, max) => ({ env, config, min, max });

/**
 * The runner hub's own loops (runners/rteHub.js), listed after the tasks : each runs every so many
 * seconds on its own timer (lib/hubLoops.js), on every controller node, its seconds a setting.
 *
 *   key: the loop's name in the table of runs (its failures) and in the API
 *   seconds: how often it runs by default
 *   name, description: what it is, in English, as the API answers it (the GUI says it in the
 *     user's language : client/src/locales, jobs.system.tasks)
 *   schedule: the setting of its seconds and their bounds (secondsSetting), the seconds above then
 *     only its default
 */
export const HUB_LOOPS = [
  {
    key: 'runnerDispatch',
    seconds: 2,
    name: 'Send jobs to runners',
    description: 'Hands the waiting jobs, and requests to abort them, to their runners.',
    schedule: secondsSetting('RUNNER_DISPATCH_SECONDS', 'runnerDispatchSeconds', 1, 60),
  },
  {
    key: 'runnerDial',
    seconds: 10,
    name: 'Dial inbound runners',
    description: 'Connects to the inbound runners this node is responsible for.',
    schedule: secondsSetting('RUNNER_DIAL_SECONDS', 'runnerDialSeconds', 2, 300),
  },
  {
    key: 'runnerPrune',
    seconds: 60,
    name: 'Prune stale runner jobs',
    description: 'Drops what this node kept of runner jobs that ended on another node.',
    schedule: secondsSetting('RUNNER_PRUNE_SECONDS', 'runnerPruneSeconds', 10, 3600),
  },
];

// the loops by their key
const LOOPS = new Map(HUB_LOOPS.map((loop) => [loop.key, loop]));

/**
 * One of the runner hub's loops by its key.
 *
 * Args:
 *   key (string): the loop's key (runnerDispatch).
 *
 * Returns:
 *   object|null: its entry of HUB_LOOPS, or null for a key no loop has.
 */
export function hubLoop(key) {
  return LOOPS.get(String(key)) || null;
}

// every loop's setting of seconds, by its variable
export const LOOP_SETTINGS = HUB_LOOPS.map((loop) => ({
  key: loop.key,
  env: loop.schedule.env,
  config: loop.schedule.config,
  default: loop.seconds,
  min: loop.schedule.min,
  max: loop.schedule.max,
}));

/**
 * Why a value cannot be a loop's seconds, or null when it can : a whole number from the loop's
 * fewest seconds to its most.
 *
 * Args:
 *   loop (object): the loop's entry of HUB_LOOPS.
 *   value (number|string): the seconds.
 *
 * Returns:
 *   string|null: the problem, in English, or null.
 */
export function loopSecondsProblem(loop, value) {
  const { min, max } = loop.schedule;
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  const n = /^\d+$/.test(text) ? parseInt(text, 10) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) return `must be a whole number of seconds from ${min} to ${max}`;
  return null;
}

/**
 * How often a loop runs : its setting's seconds when set and valid, else its default. A value
 * out of its bounds (written by hand in the environment, never through the app, which checks it)
 * is passed over for the default.
 *
 * Args:
 *   key (string): the loop's key.
 *
 * Returns:
 *   number: its seconds.
 *
 * Raises:
 *   Error: when no loop has that key.
 */
export function loopSeconds(key) {
  const loop = hubLoop(key);
  if (!loop) throw new Error(`No runner hub loop is named ${key}`);
  const set = scheduleValue(loop);
  if (!set || loopSecondsProblem(loop, set)) return loop.seconds;
  return parseInt(set, 10);
}

/**
 * A maintenance task by its key.
 *
 * Args:
 *   key (string): the task's key (jobCleanup).
 *
 * Returns:
 *   object|null: its entry of SYSTEM_TASKS, or null for a key no task has.
 */
export function systemTask(key) {
  return TASKS.get(String(key)) || null;
}

// every task's cron setting, by its variable
export const SCHEDULE_SETTINGS = SYSTEM_TASKS.filter((task) => task.schedule).map((task) => ({
  key: task.key,
  env: task.schedule.env,
  config: task.schedule.config,
  default: task.cron,
}));

// every switch setting of a task that may be turned off, by its variable
export const ENABLED_SETTINGS = SYSTEM_TASKS.filter((task) => task.canDisable).map((task) => ({
  key: task.key,
  env: task.enabledSetting.env,
  config: task.enabledSetting.config,
}));

/**
 * A switch setting's value read as on or off : false or 0 (any case) turns it off ; anything else,
 * and not set at all, leaves it on (the default).
 *
 * Args:
 *   value (string|boolean|undefined): the variable's value.
 *
 * Returns:
 *   boolean: true for on.
 */
export function switchedOnValue(value) {
  if (typeof value === 'boolean') return value;
  return !/^(false|0)$/i.test(String(value ?? '').trim());
}

/**
 * Why a value cannot be a switch setting's, or null when it can : true, false, 1 or 0 (any case).
 *
 * Args:
 *   value (string): the value.
 *
 * Returns:
 *   string|null: the problem, in English, or null.
 */
export function switchValueProblem(value) {
  return /^(true|false|1|0)$/i.test(String(value ?? '').trim()) ? null : 'must be true or false';
}

/**
 * Why a cron cannot be a task's schedule, or null when it can : five fields (minute, hour,
 * day of the month, month, day of the week ; croner's sixth, the seconds, is not offered), that
 * croner accepts and that occurs again (lib/cronValidate.js, the schedules' own check).
 *
 * Args:
 *   cron (string): the cron.
 *
 * Returns:
 *   string|null: the problem, in English, or null.
 */
export function scheduleCronProblem(cron) {
  const value = String(cron ?? '').trim();
  if (!value) return 'must be a cron expression';
  if (value.split(/\s+/).length !== 5) return 'must be a cron of 5 fields (minute hour day month weekday)';
  const problem = cronError(value);
  return problem ? `is not a cron that runs: ${problem}` : null;
}

/**
 * The cron a task runs on : its schedule setting's when one is set and valid, else the deprecated
 * variable's it replaces when that one is set (the config seed reload's seconds, as a cron that
 * may have 6 fields), else the declared one. A value that is not a valid cron (written by hand in
 * the environment, never through the app, which checks it) is passed over for the declared one,
 * and the scheduler logs it.
 *
 * Args:
 *   key (string): the task's key.
 *
 * Returns:
 *   string: its cron (the declared one for a deprecated value that turns the task off : it does
 *     not run, taskEnabled says so).
 *
 * Raises:
 *   Error: when no task has that key : a typo in the scheduler fails at its start rather than
 *     registering nothing.
 */
export function taskCron(key) {
  const task = systemTask(key);
  if (!task) throw new Error(`No system task is named ${key}`);
  const set = scheduleValue(task);
  if (set) return scheduleCronProblem(set) ? task.cron : set;
  const deprecated = deprecatedSchedule(task);
  return deprecated?.cron || task.cron;
}

/**
 * The deprecated variable a task's cron still comes from : set, and the schedule setting that
 * replaces it not set (which always wins). Only the config seed reload has one
 * (CONFIG_SEED_RELOAD_SECONDS, lib/seedReloadCron.js).
 *
 * Args:
 *   task (object): the task's entry of SYSTEM_TASKS.
 *
 * Returns:
 *   object|null: { env, value, cron, off, exact }, or null when none is in force.
 */
export function deprecatedSchedule(task) {
  const deprecated = task?.schedule?.deprecated;
  if (!deprecated || scheduleValue(task)) return null;
  const value = String(appConfig[deprecated.config] ?? '').trim();
  if (!value) return null;
  return { env: deprecated.env, value, ...deprecated.toCron(value) };
}

/**
 * Whether an admin left a task on (its switch setting, NIGHTLY_BACKUP_ENABLED and the like) : a
 * task that cannot be turned off always is, whatever its variable says.
 *
 * Args:
 *   key (string): the task's key.
 *
 * Returns:
 *   boolean: false only for a task that may be turned off, and was.
 */
export function taskSwitchedOn(key) {
  const task = systemTask(key);
  if (!task?.canDisable) return true;
  return switchedOnValue(appConfig[task.enabledSetting.config]);
}

/**
 * Whether a task can run here at all, on its cron or with Run now : the config seed reload only
 * with a seed (CONFIG_SEED_PATH) and not turned off by its deprecated seconds (0), every other
 * task always. An admin's switch does not change it : a task turned off still runs with Run now.
 *
 * Args:
 *   key (string): the task's key.
 *
 * Returns:
 *   boolean: true when it can run.
 */
export function taskRunnable(key) {
  const task = systemTask(key);
  if (!task) return false;
  if (task.key === 'configSeedReload') return !!appConfig.configSeedPath && !deprecatedSchedule(task)?.off;
  return true;
}

/**
 * Whether a task runs on its cron here and now : it can run (taskRunnable) and an admin did not
 * turn it off (taskSwitchedOn).
 *
 * Args:
 *   key (string): the task's key.
 *
 * Returns:
 *   boolean: true when it runs on its cron.
 */
export function taskEnabled(key) {
  return taskRunnable(key) && taskSwitchedOn(key);
}

/**
 * The value a task's schedule setting holds, as it is set ('' : not set, the default applies) : a
 * task's cron, or a runner hub loop's seconds.
 *
 * Args:
 *   task (object): the task's entry of SYSTEM_TASKS, or a loop's of HUB_LOOPS.
 *
 * Returns:
 *   string: the setting's value, trimmed ; '' for a task without one.
 */
export function scheduleValue(task) {
  if (!task?.schedule) return '';
  return String(appConfig[task.schedule.config] ?? '').trim();
}

// ─── the record of their runs ────────────────────────────────────────────────

// the rows kept : this many days, and this many per task at most (a task of every minute that
// changes something at every run would otherwise add 1440 rows a day)
export const RUNS_KEEP_DAYS = 30;
export const RUNS_KEEP_PER_TASK = 1000;
// the table is pruned at most this often, after a run is recorded
export const PRUNE_EVERY_MS = 60 * 60 * 1000;
// the longest result kept (the column's size)
const RESULT_MAX = 1000;

// when this process last pruned the table (0 : not yet, the first recorded run does)
let lastPrune = 0;
// the most a run's launched_by holds (its column is varchar(250))
const LAUNCHED_BY_MAX = 250;
// who asked the next run of a task with Run now, by its key (launchNext) : taken by that run
const launchers = new Map();

/**
 * Who launched a run, as the Jobs list names a job's user (its User column) : the username, then
 * its type in brackets ("admin (local)", "jane (ldap)").
 *
 * Args:
 *   user (object|null): the user who asked, as the request carries it ({ username, type }).
 *
 * Returns:
 *   string|null: the name, null for no user (a timed run).
 */
export function launcherName(user) {
  if (!user?.username) return null;
  return `${user.username} (${user.type || 'local'})`.slice(0, LAUNCHED_BY_MAX);
}

/**
 * Says who launched the next run of a task (Run now, services/cron.service.js runSystemTaskNow),
 * just before its croner job is triggered : that run takes it (recorded), a timed one never
 * finds one.
 *
 * Args:
 *   key (string): the task's key.
 *   launchedBy (string|null): who launched it (launcherName), null for none.
 */
export function launchNext(key, launchedBy) {
  if (launchedBy) launchers.set(key, launchedBy);
  else launchers.delete(key);
}

/**
 * Takes who launched a task's run (launchNext), once : null when none did (a timed run).
 *
 * Args:
 *   key (string): the task's key.
 *
 * Returns:
 *   string|null: who launched it.
 */
export function takeLauncher(key) {
  const launchedBy = launchers.get(key) ?? null;
  launchers.delete(key);
  return launchedBy;
}

/**
 * A count with its noun, singular or plural : "1 job", "120 jobs".
 *
 * Args:
 *   n (number): the count.
 *   one (string): the noun for one.
 *   many (string): the noun for several (one + 's' when not given).
 *
 * Returns:
 *   string: the count and its noun.
 */
export function counted(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The parts of a result as one sentence : joined with commas, its first letter a capital.
 *
 * Args:
 *   parts (string[]): what the run did, each in a few words (removed 2 runners).
 *   empty (string): the sentence when there is no part (Nothing to free).
 *
 * Returns:
 *   string: the sentence.
 */
export function sentence(parts, empty) {
  const text = (parts || []).filter(Boolean).join(', ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : empty;
}

/**
 * Removes the old rows of the table : the ones older than RUNS_KEEP_DAYS, then each task's
 * beyond its latest RUNS_KEEP_PER_TASK. Never throws : a failure is logged, and the next prune
 * tries again.
 *
 * Returns:
 *   Promise<number>: the rows removed.
 */
export async function pruneRuns() {
  let removed = 0;
  try {
    // step 1 : the rows older than the days kept (started_at is UTC)
    const old = await mysql.do(
      'DELETE FROM AnsibleForms.`system_task_runs` WHERE started_at < UTC_TIMESTAMP() - INTERVAL ? DAY',
      [RUNS_KEEP_DAYS],
      true,
    );
    removed += old?.affectedRows || 0;
    // step 2 : each task's rows beyond the ones kept, its latest first (a derived table : MySQL
    // takes no LIMIT in an IN subquery)
    for (const task of [...SYSTEM_TASKS, ...HUB_LOOPS]) {
      const extra = await mysql.do(
        'DELETE FROM AnsibleForms.`system_task_runs` WHERE task_key = ? AND id NOT IN (' +
          'SELECT id FROM (SELECT id FROM AnsibleForms.`system_task_runs` WHERE task_key = ? ' +
          'ORDER BY started_at DESC, id DESC LIMIT ?) kept)',
        [task.key, task.key, RUNS_KEEP_PER_TASK],
        true,
      );
      removed += extra?.affectedRows || 0;
    }
    if (removed > 0) logger.debug(`Removed ${removed} old run(s) of the system tasks`);
  } catch (err) {
    logger.warning(`Could not prune the runs of the system tasks: ${err.message || err}`);
  }
  return removed;
}

/**
 * Writes one run of a task, a row of its own. Never throws : a run that cannot be written is
 * logged (unless quiet : its caller says it), the task itself has run.
 *
 * Args:
 *   task (object): the task's entry of SYSTEM_TASKS (or a loop's of HUB_LOOPS : its hourly
 *     summary, a Run now pass or a timed failure).
 *   run (object): { startedAt (Date), endedAt (Date), outcome (success, failed), result (string),
 *     changed (number : what the run changed, 0 for nothing), launchedBy (string|null : who
 *     started it with Run now, launcherName ; null or left out for a timed run) }.
 *   options (object): { onError (function|null) : a row that cannot be written is handed to it,
 *     (err) => ..., instead of logged here : the caller logs it (lib/hubLoops.js, once an hour) }.
 *
 * Returns:
 *   Promise<boolean>: whether the run was written.
 */
export async function recordRun(task, run, { onError = null } = {}) {
  const result = String(run.result ?? '').slice(0, RESULT_MAX);
  const launchedBy = run.launchedBy ? String(run.launchedBy).slice(0, LAUNCHED_BY_MAX) : null;
  try {
    // step 1 : its row
    await mysql.do(
      'INSERT INTO AnsibleForms.`system_task_runs` (task_key, started_at, ended_at, outcome, result, node, launched_by) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
      [task.key, run.startedAt, run.endedAt, run.outcome, result, nodeId, launchedBy],
      true,
    );
  } catch (err) {
    if (onError) onError(err);
    else logger.warning(`Could not record the run of the system task ${task.key}: ${err.message || err}`);
    return false;
  }
  // step 2 : the table kept small, once an hour at most
  if (Date.now() - lastPrune >= PRUNE_EVERY_MS) {
    lastPrune = Date.now();
    await pruneRuns();
  }
  return true;
}

/**
 * A task's run, recorded : the run's own work, then one row (recordRun) with its outcome and
 * result. The work returns { result, changed, failed } :
 *   result: what it did, in a few words (Removed 120 jobs) ;
 *   changed: how much it changed (0 : nothing) ;
 *   failed: true when a part of it failed (its result then says what).
 * A work that throws is a failed run, with the error as its result ; the error is logged and
 * goes no further, as the tasks never threw into the scheduler.
 *
 * Args:
 *   key (string): the task's key.
 *   fn (function): the run's work, async.
 *
 * Returns:
 *   function: the recorded run, async, resolving to the run written ({ outcome, result, changed }).
 *
 * Raises:
 *   Error: when no task has that key (at the scheduler's start).
 */
export function recorded(key, fn) {
  const task = systemTask(key);
  if (!task) throw new Error(`No system task is named ${key}`);
  return async (...args) => {
    // step 1 : the work, and who launched it (Run now : launchNext ; a timed run has none)
    const launchedBy = takeLauncher(key);
    const startedAt = new Date();
    let run;
    try {
      const out = (await fn(...args)) || {};
      run = {
        outcome: out.failed ? 'failed' : 'success',
        result: out.result || '',
        changed: Number(out.changed) || 0,
      };
    } catch (err) {
      logger.error(`The system task ${key} failed:`, err);
      run = { outcome: 'failed', result: err?.message || String(err), changed: 0 };
    }
    // step 2 : its row
    await recordRun(task, { ...run, startedAt, endedAt: new Date(), launchedBy });
    return run;
  };
}

// tests only : the next recorded run prunes again, and no run has a launcher waiting
export function resetPruneForTests() {
  lastPrune = 0;
  launchers.clear();
}

export default { SYSTEM_TASKS, HUB_LOOPS, SCHEDULE_SETTINGS, ENABLED_SETTINGS, LOOP_SETTINGS, systemTask, hubLoop, loopSeconds, loopSecondsProblem, taskCron, deprecatedSchedule, taskEnabled, taskRunnable, taskSwitchedOn, switchedOnValue, switchValueProblem, scheduleValue, scheduleCronProblem, counted, sentence, pruneRuns, recordRun, recorded, launcherName, launchNext, takeLauncher };
