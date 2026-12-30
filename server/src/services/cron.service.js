'use strict';

import { Cron as Croner } from 'croner';
import logger from '../lib/logger.js';
import { confirmWorkerLock } from '../lib/workerLock.js';
import mysql from '../models/db.model.js';
import Repository from '../models/repository.model.js';
import Lock from '../models/lock.model.js';
import Schedule from '../models/schedule.model.js';
import Runner from '../models/runner.model.js';
// imported rather than injected like Job/Token/BackupModel : audit.model only pulls
// in the db pool and the logger, so there is no cycle to avoid here
import Audit from '../models/audit.model.js';
// same reasoning as Audit : lib/seed pulls in the models and the logger, and nothing it
// touches imports this service back, so there is no cycle to avoid by injecting it
import { reloadConfigSeed } from '../lib/seed.js';
import logConfig from '../../config/log.config.js';
import dayjs from 'dayjs';
import { forgetOldNodes } from '../lib/nodes.js';
import { nodeId } from '../lib/role.js';
import { purgeRevocations } from '../lib/tokenRevocation.js';
import ApiToken from '../models/apiToken.model.js';
import { resumeAbandoned } from '../lib/jobResume.js';
import { nextRunsAsync, limits as rruleLimits, TIMEOUT as RRULE_TIMEOUT } from '../lib/scheduleRrule.js';
// the stored jobs cleanup's query : expired, or unused for longer than their days
import { cleanupQuery } from '../lib/storedJobExpiry.js';
// the backups the retention rotates : the nightly ones and the ones before an upgrade
import { NIGHTLY_BACKUP, isAutomaticBackup } from '../lib/automaticBackup.js';
// the passwords of the stored jobs from before they were left out
import { cleanStoredPasswords } from '../lib/storedJobValues.js';
// whether a schedule reached its end (its end date passed, or its runs done)
import { endReached } from '../lib/scheduleEnd.js';
// the maintenance tasks' crons, and the record of their runs (Jobs > System)
import { taskCron, taskEnabled, taskRunnable, taskSwitchedOn, deprecatedSchedule, recorded, counted, sentence, systemTask, scheduleValue, launchNext } from '../lib/systemTasks.js';
import { ENABLED } from "../lib/enabledRecords.js";

// the cron registry is re-read from the database even without a change notice (lib/epochs.js),
// in case one was missed : the system task scheduleResync (SCHEDULE_RESYNC_CRON)

/**
 * What a resync did, as the scheduleResync task's result : what it added, updated and removed,
 * or what it keeps when nothing changed ; the parts that failed first.
 *
 * Args:
 *   done (object): resync's answer ({ added, updated, removed, schedules, repositories, failed }).
 *
 * Returns:
 *   string: the sentence (Added 1, removed 2 ; Loaded 12 schedules and 3 repository pulls).
 */
export function resyncResult(done) {
  const changes = [];
  if (done.added) changes.push(`added ${done.added}`);
  if (done.updated) changes.push(`updated ${done.updated}`);
  if (done.removed) changes.push(`removed ${done.removed}`);
  const kept = `loaded ${counted(done.schedules, 'schedule')} and ${counted(done.repositories, 'repository pull')}`;
  const failures = (done.failed || []).map((f) => `failed on ${f}`);
  return sentence([...failures, ...(changes.length ? changes : [kept])], 'Nothing to sync');
}

/**
 * A background task's run, tied to the worker lock : before each tick it confirms, on the lock's
 * own connection, that this process still holds the lock (lib/workerLock.js confirmWorkerLock).
 * A process that lost it - another worker took over, or the database is unreachable - runs no
 * pull, no schedule, no backup, no seed reload and no sweep, from that tick on, whether or not
 * it has noticed the loss and exited yet. Once it holds the lock again, the ticks run again.
 *
 * Args:
 *   fn (function): the task's run.
 *
 * Returns:
 *   function: the guarded run.
 */
export function whileWorker(fn) {
  return async (...args) => {
    const held = await confirmWorkerLock().catch(() => false);
    if (!held) {
      logger.debug('A background task was skipped: this process does not hold the worker lock');
      return;
    }
    return fn(...args);
  };
}

// every task of the registry is a Croner whose run is guarded by whileWorker : one place, so a
// task added later cannot forget it. A Croner built without a run (validateCronExpression) is
// left as it is.
class Cron extends Croner {
  constructor(pattern, options, fn) {
    super(pattern, options, typeof fn === 'function' ? whileWorker(fn) : fn);
  }
}

const scheduleSignature = (oneTimeRun, cron, rrule) =>
  `${oneTimeRun ? new Date(oneTimeRun).getTime() : ''}|${cron || ''}|${rrule || ''}`;

/**
 * Centralized Cron Service
 * Manages all scheduled tasks for repositories and schedules
 * Uses the application timezone from LOG_TZ (via log.config.js)
 *
 * It runs in the worker only (the process holding the worker lock) : `active` turns on when
 * the worker starts it (initializeAll). Until then every add/remove is a no-op, so the
 * controllers can call it in any process - in an app node the change reaches the worker
 * through the database (resync, on the change notice of lib/epochs.js).
 */
class CronService {
  constructor() {
    this.jobs = {
      repositories: new Map(),
      schedules: new Map(),
      system: new Map() // For maintenance tasks
    };
    // what each registered entry was built from, so a resync only touches what changed
    this.signatures = {
      repositories: new Map(),
      schedules: new Map(),
    };
    // the registration of each rrule schedule under way : one made or removed meanwhile ends it
    this.rruleTurns = new Map();
    this.active = false;
    // the system tasks (initializeSystemTasks) run on this node : what rescheduleSystemTask
    // checks before rescheduling
    this.systemTasksStarted = false;
    // each system task's work by its key, so a task is registered again on a new cron
    // (rescheduleSystemTask) with the work it was started with
    this.systemWork = new Map();
    this.lastResync = null;
    this.timezone = logConfig.tz;
    logger.info(`Cron service initialized with timezone: ${this.timezone}`);
  }

  /**
   * Validate a cron expression
   */
  validateCronExpression(cronExpression) {
    try {
      // Try to create a Cron instance - it will throw if invalid
      const test = new Cron(cronExpression, { paused: true });
      test.stop();
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * Add or update a repository cron job
   */
  addRepository(name, cronExpression) {
    if (!this.active) return;
    try {
      // Remove existing job if any
      this.removeRepository(name);

      if (!cronExpression || cronExpression.trim() === '') {
        logger.debug(`No cron expression for repository ${name}, skipping`);
        return;
      }

      // Validate cron expression
      if (!this.validateCronExpression(cronExpression)) {
        logger.error(`Invalid cron expression for repository ${name}: ${cronExpression}`);
        return;
      }

      // Create new cron job with Croner
      const task = new Cron(cronExpression, {
        timezone: this.timezone,
        paused: true,
        protect: true // Prevent overlapping runs
      }, async () => {
        logger.info(`Cron triggered for repository: ${name}`);
        try {
          // Check if repository is already running
          const repos = await mysql.do(
            `SELECT status FROM AnsibleForms.\`repositories\` WHERE name=? AND COALESCE(status,'')<>'running' AND ${ENABLED}`,
            [name],
            true
          );
          
          if (repos.length > 0) {
            // skip the pull while the designer holds the lock : it is editing the
            // working trees and may write form files at any moment ; a git pull
            // racing those writes could corrupt them (issue #414)
            if (await Lock.isHeld()) {
              logger.debug(`Designer lock held, skipping cron pull for ${name}`);
            } else if (await Repository.hasLocalChanges(name)) {
              // skip the pull while the working tree has uncommitted/unpushed
              // changes (e.g. the designer is mid-edit) : pulling would conflict
              // and flip the status to 'failed' on every tick
              logger.debug(`Repository ${name} has local changes, skipping cron pull`);
            } else {
              await Repository.pull(name, { by: 'schedule' }).catch((e) => {
                logger.error(`Failed to pull repository ${name}:`, e);
              });
            }
          } else {
            logger.debug(`Repository ${name} is already running, skipping cron execution`);
          }
        } catch (err) {
          logger.error(`Error in repository cron job for ${name}:`, err);
        }
      });

      task.resume();
      this.jobs.repositories.set(name, task);
      this.signatures.repositories.set(name, cronExpression);
      logger.info(`Added cron job for repository: ${name} with schedule: ${cronExpression}`);
    } catch (err) {
      logger.error(`Failed to add repository cron job for ${name}:`, err);
    }
  }

  /**
   * Remove a repository cron job
   */
  removeRepository(name) {
    this.signatures.repositories.delete(name);
    const task = this.jobs.repositories.get(name);
    if (task) {
      task.stop();
      this.jobs.repositories.delete(name);
      logger.info(`Removed cron job for repository: ${name}`);
    }
  }

  /**
   * Queues a schedule whose time came, unless it is turned off or already queued or running (that
   * run is left to finish) : the cron and the rrule tasks alike. The claim in Schedule.launch
   * makes it launch once, whatever process reads the queue. One at its end (its end date passed,
   * or its runs done : lib/scheduleEnd.js) never launches : it is ended instead, turned off or
   * removed as its end_action says (Schedule.endSchedule).
   *
   * Args:
   *   id (number): the schedule.
   *   name (string): its name, for the log.
   *
   * Returns:
   *   Promise<void>
   */
  async queueIfIdle(id, name) {
    const schedules = await mysql.do(
      // turned off (enabled 0) : this occurrence is skipped, Run now still runs it
      "SELECT id, name, one_time_run, ends, end_at, end_count, end_action, run_count, repository FROM AnsibleForms.`schedule` WHERE id=? AND COALESCE(enabled,1)=1 AND COALESCE(state,'')<>'running' AND COALESCE(state,'')<>'queued'",
      [id],
      true
    );
    // at its end : not launched, ended now (turned off or removed, and no longer registered)
    const reason = schedules.length > 0 ? endReached(schedules[0]) : null;
    if (reason) {
      logger.info(`Schedule ${name} (ID: ${id}) reached its end, it is not launched`);
      await Schedule.endSchedule(schedules[0], reason);
    } else if (schedules.length > 0) {
      await Schedule.queue(id);
    } else {
      logger.debug(`Schedule ${name} (ID: ${id}) is off, running or queued, skipping this run`);
    }
  }

  /**
   * Registers a repository schedule's next run, worked out from its iCal rrule in the rrule's own
   * zone (lib/scheduleRrule.js, awaited : the process goes on meanwhile) : a one-shot task at that
   * moment that queues it, as a cron task does, then registers the run after it. The queueing is
   * the worker's only (whileWorker) ; the next run is registered either way, so a process that
   * holds the worker lock again later still has the schedule. A rule with no run ahead (its COUNT
   * or UNTIL passed) registers nothing. A rule whose runs took too long to work out is not dropped
   * : a task tries again once the rule is no longer given up. One that failed otherwise (its thread
   * did not start or stopped) is forgotten, so the next resync registers it again.
   *
   * Args:
   *   id (number): the schedule.
   *   name (string): its name.
   *   rrule (string): its rrule.
   *   after (Date): the moment its next run is after (now by default).
   *
   * Returns:
   *   Promise<void>: settled once it is registered (never rejected).
   */
  addRruleSchedule(id, name, rrule, after = new Date()) {
    // this registration's turn, and its rrule taken now : a resync meanwhile leaves it to it
    const turn = {};
    this.rruleTurns.set(id, turn);
    this.signatures.schedules.set(id, scheduleSignature(null, null, rrule));
    const current = () => this.rruleTurns.get(id) === turn && this.active;
    // a task in the registry : the one a removeSchedule stops
    const register = (task) => {
      task.resume();
      this.jobs.schedules.set(id, task);
    };
    return nextRunsAsync(rrule, { after, count: 1 }).then(
      ([next]) => {
        if (!current()) return;
        if (!next) {
          logger.info(`Schedule ${name} (ID: ${id}) has no run ahead in its rrule, nothing to register`);
          return;
        }
        const queue = whileWorker(async () => {
          logger.info(`Rrule triggered for schedule: ${name} (ID: ${id})`);
          try {
            await this.queueIfIdle(id, name);
          } catch (err) {
            logger.error(`Error in schedule rrule job for ${name} (ID: ${id}):`, err);
          }
        });
        // a run that passed while it was worked out (its thread busy with other rules) : run at
        // once, a task for a moment gone would never fire
        const at = next.getTime() > Date.now() ? next : new Date(Date.now() + 1000);
        // croner's own class : the run is guarded above, and the next one registered whatever it did
        const task = new Croner(at, { paused: true, protect: true }, async () => {
          await queue();
          // still the task registered for it (not removed or replaced meanwhile) : the next run
          // (after this one, even if the timer fired a little early : never the same run twice,
          // and a run a second later still taken)
          if (this.jobs.schedules.get(id) === task && this.active) {
            task.stop();
            this.jobs.schedules.delete(id);
            await this.addRruleSchedule(id, name, rrule, new Date(Math.max(Date.now(), next.getTime())));
          }
        });
        register(task);
        logger.info(`Added rrule job for schedule: ${name} (ID: ${id}), next run at ${at.toISOString()}`);
      },
      (err) => {
        if (!current()) return;
        if (err?.code !== RRULE_TIMEOUT) {
          // not registered : its signature dropped, or no resync or change notice would try again
          this.signatures.schedules.delete(id);
          logger.error(`Failed to add rrule job for schedule ${name} (ID: ${id}), tried again at the next resync: ${err?.message || err}`);
          return;
        }
        // given up a while : tried again once it is walked again, from then
        const at = new Date(Date.now() + rruleLimits.givenUpMs + 1000);
        logger.warning(`The next run of schedule ${name} (ID: ${id}) could not be worked out in time, tried again at ${at.toISOString()}`);
        const retry = new Croner(at, { paused: true }, async () => {
          if (this.jobs.schedules.get(id) !== retry || !this.active) return;
          retry.stop();
          this.jobs.schedules.delete(id);
          await this.addRruleSchedule(id, name, rrule, new Date(Math.max(Date.now(), after.getTime())));
        });
        register(retry);
      },
    );
  }

  /**
   * Add or update a schedule's task, by its one timing : the moment of its one run, its iCal rrule
   * or its cron.
   *
   * Args:
   *   id (number): the schedule.
   *   name (string): its name, for the log.
   *   cronExpression (string|null): its cron.
   *   oneTimeRun (Date|string|null): the moment of its one run.
   *   rrule (string|null): its iCal rrule.
   *
   * Returns:
   *   Promise<void>|undefined: what addRruleSchedule returns for a rrule.
   */
  addSchedule(id, name, cronExpression, oneTimeRun, rrule = null) {
    if (!this.active) return;
    try {
      // Remove existing job if any
      this.removeSchedule(id);

      if (!oneTimeRun && rrule && String(rrule).trim() !== '') {
        // timed by its rrule, registered once its next run is known
        return this.addRruleSchedule(id, name, rrule);
      } else if (oneTimeRun) {
        // One-time schedule: check every minute if it's time to run
        const task = new Cron('* * * * *', {
          timezone: this.timezone,
          paused: true,
          protect: true
        }, async () => {
          logger.debug(`Checking one-time schedule: ${name} (ID: ${id})`);
          try {
            const schedules = await mysql.do(
              // turned off (enabled 0) : it waits, Run now still runs it
              "SELECT id, one_time_run FROM AnsibleForms.`schedule` WHERE id=? AND COALESCE(enabled,1)=1 AND COALESCE(state,'')<>'running' AND COALESCE(state,'')<>'queued'",
              [id],
              true
            );
            
            if (schedules.length > 0) {
              const schedule = schedules[0];
              const runAtTime = dayjs(schedule.one_time_run);
              const now = dayjs();
              
              if (runAtTime.isBefore(now) || runAtTime.isSame(now, 'minute')) {
                logger.info(`One-time schedule triggered: ${name} (ID: ${id})`);
                await Schedule.queue(id);
              }
            }
          } catch (err) {
            logger.error(`Error in one-time schedule cron job for ${name} (ID: ${id}):`, err);
          }
        });

        task.resume();
        this.jobs.schedules.set(id, task);
        this.signatures.schedules.set(id, scheduleSignature(oneTimeRun, cronExpression, rrule));
        logger.info(`Added one-time schedule job for: ${name} (ID: ${id}) to run at: ${oneTimeRun instanceof Date ? oneTimeRun.toISOString() : oneTimeRun}`);
      } else if (cronExpression && cronExpression.trim() !== '') {
        // Recurring cron schedule
        // Validate cron expression
        if (!this.validateCronExpression(cronExpression)) {
          logger.error(`Invalid cron expression for schedule ${name} (ID: ${id}): ${cronExpression}`);
          return;
        }

        const task = new Cron(cronExpression, {
          timezone: this.timezone,
          paused: true,
          protect: true
        }, async () => {
          logger.info(`Cron triggered for schedule: ${name} (ID: ${id})`);
          try {
            // queued unless turned off, already running or queued
            await this.queueIfIdle(id, name);
          } catch (err) {
            logger.error(`Error in schedule cron job for ${name} (ID: ${id}):`, err);
          }
        });

        task.resume();
        this.jobs.schedules.set(id, task);
        this.signatures.schedules.set(id, scheduleSignature(oneTimeRun, cronExpression, rrule));
        logger.info(`Added cron job for schedule: ${name} (ID: ${id}) with schedule: ${cronExpression}`);
      }
    } catch (err) {
      logger.error(`Failed to add schedule cron job for ${name} (ID: ${id}):`, err);
    }
  }

  /**
   * Add or update the task of a schedule as it is stored : every timing it has, its rrule too, so
   * a schedule of a schedules repository is timed by its rrule wherever it is registered from (the
   * schedule routes, the MCP tools, the resync). One turned off (an end turned it off, or a user)
   * is not registered : dropped from the registry, as the resync drops it.
   *
   * Args:
   *   row (object): the schedule's row ({ id, name, cron, one_time_run, rrule, enabled }).
   *
   * Returns:
   *   Promise<void>|undefined: what addSchedule returns (settled once a rrule's task is registered).
   */
  addScheduleRow(row) {
    // turned off : not registered (it fires no more), registered again once turned on
    if (row.enabled !== undefined && row.enabled !== null && !Number(row.enabled)) {
      this.removeSchedule(row.id);
      return undefined;
    }
    return this.addSchedule(row.id, row.name, row.cron, row.one_time_run, row.rrule);
  }

  /**
   * Remove a schedule cron job
   */
  removeSchedule(id) {
    this.signatures.schedules.delete(id);
    this.rruleTurns.delete(id);
    const task = this.jobs.schedules.get(id);
    if (task) {
      task.stop();
      this.jobs.schedules.delete(id);
      logger.info(`Removed cron job for schedule ID: ${id}`);
    }
  }

  /**
   * Initialize all cron jobs from database : the worker's start. From here on the registry
   * follows the database (resync) : on each change notice, and as a safety net on the system
   * task scheduleResync (every 5 minutes by default, SCHEDULE_RESYNC_CRON), registered with the
   * other system tasks (initializeSystemTasks).
   */
  async initializeAll() {
    logger.info('Initializing all cron jobs from database...');
    this.active = true;
    await this.resync();
    logger.info('Cron service initialization complete');
  }

  /**
   * Make the registry match the database : add what is new, rebuild what changed, drop what
   * is gone. A schedule or repository changed on any app node, or by the seed, gets here.
   *
   * Returns:
   *   Promise<object|null>: what it did, the system task scheduleResync's result ({ added,
   *     updated, removed, schedules, repositories, failed : the parts that failed }) ; null where
   *     the cron service is not active.
   */
  async resync() {
    if (!this.active) return null;
    const done = { added: 0, updated: 0, removed: 0, schedules: 0, repositories: 0, failed: [] };
    try {
      const repositories = await mysql.do(
        // a repository turned off is not pulled on its schedule (lib/enabledRecords.js)
        `SELECT name, cron FROM AnsibleForms.\`repositories\` WHERE cron<>'' AND ${ENABLED}`,
        undefined,
        true
      );
      const wanted = new Map(repositories.map(r => [r.name, r.cron]));
      for (const name of [...this.jobs.repositories.keys()]) {
        if (!wanted.has(name)) {
          this.removeRepository(name);
          done.removed++;
        }
      }
      for (const [name, cron] of wanted) {
        if (this.signatures.repositories.get(name) !== cron) {
          if (this.jobs.repositories.has(name)) done.updated++;
          else done.added++;
          this.addRepository(name, cron);
        }
      }
      done.repositories = this.jobs.repositories.size;
      logger.debug(`Repository cron jobs in sync: ${this.jobs.repositories.size}`);
    } catch (err) {
      logger.error('Failed to sync the repository cron jobs:', err);
      done.failed.push(`repositories: ${err.message || err}`);
    }

    try {
      const schedules = await mysql.do(
        // the ones turned off are not registered : they fire no more until turned on again
        "SELECT id, name, one_time_run, cron, rrule FROM AnsibleForms.`schedule` WHERE (one_time_run IS NOT NULL OR cron<>'' OR rrule<>'') AND COALESCE(enabled,1)=1",
        undefined,
        true
      );
      const wanted = new Map(schedules.map(r => [r.id, r]));
      for (const id of [...this.jobs.schedules.keys()]) {
        if (!wanted.has(id)) {
          this.removeSchedule(id);
          done.removed++;
        }
      }
      // a rrule schedule is registered once its next run is worked out : awaited, all together
      const registering = [];
      for (const [id, r] of wanted) {
        if (this.signatures.schedules.get(id) !== scheduleSignature(r.one_time_run, r.cron, r.rrule)) {
          if (this.jobs.schedules.has(id)) done.updated++;
          else done.added++;
          registering.push(this.addScheduleRow(r));
        }
      }
      await Promise.all(registering);
      done.schedules = this.jobs.schedules.size;
      logger.debug(`Schedule cron jobs in sync: ${this.jobs.schedules.size}`);
    } catch (err) {
      logger.error('Failed to sync the schedule cron jobs:', err);
      done.failed.push(`schedules: ${err.message || err}`);
    }
    this.lastResync = new Date();
    return done;
  }

  /**
   * Initialize system maintenance tasks
   * These are internal maintenance jobs (not from database)
   *
   * Each one is declared in lib/systemTasks.js (its key, its cron, the setting it applies), and
   * each run is recorded there (recorded) : one row of system_task_runs with its outcome and
   * what it did, for Jobs > System. A task's work returns { result, changed, failed } rather
   * than only logging : the result is what the row says, changed decides whether a task of
   * every minute adds a row (it does not when it changed nothing), failed marks a run that
   * failed in part.
   *
   * Args:
   *   Job (object): the job model (abandon, abandonDeadNodes, notifyAbandoned, expireApprovals, removeOlderThan).
   *   Token (object): the token model (cleanup).
   *   BackupModel (object): the backup model (doBackup, listBackups, deleteBackup).
   *   appConfig (object): the app config, read at each run (the retention settings).
   *
   * Returns:
   *   Promise<void>: once every task is registered.
   */
  async initializeSystemTasks(Job, Token, BackupModel, appConfig) {
    logger.info('Initializing system maintenance tasks...');
    // never twice : a replaced task that is not stopped keeps firing next to its successor
    this.jobs.system.forEach((task) => task.stop());
    this.jobs.system.clear();
    this.systemWork.clear();

    /**
     * Registers one task : its cron from lib/systemTasks.js (its schedule setting's, or its
     * default), its run recorded. Its work is kept, so a new cron registers it again.
     *
     * Args:
     *   key (string): the task's key.
     *   work (function): the run's work, returning { result, changed, failed }.
     */
    const register = (key, work) => {
      this.systemWork.set(key, work);
      this.registerSystemTask(key);
    };

    // 1. Abandoned jobs cleanup - runs every hour by default (ABANDONED_JOBS_CRON)
    register('abandonedJobs', async () => {
      logger.info('Running abandoned jobs cleanup');
      try {
        const changed = (await Job.abandon()) || 0;
        if (changed > 0) {
          logger.warning(`Abandoned ${changed} jobs`);
        }
        return { result: changed > 0 ? `Abandoned ${counted(changed, 'job')}` : 'No job to abandon', changed };
      } catch (err) {
        logger.error('Failed to abandon jobs:', err);
        return { failed: true, result: `Failed to abandon jobs: ${err.message || err}` };
      }
    });
    logger.info(`Initialized abandoned jobs cleanup (${taskCron('abandonedJobs')})`);

    // 1a. The jobs paused longer than the pause time limit (JOB_PAUSE_MAX_HOURS, read at each run) -
    // every 5 minutes by default (PAUSED_JOBS_CRON). A paused playbook holds an RTE slot, its memory
    // and its connections ; a paused workflow waits for nobody
    register('pausedJobs', async () => {
      const hours = Number(appConfig.jobPauseMaxHours);
      if (!(hours > 0)) {
        await Job.removeEndedCheckpoints?.().catch((e) => logger.debug(`Checkpoints of ended jobs: ${e.message}`));
        return { result: 'The pause time limit is off (JOB_PAUSE_MAX_HOURS=0), no job aborted' };
      }
      try {
        const aborted = (await Job.abortPausedTooLong(hours)) || 0;
        // and the checkpoints of the playbooks that ended without their end (abandoned)
        await Job.removeEndedCheckpoints?.().catch((e) => logger.debug(`Checkpoints of ended jobs: ${e.message}`));
        if (aborted > 0) logger.warning(`Aborted ${aborted} jobs paused for more than ${hours} hours`);
        return { result: aborted > 0 ? `Aborted ${counted(aborted, 'job')} paused for more than ${hours} hours` : 'No job paused too long', changed: aborted };
      } catch (err) {
        logger.error('Failed to abort the jobs paused too long:', err);
        return { failed: true, result: `Failed to abort the jobs paused too long: ${err.message || err}` };
      }
    });
    logger.info(`Initialized paused jobs time limit (${taskCron('pausedJobs')})`);

    // 1b. The jobs of an app node that stopped answering - every minute by default (DEAD_NODES_CRON). The node that follows
    // a job (jobs.tracker) ends it itself when it restarts, but a replaced container comes back
    // under another name, or not at all.
    register('deadNodes', async () => {
      // what it did, and what failed, each a few words of the result
      const done = [];
      const errors = [];
      let changed = 0;
      try {
        const jobs = (await Job.abandonDeadNodes(nodeId)) || 0;
        if (jobs > 0) {
          logger.warning(`Abandoned ${jobs} jobs followed by a node that stopped answering`);
          done.push(`abandoned ${counted(jobs, 'job')}`);
          changed += jobs;
          // the ones still running on their runner (an AWX template) are followed again here
          // (#1084)
          await resumeAbandoned(nodeId);
        }
      } catch (err) {
        logger.error('Failed to abandon the jobs of stopped nodes:', err);
        errors.push(`jobs: ${err.message || err}`);
      }
      // the notification of the jobs abandoned a while ago, by this sweep or any other
      try {
        const notified = (await Job.notifyAbandoned?.()) || 0;
        if (notified > 0) {
          done.push(`notified the end of ${counted(notified, 'abandoned job')}`);
          changed += notified;
        }
      } catch (err) {
        logger.error('Failed to notify the abandoned jobs:', err);
        errors.push(`notifications: ${err.message || err}`);
      }
      // and the claims they held : a repository left 'running' refuses every pull and save, a
      // schedule left 'running' stops the whole queue
      try {
        const repos = (await Repository.releaseStaleClaims()) || 0;
        if (repos > 0) {
          logger.warning(`Released ${repos} repository claim(s) held by a node that stopped answering`);
          done.push(`released ${counted(repos, 'repository claim')}`);
          changed += repos;
        }
        const schedules = (await Schedule.releaseStale()) || 0;
        if (schedules > 0) {
          logger.warning(`Released ${schedules} schedule launch(es) held by a node that stopped answering`);
          done.push(`released ${counted(schedules, 'schedule launch', 'schedule launches')}`);
          changed += schedules;
        }
      } catch (err) {
        logger.error('Failed to release the claims of stopped nodes:', err);
        errors.push(`claims: ${err.message || err}`);
      }
      // and the runners an RTE registered itself (rte/register.js) whose RTE is gone : a
      // recreated container registered again under its new address
      try {
        const runners = (await Runner.removeUnresponsive()) || 0;
        if (runners > 0) {
          logger.warning(`Removed ${runners} runner(s) registered by a runner that stopped answering`);
          done.push(`removed ${counted(runners, 'runner')} that stopped answering`);
          changed += runners;
        }
      } catch (err) {
        logger.error('Failed to remove the runners of stopped runners:', err);
        errors.push(`runners: ${err.message || err}`);
      }
      // and the RTEs that asked to join and nobody approved within a day
      try {
        const pending = (await Runner.removeStalePending()) || 0;
        if (pending > 0) {
          logger.warning(`Removed ${pending} runner(s) that asked to join and were not approved within a day`);
          done.push(`removed ${counted(pending, 'runner')} not approved within a day`);
          changed += pending;
        }
      } catch (err) {
        logger.error('Failed to remove the runners waiting for approval too long:', err);
        errors.push(`pending runners: ${err.message || err}`);
      }
      return { changed, failed: errors.length > 0, result: sentence(errors.length ? [...errors.map((e) => `failed on ${e}`), ...done] : done, 'Nothing to free') };
    });
    logger.info(`Initialized the stopped-node sweep (${taskCron('deadNodes')})`);

    // 1c. The schedules at their end - every minute by default (SCHEDULE_ENDS_CRON). A schedule whose end date passed between two
    // of its runs is turned off or removed (its end_action) at that minute rather than at its next
    // run, and so is one whose runs are done that a pull put back on (lib/scheduleEnd.js).
    register('scheduleEnds', async () => {
      try {
        const ended = (await Schedule.endReachedSchedules()) || 0;
        if (ended > 0) logger.info(`Ended ${ended} schedule(s) that reached their end`);
        return { result: ended > 0 ? `Ended ${counted(ended, 'schedule')}` : 'No schedule at its end', changed: ended };
      } catch (err) {
        logger.error('Failed to end the schedules that reached their end:', err);
        return { failed: true, result: `Failed to end the schedules: ${err.message || err}` };
      }
    });
    logger.info(`Initialized the schedule end sweep (${taskCron('scheduleEnds')})`);

    // 1c'. The approvals that timed out - every minute by default (APPROVAL_TIMEOUTS_CRON). A job
    // waiting past its approval's timeout is approved or rejected as the approval says (onTimeout,
    // Ascender's on_timeout) : a form's, a multistep's or a workflow's approval node alike.
    register('approvalTimeouts', async () => {
      try {
        const ended = (await Job.expireApprovals()) || 0;
        return { result: ended > 0 ? `Ended ${counted(ended, 'approval')} that timed out` : 'No approval timed out', changed: ended };
      } catch (err) {
        logger.error('Failed to end the approvals that timed out:', err);
        return { failed: true, result: `Failed to end the approvals that timed out: ${err.message || err}` };
      }
    });
    logger.info(`Initialized the approval timeout sweep (${taskCron('approvalTimeouts')})`);

    // 1d. The schedule resync - every 5 minutes by default (SCHEDULE_RESYNC_CRON). The registry
    // follows the database on each change notice ; this is the safety net for a notice that was
    // missed. Only where the cron service is active (initializeAll) : elsewhere there is no
    // registry to keep in sync.
    if (this.active) {
      register('scheduleResync', async () => {
        const done = await this.resync();
        if (!done) return { result: 'The scheduler does not run here' };
        return {
          changed: done.added + done.updated + done.removed,
          failed: done.failed.length > 0,
          result: resyncResult(done),
        };
      });
      logger.info(`Initialized the schedule resync (${taskCron('scheduleResync')})`);
    }

    // 2. Token cleanup - runs daily at 3:00 AM by default (TOKEN_CLEANUP_CRON)
    register('tokenCleanup', async () => {
      logger.info('Running token cleanup');
      try {
        const tokens = (await Token.cleanup()) || 0;
        // the revocations no token can need any more
        const revocations = (await purgeRevocations()) || 0;
        // the api tokens that expired : off their users' lists
        const apiTokens = (await ApiToken.purge()) || 0;
        const changed = tokens + revocations + apiTokens;
        return {
          changed,
          result: changed > 0
            ? `Removed ${counted(tokens, 'token')}, ${counted(revocations, 'revocation')} and ${counted(apiTokens, 'API token')}`
            : 'No expired token'
        };
      } catch (err) {
        logger.error('Failed to cleanup tokens:', err);
        return { failed: true, result: `Failed to remove the expired tokens: ${err.message || err}` };
      }
    });
    logger.info(`Initialized token cleanup (${taskCron('tokenCleanup')})`);

    // 2b. Audit retention - runs at 3:30 AM by default (AUDIT_CLEANUP_CRON). Shipped with the audit trail rather
    // than after it : an append-only table with no sweep is the same unbounded
    // growth problem job_output already has.
    register('auditCleanup', async () => {
      const keep = appConfig.auditRetentionDays;
      if (!keep || keep < 1) {
        logger.info('Audit retention is disabled, keeping all entries');
        return { result: 'Retention is off (AUDIT_RETENTION_DAYS=0), every entry kept' };
      }
      logger.info(`Running audit cleanup, keeping the last ${keep} days`);
      try {
        const removed = (await Audit.removeOlderThan(keep)) || 0;
        logger.info(`Removed ${removed} audit entries older than ${keep} days`);
        return { changed: removed, result: `Removed ${counted(removed, 'entry', 'entries')} older than ${counted(keep, 'day')}` };
      } catch (err) {
        logger.error('Failed to cleanup audit entries:', err);
        return { failed: true, result: `Failed to remove the old audit entries: ${err.message || err}` };
      }
    });
    logger.info(`Initialized audit cleanup (${taskCron('auditCleanup')})`);

    // 2c. Job retention - runs at 2:30 AM by default (JOB_CLEANUP_CRON). Job output is longtext and nothing pruned
    // it before, so this is the table that grows without limit on a busy instance.
    // 90 days by default since 7.6.0 (JOB_RETENTION_DAYS) ; 0 keeps every job. The health
    // page reports the size, and says so when pruning is switched off.
    register('jobCleanup', async () => {
      const keep = appConfig.jobRetentionDays;
      if (!keep || keep < 1) {
        logger.info('Job retention is disabled (JOB_RETENTION_DAYS), keeping all jobs');
        return { result: 'Retention is off (JOB_RETENTION_DAYS=0), every job kept' };
      }
      logger.info(`Running job cleanup, keeping the last ${keep} days`);
      try {
        const removed = (await Job.removeOlderThan(keep)) || 0;
        // only audited when it actually removed something : a nightly 'removed 0 rows'
        // entry for every task would bury the events worth reading
        if (removed > 0) {
          logger.warning(`Removed ${removed} finished jobs older than ${keep} days`);
          Audit.log({
            action: 'job.prune', outcome: 'success', targetType: 'job',
            detail: { removed, retentionDays: keep }
          });
        }
        return { changed: removed, result: `Removed ${counted(removed, 'finished job')} older than ${counted(keep, 'day')}` };
      } catch (err) {
        logger.error('Failed to cleanup jobs:', err);
        Audit.log({ action: 'job.prune', outcome: 'failure', targetType: 'job', detail: { error: err.message || String(err) } });
        return { failed: true, result: `Failed to remove the old jobs: ${err.message || err}` };
      }
    });
    logger.info(`Initialized job cleanup (${taskCron('jobCleanup')})`);

    // 3. Nightly backup - runs at midnight by default (NIGHTLY_BACKUP_CRON)
    register('nightlyBackup', async () => {
      logger.info('Running automated nightly backup');
      try {
        const result = await BackupModel.doBackup(NIGHTLY_BACKUP);
        logger.info(`Nightly backup completed: ${result.backupFolder}`);
        // Audited as well as logged : every nightly backup on this machine failed for
        // weeks and the only trace was one line in a log file nobody reads. A cron
        // task has no user, so the trail records it as actor_type 'system'.
        Audit.log({
          action: 'backup.create', outcome: 'success', targetType: 'backup',
          target: result.timestamp || null,
          detail: { folder: result.backupFolder, description: result.description }
        });
        const backedUp = `Backed up the database${result.timestamp ? ` (${result.timestamp})` : ''}`;

        // Cleanup old automatic backups : the nightly ones, and the ones made before an upgrade.
        // A retention of 0 (or a negative / non-numeric value) means DO NOT CLEAN UP :
        // slice(0) returns the whole list, so this used to delete every nightly backup
        // including the one taken seconds earlier - and help.yaml documents 0 as the way
        // to disable cleanup. It also matches AUDIT_RETENTION_DAYS / JOB_RETENTION_DAYS,
        // where 0 means keep for ever.
        const keepBackups = appConfig.nightlyBackupRetention;
        if (!(keepBackups >= 1)) {
          logger.info('Nightly backup cleanup is disabled (NIGHTLY_BACKUP_RETENTION), keeping all backups');
          return { changed: 1, result: `${backedUp}, every backup kept` };
        }
        logger.info(`Cleaning up automatic backups, keeping last ${keepBackups} backups`);
        const backups = await BackupModel.listBackups();   // newest first
        const automaticBackups = backups.filter(isAutomaticBackup);
        // Only VALID backups count towards the quota : an instance whose backups have
        // been failing would otherwise keep N pieces of 0-byte junk and delete the last
        // genuinely restorable snapshot to make room for them.
        const validAutomatic = automaticBackups.filter(b => b.valid);
        const kept = new Set(validAutomatic.slice(0, keepBackups).map(b => b.folder));

        // Nothing valid at all : keep everything. There is no snapshot to protect, and
        // deleting the only record of what went wrong helps nobody - the health page
        // reports the invalid count instead.
        const newestKept = validAutomatic[0]?.folder || null;
        if (!newestKept) {
          logger.warning('No valid automatic backup exists, skipping the retention sweep entirely');
          return { changed: 1, result: `${backedUp}, no valid backup to keep so none removed` };
        }
        // INVALID folders are swept too. Excluding them from the quota (above) is right,
        // but they were then also excluded from the deletion list, so a 0-byte folder was
        // kept for ever - the retention setting silently did not apply to exactly the
        // folders nobody wants. Nothing NEWER than the newest kept backup is ever a
        // candidate, so a backup still being written cannot be deleted underneath itself.
        const toDelete = automaticBackups.filter(b => !kept.has(b.folder) && b.folder < newestKept);
        for (const backup of toDelete) {
          logger.info(`Deleting old automatic backup: ${backup.folder}${backup.valid ? '' : ' (no usable dump)'}`);
          await BackupModel.deleteBackup(backup.folder);
          Audit.log({
            action: 'backup.delete', outcome: 'success', targetType: 'backup',
            target: backup.folder, detail: { reason: 'retention', keep: keepBackups, valid: !!backup.valid }
          });
        }
        if (toDelete.length > 0) {
          const junk = toDelete.filter(b => !b.valid).length;
          logger.info(`Cleaned up ${toDelete.length} old automatic backups${junk ? ` (${junk} with no usable dump)` : ''}`);
        }
        return { changed: 1 + toDelete.length, result: `${backedUp}, removed ${counted(toDelete.length, 'old backup')}` };
      } catch (err) {
        logger.error('Failed to create nightly backup:', err);
        // the whole point : a failed backup is now queryable in the audit trail and
        // red on the health page, instead of living only in the log
        Audit.log({
          action: 'backup.create', outcome: 'failure', targetType: 'backup',
          detail: { error: err.message || String(err) }
        });
        return { failed: true, result: `The nightly backup failed: ${err.message || err}` };
      }
    });
    logger.info(`Initialized nightly backup (${taskCron('nightlyBackup')})`);

    // 4. Stored jobs cleanup - runs daily at 4:00 AM by default (STORED_JOB_CLEANUP_CRON)
    register('storedJobsCleanup', async () => {
      logger.info('Running stored jobs cleanup');
      const done = [];
      const errors = [];
      let changed = 0;
      try {
        // past their expiry date, or unused for longer than their days : the shorter of
        // STORED_JOB_UNUSED_DAYS (read now, it applies without a restart) and their own
        // (lib/storedJobExpiry.js) ; whichever comes first
        const { sql, params } = cleanupQuery(appConfig.storedJobUnusedDays);
        const result = await mysql.do(sql, params, true);
        const removed = result?.affectedRows || 0;
        if (removed > 0) {
          logger.info(`Cleaned up ${removed} expired or unused stored job(s)`);
        }
        done.push(`removed ${counted(removed, 'stored job')}`);
        changed += removed;
      } catch (err) {
        logger.error('Failed to cleanup expired stored jobs:', err);
        errors.push(`failed on stored jobs: ${err.message || err}`);
      }
      // the ones that could not be cleaned of their passwords at the start (their form was not there)
      try {
        const { cleaned } = await cleanStoredPasswords();
        if (cleaned > 0) {
          done.push(`cleaned ${counted(cleaned, 'stored job')} of passwords`);
          changed += cleaned;
        }
      } catch (err) {
        logger.error('Failed to remove the passwords of stored jobs:', err);
        errors.push(`failed on stored job passwords: ${err.message || err}`);
      }
      // and the rows of nodes gone for a day
      try {
        const forgotten = (await forgetOldNodes()) || 0;
        if (forgotten > 0) {
          logger.info(`Forgot ${forgotten} node(s) not seen for a day`);
          done.push(`forgot ${counted(forgotten, 'node')}`);
          changed += forgotten;
        }
      } catch (err) {
        logger.error('Failed to forget old nodes:', err);
        errors.push(`failed on nodes: ${err.message || err}`);
      }
      return { changed, failed: errors.length > 0, result: sentence([...errors, ...done], 'Nothing to remove') };
    });
    logger.info(`Initialized stored jobs cleanup (${taskCron('storedJobsCleanup')})`);

    // 5. Config seed reload - re-applies CONFIG_SEED_PATH when its content changes, every minute
    // by default (CONFIG_SEED_RELOAD_CRON, or the deprecated CONFIG_SEED_RELOAD_SECONDS while it
    // is not set). Registered only with a seed (registerSystemTask, taskRunnable), and here rather
    // than as a watcher of its own so it stops with everything else.
    register('configSeedReload', async () => {
      // reloadConfigSeed handles its own failures - it must never throw into the scheduler,
      // because a rejection here would leave the tick counted and the reason logged by croner
      // rather than by the seed. What it answers is the run's result : applied is a change, a
      // failure a failed run, the rest (unchanged, skipped, off) a run that changed nothing
      const answer = (await reloadConfigSeed({ trigger: 'poll' })) || {};
      if (answer.status === 'applied') return { changed: 1, result: 'Applied the config seed again, its file changed' };
      if (answer.status === 'failed') return { failed: true, result: `The config seed could not be applied: ${answer.error}` };
      if (answer.status === 'skipped') return { result: 'The config seed is unchanged since it failed' };
      return { result: 'The config seed is unchanged' };
    });
    if (taskEnabled('configSeedReload')) logger.info(`Initialized config seed reload (${taskCron('configSeedReload')})`);
    this.systemTasksStarted = true;

    logger.info('System maintenance tasks initialization complete');
  }

  /**
   * Registers one system task on the cron it runs on now (lib/systemTasks.js taskCron), the one
   * in place stopped first : one left running keeps firing next to its successor. A schedule
   * setting that is not a valid cron (set by hand in the environment, the app refuses it) is
   * logged, and the task runs on its default. A task that cannot run (the config seed reload
   * without CONFIG_SEED_PATH, or turned off by its deprecated seconds, taskRunnable) is not
   * registered ; turned off by its seconds, the log says so. A task an admin turned off
   * (taskSwitchedOn) is registered paused : it never fires on its cron, Run now still triggers it.
   *
   * Args:
   *   key (string): the task's key.
   *
   * Returns:
   *   boolean: whether it was registered (false : no work kept for it, its tasks never started).
   */
  registerSystemTask(key) {
    const work = this.systemWork.get(key);
    if (!work) return false;
    // step 1 : the task in place goes
    const previous = this.jobs.system.get(key);
    if (previous) {
      previous.stop();
      this.jobs.system.delete(key);
    }
    // step 2 : not registered when it cannot run
    const task = systemTask(key);
    if (!taskRunnable(key)) {
      const deprecated = deprecatedSchedule(task);
      if (deprecated?.off) {
        logger.info(`Config seed reload is off (${deprecated.env}=${deprecated.value}), the seed applies at startup only`);
      }
      return true;
    }
    // step 3 : its cron, said when its setting's was passed over
    const cron = taskCron(key);
    const set = scheduleValue(task);
    if (set && set !== cron) {
      logger.warning(`${task.schedule.env}=${set} is not a valid cron, the system task ${key} runs on its default ${cron}`);
    }
    // step 4 : registered, its run recorded ; protect : a run that lasts (a seeded repository
    // being cloned) never has a second one started on top of it. Turned off by an admin : paused,
    // so it never fires on its cron, and Run now (runSystemTaskNow) still triggers it
    const off = !taskSwitchedOn(key);
    this.jobs.system.set(key, new Cron(cron, {
      timezone: this.timezone,
      protect: true,
      paused: off
    }, recorded(key, work)));
    if (off) logger.info(`The system task ${key} is turned off (${task.enabledSetting.env}=false), it runs with Run now only`);
    return true;
  }

  /**
   * Registers a system task again on its new cron, when its schedule setting was saved (here, or
   * on another node : lib/envSettings.js applies the setting on every node, init/cluster.js
   * applyChangedEnv). A node whose scheduler does not run the tasks has nothing to reschedule :
   * the one holding the worker lock does.
   *
   * Args:
   *   key (string): the task's key.
   *
   * Returns:
   *   boolean: whether the scheduler runs here (the task is then on its new cron).
   */
  rescheduleSystemTask(key) {
    if (!this.systemTasksStarted || !this.systemWork.has(key)) return false;
    this.registerSystemTask(key);
    logger.info(`Rescheduled the system task ${key} (${taskEnabled(key) ? taskCron(key) : 'off'})`);
    return true;
  }

  /**
   * Whether a system task's run is going on this node now (a scheduled one, or a Run now).
   *
   * Args:
   *   key (string): the task's key.
   *
   * Returns:
   *   boolean: true while its croner job runs.
   */
  systemTaskBusy(key) {
    return !!this.jobs.system.get(key)?.isBusy();
  }

  /**
   * Runs a system task once now (Run now, lib/systemTaskRun.js) : its croner job triggered, so
   * the run is the scheduled one's (the worker lock confirmed, then recorded as a run with its
   * outcome and result) and croner counts it busy meanwhile (a tick falling during it is
   * skipped, protect). croner's trigger does not look whether a run is going : a busy job is
   * refused here, none started on top of it. Its row says who launched it (launchNext, taken by
   * the run as it starts : the trigger calls it before its first await).
   *
   * Args:
   *   key (string): the task's key.
   *   launchedBy (string|null): who launched it (lib/systemTasks.js launcherName), null for none.
   *
   * Returns:
   *   object: { status, done } :
   *     status: 'started', 'busy' (a run of it is going) or 'off' (no job : the tasks do not run
   *       here, or the task is off, the config seed reload without CONFIG_SEED_PATH) ;
   *     done: a promise settled when the run ended (null when none started) ; never rejects.
   */
  runSystemTaskNow(key, launchedBy = null) {
    const job = this.systemTasksStarted ? this.jobs.system.get(key) : null;
    if (!job) return { status: 'off', done: null };
    if (job.isBusy()) return { status: 'busy', done: null };
    // croner marks the job busy before its first await : a second call now finds it busy ; the
    // run takes its launcher as it starts, one left over (a trigger that never ran it) is cleared
    launchNext(key, launchedBy);
    const done = job
      .trigger()
      .catch((err) => {
        logger.error(`Run now of the system task ${key} failed:`, err);
      })
      .finally(() => launchNext(key, null));
    return { status: 'started', done };
  }

  /**
   * Stop all cron jobs. None starts again ; a run already going is waited for, at most
   * `waitMs`, so a stop does not close the database pool under it (the minute's stopped-node
   * sweep logged "Pool is closed" three times when a SIGTERM came on the minute).
   *
   * Args:
   *   waitMs (number): the most to wait for the runs already going (default 5000, inside the
   *     8 seconds lib/shutdown.js gives the whole stop).
   *
   * Returns:
   *   Promise<void>: once no run is going, or the wait is over.
   */
  async stopAll(waitMs = 5000) {
    logger.info('Stopping all cron jobs...');
    const busy = [];

    this.jobs.repositories.forEach((task, name) => {
      task.stop();
      if (task.isBusy()) busy.push(task);
      logger.debug(`Stopped repository cron job: ${name}`);
    });
    this.jobs.repositories.clear();

    this.jobs.schedules.forEach((task, id) => {
      task.stop();
      if (task.isBusy()) busy.push(task);
      logger.debug(`Stopped schedule cron job: ${id}`);
    });
    this.jobs.schedules.clear();
    this.rruleTurns.clear();

    this.jobs.system.forEach((task, name) => {
      task.stop();
      if (task.isBusy()) busy.push(task);
      logger.debug(`Stopped system task: ${name}`);
    });
    this.jobs.system.clear();
    // and their work : a schedule saved after the stop registers nothing again, and Run now
    // finds no task running here (lib/systemTaskRun.js)
    this.systemWork.clear();
    this.systemTasksStarted = false;

    // the runs already going : polled, as croner tells only whether a job is busy
    const until = Date.now() + waitMs;
    while (busy.some((task) => task.isBusy()) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const left = busy.filter((task) => task.isBusy()).length;
    if (left) logger.warning(`Stopped the scheduler with ${left} task(s) still running`);

    logger.info('All cron jobs stopped');
  }

  /**
   * What the Status page shows about the scheduler. The worker publishes it with its node row
   * (lib/nodes.js), so an app node can show it too.
   */
  describe() {
    const tasks = [];
    for (const [name, task] of this.jobs.system.entries()) {
      var next;
      try { next = task.nextRun?.() || null; } catch { next = null; }
      // busy : a run of it going, so another node refuses a second Run now (lib/systemTaskRun.js)
      tasks.push({ name, nextRun: next ? new Date(next).toISOString() : null, busy: !!task.isBusy?.() });
    }
    return {
      counts: {
        system: this.jobs.system.size,
        schedules: this.jobs.schedules.size,
        repositories: this.jobs.repositories.size,
      },
      tasks,
      lastResync: this.lastResync ? this.lastResync.toISOString() : null,
    };
  }
}

// Export singleton instance
const cronService = new CronService();
export default cronService;
