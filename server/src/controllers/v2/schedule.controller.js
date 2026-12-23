
"use strict";
import Schedule from "../../models/schedule.model.js";
import RestResult from "../../models/restResult.model.v2.js";
import Errors from "../../lib/errors.js";
import cronService from "../../services/cron.service.js";
import logger from "../../lib/logger.js";
import i18n from "../../lib/i18n.js";
import ScheduleRepo from "../../models/scheduleRepo.model.js";
import { validateRruleAsync, nextRunsAsync, zoneOf } from "../../lib/scheduleRrule.js";
import { runsBeforeEnd, endMoment } from "../../lib/scheduleEnd.js";

// how many runs a rrule's preview shows : three, on one line in a dialog, as a cron's (BsCron)
const PREVIEW_RUNS = 3;
// how far ahead the coming runs are listed : a day, the longest one (the clock goes back)
const UPCOMING_MAX_MS = 25 * 3600 * 1000;

const scheduleController = {
  async find(req, res) {
    try {
      if (req.query.name) {
        const schedule = await Schedule.findByName(req.query.name);
        return res.json(RestResult.single(schedule));
      } else {
        const schedules = await Schedule.findAll();
        return res.json(RestResult.list(schedules));
      }
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  async create(req, res) {
    try {
      const user = req?.user?.user || {};
      // "Run later" on a form (planned) is a one-time run of a form the user may run, as them,
      // with the values they entered : planned for everyone. An admin's used to go through
      // create(), lose its owner and its form values and run as the Schedule Service (#1063).
      // Without allowScheduledJobs the route guard let this through on allowPlannedJobs, so
      // anything else is planned too ; decided here on the option itself rather than trusted
      // from the guard.
      const { planned, ...body } = req.body || {};
      const insertId = user.options?.allowScheduledJobs && !planned
        ? await Schedule.create(body)
        : await Schedule.plan(user, body);
      // Fetch the created record to get all fields for cron service
      const created = await Schedule.findById(insertId);
      // Add to cron service
      logger.info(`Adding schedule '${created.name}' (ID: ${created.id}) to cron service`);
      cronService.addScheduleRow(created);
      return res.status(201).json(RestResult.single(i18n.t(req, 'resources.scheduleAdded'), created));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  async findById(req, res) {
    try {
      const schedule = await Schedule.findById(req.params.id);
      return res.json(RestResult.single(schedule));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  async update(req, res) {
    try {
      await Schedule.update(req.body, req.params.id);
      // Fetch the updated record to get all fields for cron service
      const updated = await Schedule.findById(req.params.id);
      // Update cron service with complete record
      logger.info(`Updating schedule '${updated.name}' (ID: ${updated.id}) in cron service`);
      cronService.addScheduleRow(updated);
      return res.json(RestResult.single(updated));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  async delete(req, res) {
    try {
      const deleted = await Schedule.delete(req.params.id);
      // Remove from cron service
      logger.info(`Removing schedule ID ${req.params.id} from cron service`);
      cronService.removeSchedule(req.params.id);
      return res.json(RestResult.single(deleted));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  async queue(req, res) {
    try {
      await Schedule.queue(req.params.id);
      return res.json(RestResult.single(i18n.t(req, 'resources.scheduleQueued'), req.params.id));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  /**
   * The schedules repositories (use_for_schedules) : where a new schedule may live besides the
   * app, for the New schedule dialog.
   *
   * Args:
   *   req (object): the request.
   *   res (object): the response, { records: [{ name }] }.
   */
  async repositories(req, res) {
    try {
      const names = await ScheduleRepo.repositories();
      return res.json(RestResult.list(names.map((name) => ({ name }))));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  /**
   * A rrule checked, and its next runs (the preview) : its time zone,
   * the next three runs as UTC ISO strings, or why it is refused. Given the schedule's end, the
   * runs stop at it (lib/scheduleEnd.js) : none after end_at, at most end_count less run_count ;
   * ended says that its end, not the rule, left fewer runs than asked (or none).
   *
   * Args:
   *   req (object): the request, ?rrule=<the rrule>, and the end, when it has one : ?end_at=<a
   *     moment> or ?end_count=<n>&run_count=<the jobs it started>.
   *   res (object): the response, { valid, errors, timezone, next, ended }.
   */
  async previewRrule(req, res) {
    try {
      const rrule = String(req.query?.rrule ?? "");
      const errors = await validateRruleAsync(rrule);
      let next = [];
      let ended = false;
      // the end it has, if any : a date, or a number of runs (less the ones it started)
      const q = req.query || {};
      const end = q.end_at ? { ends: "date", end_at: endMoment(q.end_at) } : q.end_count ? { ends: "count", end_count: q.end_count, run_count: q.run_count || 0 } : null;
      // its runs from now, in their thread, awaited : one that cannot be worked out in time says so
      if (!errors.length) {
        try {
          const runs = await nextRunsAsync(rrule, { count: PREVIEW_RUNS });
          const kept = end ? runsBeforeEnd(runs, end) : runs;
          ended = kept.length < runs.length;
          next = kept.map((d) => d.toISOString());
        } catch (e) {
          errors.push(e.message);
        }
      }
      return res.json(RestResult.single({ valid: !errors.length, errors, timezone: errors.length ? null : zoneOf(rrule), next, ended }));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  /**
   * GET /schedule/upcoming : every run the schedules have ahead up to a moment, one entry per run
   * (an hourly schedule : one per hour), the next one first.
   *
   * Args:
   *   req (object): the request, ?until=<a moment, within the next 25 hours>.
   *   res (object): the response, the list of { id, name, form, next_run }.
   */
  async upcoming(req, res) {
    try {
      const until = Date.parse(req.query?.until);
      // (a comparison with no moment is false too)
      if (!(until > Date.now() && until <= Date.now() + UPCOMING_MAX_MS)) {
        throw new Errors.BadRequestError("until must be a moment within the next 25 hours.");
      }
      return res.json(RestResult.list(await Schedule.upcoming(new Date(until))));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  },

  async launch(req, res) {
    try {
      // Run now : queued first, as the cron trigger does - launch() only takes a schedule
      // that is queued (its claim), so an idle one called straight away launched nothing and
      // still answered "launched". One already queued or running is left to that run.
      const schedule = await Schedule.findById(req.params.id);
      if (!schedule) throw new Errors.NotFoundError(`No schedule with id ${req.params.id}`);
      if (!['queued', 'running'].includes(schedule.state)) await Schedule.queue(req.params.id);
      await Schedule.launch(req.params.id);
      return res.json(RestResult.single(i18n.t(req, 'resources.scheduleLaunched'), req.params.id));
    } catch (err) {
      Errors.ReturnError(res, err);
    }
  }
};

export default scheduleController;