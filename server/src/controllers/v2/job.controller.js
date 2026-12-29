'use strict';
import Job from '../../models/job.model.js';
import ApprovalVote from '../../models/approvalVote.model.js';
import JobEvent from '../../models/jobEvent.model.js';
import { workflowNodeData } from '../../lib/workflowNodeData.js';
import { addRunnerJobLinks } from '../../lib/runnerJobLinks.js';
import { storedJobOfJob } from '../../lib/storedJobUse.js';
import { checkAvailability } from '../../lib/checkAvailability.js';
import { describeFormHistory } from '../../lib/formHistory.js';
import Form from '../../models/form.model.js';
import RestResultv2 from '../../models/restResult.model.v2.js';
import logger from "../../lib/logger.js";
import stream from 'stream';
import Audit from "../../models/audit.model.js";
import i18n from '../../lib/i18n.js';
import { publicMessage } from './publicError.js';

const abortJob = async function(req, res) {
  var jobid = req.params.id;
  if(!jobid){
    res.status(409).json(RestResultv2.error(i18n.t(req, 'jobs.mustProvideJobId')));
    return false
  }
  try {
    await Job.abort(req.user.user, jobid);
    res.status(200).json(RestResultv2.single({ message: i18n.t(req, 'jobs.abortRequested') }));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'ConflictError') {
      res.status(409).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedAbort'), publicMessage(req, err)));
    }
  }
};
/**
 * Answers a job action (pause, resume) : its result, or the error as its status says.
 *
 * Args:
 *   req (object): the request.
 *   res (object): the response.
 *   action (function): (user, id) => Promise<object>, the model's action.
 *   ok (function): (result) => the message on success.
 *   failed (string): the i18n key of the message on an unexpected error.
 *
 * Returns:
 *   Promise<void>
 */
async function jobAction(req, res, action, ok, failed) {
  const jobid = req.params.id;
  if (!jobid) {
    res.status(409).json(RestResultv2.error(i18n.t(req, 'jobs.mustProvideJobId')));
    return;
  }
  try {
    const result = await action(req.user.user, jobid);
    res.status(200).json(RestResultv2.single({ message: ok(result), ...result }));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'ConflictError') {
      res.status(409).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, failed), publicMessage(req, err)));
    }
  }
}
// pause a running workflow or playbook job after its current step (same rights as abort)
const pauseJob = (req, res) => jobAction(req, res, (u, id) => Job.pause(u, id), () => i18n.t(req, 'jobs.pauseRequested'), 'jobs.failedPause');
// resume a paused job, or take back a pause not reached yet (same rights as abort)
const resumeJob = (req, res) =>
  jobAction(req, res, (u, id) => Job.resume(u, id), (r) => i18n.t(req, r?.withdrawn ? 'jobs.pauseWithdrawn' : 'jobs.resumed'), 'jobs.failedResume');
// ?output=false (or 0) : the job without its output, the same fields and rights otherwise (the
// job page's first read, its facts drawn while the full read brings the output)
const withoutOutput = (value) => ["false", "0"].includes(String(value ?? "").toLowerCase());
const getJob = async function(req, res) {
  var user = req.user.user
  try {
    const job = await Job.findById(user, req.params.id, (req.query.text == "true"), true, !withoutOutput(req.query.output))
    var restData = job
    restData.extravars = JSON.parse(job.extravars || "{}")
    // `payload` : the same, the word a Rundeck job uses
    restData.payload = restData.extravars
    restData.credentials = JSON.parse(job.credentials || "{}")
    restData.approval = JSON.parse(job.approval || "{}")
    // a job that waited for approval : its votes, every approval point's (models/approvalVote.model.js)
    restData.votes = job.approval ? await ApprovalVote.forJob(job.id).catch(() => []) : []
    // waiting for approval : what this user may decide on it, as Approve and Reject will judge it
    // (the review dialog, and the links of a notification, lib/approvalLinks.js)
    if (restData.status === 'approve') {
      restData.decisions = await Job.decisionsFor(user, restData).catch(() => ({ approve: false, reject: false }))
    }
    restData.notifications = JSON.parse(job.notifications || "{}")
    restData.subjobs = (job.subjobs || "").split(",").filter(x => x != "").map(x => parseInt(x))
    // the stored job it was launched from : its id and name when this user sees it, else none
    // (one deleted since included) ; its bare id is not handed out (lib/storedJobUse.js)
    restData.storedJob = await storedJobOfJob(user, job.stored_job_id)
    delete restData.stored_job_id
    // on an AWX, AAP or Ascender : the job's address there, and its workflow nodes'
    await addRunnerJobLinks(restData)
    // an ended job : what its Relaunch offers besides a full relaunch (as GET .../relaunch-options),
    // read with it, so the job page draws its Relaunch with its other buttons ; null when this user
    // may not relaunch it or the choices cannot be read
    // a paused job that cannot go on (a playbook whose process is gone, not resumable or stopped
    // where nothing can be restored) : why, and the page offers Abort only ; null when it can
    if (restData.status === 'paused') {
      restData.resume_refused = await Promise.resolve().then(() => Job.pausedRefusal(req.params.id)).catch(() => null)
    }
    if (!['running', 'approve', 'paused'].includes(restData.status)) {
      restData.relaunchOptions = await Promise.resolve().then(() => Job.relaunchOptions(user, req.params.id)).catch(() => null)
    }
    // a job whose form does not let it be relaunched (allowRelaunch: false) : relaunchable false,
    // the page offers no Relaunch (as the jobs list)
    await Promise.resolve().then(() => Job.markRelaunchable(user, [restData])).catch(() => null)
    // and one whose form lets only an admin abort it (abortable: false) : abortable false, no Abort
    await Promise.resolve().then(() => Job.markAbortable(user, [restData])).catch(() => null)
    res.status(200).json(RestResultv2.single(restData));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieve'), publicMessage(req, err)));
    }
  }
};
// a job's structured events (the af_events callback plugin on an RTE, AWX's job events for a job on
// AWX, AAP or Ascender) : the job page's host-by-task grid, timeline and recap ; only who may see
// the job (as getJob) sees them
const getJobEvents = async function(req, res) {
  try {
    // who may see the job (Job.assertReadable : findById's rule, without reading its output)
    await Job.assertReadable(req.user.user, req.params.id)
    res.status(200).json(RestResultv2.list(await JobEvent.findByJob(req.params.id)));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieve'), publicMessage(req, err)));
    }
  }
};
// one event with its whole result : a host's line of the output clicked (its details), for who may
// see the job
const getJobEvent = async function(req, res) {
  try {
    // an event's place among the job's events : a whole number from 0, nothing else
    const order = String(req.params.order ?? '');
    if (!/^\d+$/.test(order) || !Number.isSafeInteger(Number(order))) {
      return res.status(400).json(RestResultv2.error(i18n.t(req, 'jobs.invalidEventOrder', { order })));
    }
    await Job.assertReadable(req.user.user, req.params.id)
    const event = await JobEvent.findOne(req.params.id, Number(order));
    if (!event) return res.status(404).json(RestResultv2.error(`No event ${req.params.order} in job ${req.params.id}`));
    res.status(200).json(RestResultv2.single(event));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieve'), publicMessage(req, err)));
    }
  }
};
// a workflow node's variables and artifacts (the job page's node : Show variables, Show
// artifacts) : the job read as getJob reads it, so only who may see the job sees them
const getWorkflowNode = async function(req, res) {
  var user = req.user.user
  try {
    const job = await Job.findById(user, req.params.id, false, true)
    res.status(200).json(RestResultv2.single(await workflowNodeData(job, req.params.nodeId)));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieve'), publicMessage(req, err)));
    }
  }
};
// the jobs one list request returns when it does not say how many, and at most ; the jobs page reads
// its list a page at a time instead (listJobs), over every job kept
const JOBS_LIST = 1000;
const MAX_JOBS_LIST = 5000;
const findAllJobs = async function(req, res) {
    var user = req?.user?.user || {}
    // how many of the newest jobs - never more than MAX_JOBS_LIST, or ?records=10000000 read the
    // whole table
    var records = Math.min(Math.max(parseInt(req.query.records, 10) || JOBS_LIST, 1), MAX_JOBS_LIST)
    try{
      // ?user=<name>&user_type=<type>, ?runner=<name>, ?stored_job=<id>, ?schedule=<id> : one
      // user's, one runner's, one stored job's (the ones launched from it) or one schedule's jobs
      // (the ones it started)
      const jobs = await Job.findAll(user,records,{ user: req.query.user, userType: req.query.user_type, runner: req.query.runner, storedJob: req.query.stored_job, schedule: req.query.schedule })
      res.status(200).json(RestResultv2.list(jobs));
    }catch(err){
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieveJobs'), publicMessage(req, err)));
    }
};
/**
 * Answers a read of the jobs list : what it gives, 400 for a question that is none, 500 when it fails.
 *
 * Args:
 *   read (Function): (user, req) => Promise of what the answer holds.
 *
 * Returns:
 *   Function: the route's handler.
 */
const listed = (read) => async function(req, res) {
  try {
    res.status(200).json(RestResultv2.single(await read(req.user.user, req)));
  } catch (err) {
    if (err.name === 'BadRequestError') return res.status(400).json(RestResultv2.error(err.message));
    res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieveJobs'), publicMessage(req, err)));
  }
};
// a page of the jobs list, searched, filtered and sorted over every job kept (lib/jobsQuery.js)
const listJobs = listed((user, req) => Job.listPage(user, req.query));
// every job of that list the user may tick (its Select all), and the values a column's menu offers
const listSelectable = listed(async (user, req) => ({ records: await Job.listSelectable(user, req.query) }));
const listValues = listed(async (user, req) => ({ values: await Job.listValues(user, req.params.column, req.query) }));
// the jobs the user sees, counted by status (the jobs menu)
const countJobs = listed((user) => Job.countByStatus(user));
const findApprovals = async function(req, res) {
    var user = req.user.user
    try{
      const count = await Job.findApprovals(user)
      res.status(200).json(RestResultv2.single(count));
    }catch(err){
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieveApprovals'), publicMessage(req, err)));
    }
};
// the paused jobs the user sees under Jobs > Paused, counted for the header's bell
const findPaused = async function(req, res) {
    try{
      const count = await Job.countPaused(req.user.user)
      res.status(200).json(RestResultv2.single(count));
    }catch(err){
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrievePaused'), publicMessage(req, err)));
    }
};
const download = async function(req,res){
  try{
    var user = req.user.user
    var job = await Job.findById(user,req.params.id,true,true)

    var fileName = `ansibleforms-job-${job.id}.txt`;
    var joboutput = job.output || ""
    // convert output string to stream

    var readStream = new stream.PassThrough();
    readStream.write(joboutput);
    readStream.end();
  
    res.set('Content-disposition', 'attachment; filename="' + fileName + '"');
    res.set('Content-Type', 'text/plain');

    readStream.on('error', (err) => {
      logger.error(`Job download stream error: ${err.message}`)
      if (!res.headersSent) {
        res.status(500).json(RestResultv2.error('stream error'))
      } else {
        res.destroy(err)
      }
    });

    readStream.pipe(res);

  }catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieve'), publicMessage(req, err)));
    }
  }
}
const getRawFormData = async function(req, res) {
  try {
    var user = req.user.user;
    const rawFormData = await Job.getRawFormData(user, req.params.id);
    res.status(200).json(RestResultv2.single(rawFormData));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError' || err.name === 'ForbiddenError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else if (err.name === 'BadRequestError') {
      res.status(400).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieveRawData'), publicMessage(req, err)));
    }
  }
};
const deleteJob = async function(req, res) {
  try {
    var user = req?.user?.user || {};
    await Job.delete(user, req.params.id);
    res.status(200).json(RestResultv2.single({ message: i18n.t(req, 'jobs.deleted') }));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else if (err.name === 'ConflictError') {
      // the last good build of an execution environment (lib/eeBuilds.js)
      res.status(409).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedDelete'), publicMessage(req, err)));
    }
  }
};
// this is the main launch code for everything
const launch = async function(req, res) {
    //handles null error
    if(req.body.constructor === Object && Object.keys(req.body).length === 0){
        // wrong implementation -> send 409 error
        res.status(409).json(RestResultv2.error(i18n.t(req, 'errors.noDataSent')));
    }else{
        // get the form data
        var form = req.body.formName || "";
        // the client may not choose the playbook, credentials or working directory unless
        // the form declares a field of that name - stripped inside Job.launch, which is the
        // first place the form definition is known (see stripReservedExtravars)
        // `payload` says the same : the word a Rundeck job uses
        var extravars = req.body.extravars ?? req.body.payload ?? {}
        var creds = req.body.credentials || {}
        var rawFormData = req.body.rawFormData || {}
        // the uploads of the form's file fields, as POST /api/v2/job/upload returned them
        var files = (req.body.files && typeof req.body.files === 'object') ? req.body.files : {}
        // the stored job the form was filled from (opened with ?storedJob=<id>, or Load) : checked
        // by Job.launch, which records its last use (lib/storedJobUse.js)
        var storedJobId = req.body.storedJobId ?? null
        // new in 4.0.16, awxCreds are extracted from form and extravars
        var user = req?.user?.user || {}
        // check permission for verbose mode
        if (extravars.__verbose__ && !user.options.allowVerboseMode) {
          res.status(403).json(RestResultv2.error(i18n.t(req, 'errors.noVerbosePermission')));
          return false;
        }
        try{
          const job = await Job.launch({ form, user, credentials: creds, extravars, rawFormData, files, fromClient: true, storedJobId });
          res.status(200).json(RestResultv2.single(job));
        }catch(err){
          // LAUNCH_VALIDATION=enforce : the field values break the form's rules
          if (err?.name === 'ValidationError') {
            logger.warning(err.message);
            res.status(422).json(RestResultv2.error(i18n.t(req, 'jobs.invalidFormData'), err.details || err.message));
            return;
          }
          // the check toggle : not this user's to tick, or a form with no check mode
          if (err?.code === 'CHECK_FORBIDDEN') {
            res.status(403).json(RestResultv2.error(i18n.t(req, 'errors.noCheckPermission')));
            return;
          }
          if (err?.code === 'NO_CHECK_MODE') {
            res.status(400).json(RestResultv2.error(i18n.t(req, 'jobs.failedLaunch'), err.message));
            return;
          }
          logger.error("Errors in job launch: ", err)
          try{
            res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedLaunch'), publicMessage(req, err)));
          }catch(e){}
        }
    }
};
/**
 * GET /api/v2/job/check-mode?form=<name> : whether the form's check toggle gives a dry run, asked
 * as the form opens (lib/checkAvailability.js).
 *
 * Args:
 *   req (object): the request (query.form, the user).
 *   res (object): the response : { available: boolean, reason?: string, name?: string }.
 */
const getCheckMode = async function(req, res) {
    const user = req?.user?.user || {};
    try {
      const form = (await Form.load(user.roles, String(req.query.form || ''))).forms?.[0];
      if (!form) {
        res.status(404).json(RestResultv2.error('Form not found'));
        return;
      }
      res.status(200).json(RestResultv2.single(await checkAvailability(form)));
    } catch (err) {
      const status = err.name === 'AccessDeniedError' ? 403 : err.name === 'NotFoundError' ? 404 : 500;
      if (status === 500) logger.error(`Error reading the check mode of form ${req.query.form}: ${err.toString()}`);
      res.status(status).json(RestResultv2.error(status === 500 ? publicMessage(req, err) : err.message));
    }
};
/**
 * GET /api/v2/job/form-history?form=<name> : how long the form usually takes, how often it succeeds
 * and its last runs (lib/formHistory.js), for who may open the form.
 *
 * Args:
 *   req (object): the request (query.form, the user).
 *   res (object): the response : describeFormHistory's answer.
 */
const getFormHistory = async function(req, res) {
    const user = req?.user?.user || {};
    try {
      const form = (await Form.load(user.roles, String(req.query.form || ''))).forms?.[0];
      if (!form) {
        res.status(404).json(RestResultv2.error('Form not found'));
        return;
      }
      res.status(200).json(RestResultv2.single(await describeFormHistory(user, form.name)));
    } catch (err) {
      const status = err.name === 'AccessDeniedError' ? 403 : err.name === 'NotFoundError' ? 404 : 500;
      if (status === 500) logger.error(`Error reading the history of form ${req.query.form}: ${err.toString()}`);
      res.status(status).json(RestResultv2.error(status === 500 ? publicMessage(req, err) : err.message));
    }
};
const relaunchJob = async function(req, res) {

    // get the form data
    var jobid = req.params.id;
    var verbose = (req.query.verbose || "false")=="true"
    if(!jobid){
      res.status(409).json(RestResultv2.error(i18n.t(req, 'jobs.mustProvideJobId')));
      return false
    }
    var user = req?.user?.user || {}
    // check permission for verbose mode
    if (verbose && !user.options.allowVerboseMode) {
      res.status(403).json(RestResultv2.error(i18n.t(req, 'errors.noVerbosePermission')));
      return false;
    }
    // a body with `values` : relaunch with those fields changed, through the form engine ;
    // without one : replay the job as it ran
    const values = (req.body && typeof req.body.values === 'object' && req.body.values !== null && !Array.isArray(req.body.values))
      ? req.body.values : null;
    // `failedHostsOnly: true` : the same relaunch, on the hosts the job failed on only
    const failedHostsOnly = req.body?.failedHostsOnly === true;
    // `fromFailedNode: true` : a failed workflow job from its failed node, the nodes that
    // succeeded carried over
    const fromFailedNode = req.body?.fromFailedNode === true;
    try{
      const job = values
        ? await Job.relaunchWithValues({ user, id: jobid, values, verbose, failedHostsOnly, fromFailedNode })
        : await Job.relaunch(user, jobid, verbose, { failedHostsOnly, fromFailedNode });
      const message = job.failedHosts
        ? i18n.t(req, 'jobs.relaunchedFailedHosts', { id: job.id, count: job.failedHosts.length })
        : job.fromFailedNode
          ? i18n.t(req, 'jobs.relaunchedFromFailedNode', { id: job.id })
          : i18n.t(req, 'jobs.relaunched', { id: job.id });
      res.status(200).json(RestResultv2.single({ message, id: job.id, ...(job.failedHosts ? { failedHosts: job.failedHosts } : {}) }));
    } catch(err) {
      if (err.name === 'ValidationError') {
        res.status(422).json(RestResultv2.error(i18n.t(req, 'jobs.invalidFormData'), err.details || err.message));
      } else if (err.code === 'NO_FAILED_HOSTS') {
        // said in the caller's language, the model's reason as the details
        res.status(400).json(RestResultv2.error(i18n.t(req, 'jobs.noFailedHosts'), err.message));
      } else if (err.code === 'NOT_FROM_FAILED_NODE') {
        // the workflow changed since, it did not fail, it kept no nodes ... : the reason as the details
        res.status(400).json(RestResultv2.error(i18n.t(req, err.reason === 'changed' ? 'jobs.workflowChanged' : 'jobs.cannotRelaunchFromFailedNode'), err.message));
      } else if (err.name === 'BadRequestError') {
        res.status(400).json(RestResultv2.error(err.message));
      } else if (err.name === 'NotFoundError') {
        res.status(404).json(RestResultv2.error(err.message));
      } else if (err.name === 'AccessDeniedError' || err.name === 'ForbiddenError') {
        res.status(403).json(RestResultv2.error(err.message));
      } else if (err.name === 'ConflictError') {
        res.status(409).json(RestResultv2.error(err.message));
      } else {
        logger.error(`Error relaunching job: ${err.toString()}`);
        res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRelaunch'), publicMessage(req, err)));
      }
    }
};
/**
 * GET /api/v2/job/:id/relaunch-options : what the job page's Relaunch offers besides a full
 * relaunch - the hosts an ended job failed on, when it can be re-run on them ; whether a failed
 * workflow job can be relaunched from its failed node.
 *
 * Args:
 *   req (object): the request (params.id, the user).
 *   res (object): the response : { failedHosts: string[]|null, fromFailedNode: boolean }.
 *
 * Returns:
 *   Promise<void>
 */
const getRelaunchOptions = async function(req, res) {
    const user = req?.user?.user || {};
    try {
      res.status(200).json(RestResultv2.single(await Job.relaunchOptions(user, req.params.id)));
    } catch (err) {
      if (err.name === 'NotFoundError') {
        res.status(404).json(RestResultv2.error(err.message));
      } else if (err.name === 'AccessDeniedError' || err.name === 'ForbiddenError') {
        res.status(403).json(RestResultv2.error(err.message));
      } else {
        logger.error(`Error reading the relaunch options of job ${req.params.id}: ${err.toString()}`);
        res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedRetrieve'), publicMessage(req, err)));
      }
    }
};
/**
 * The comment an approve or a reject carries : the body's comment when it is text, else none.
 *
 * Args:
 *   req (object): the request.
 *
 * Returns:
 *   string|null: the comment.
 */
function commentFrom(req) {
  const comment = req.body?.comment;
  return typeof comment === 'string' && comment.trim() ? comment : null;
}
/**
 * The user a vote is given for as their delegate (type/username), when the voter names one : a
 * delegate standing in for several says which (models/approvalDelegation.model.js).
 *
 * Args:
 *   req (object): the request ; its body's onBehalfOf.
 *
 * Returns:
 *   string|null: the user ; null when none is named.
 */
function onBehalfOfFrom(req) {
  const who = req.body?.onBehalfOf;
  return typeof who === 'string' && who.trim() ? who.trim() : null;
}
// the votes on a job waiting, or that waited, for approval : who, approve or reject, when, what
// they said ; for whoever may see the job (as getJob)
const getJobVotes = async function(req, res) {
  try {
    await Job.assertReadable(req.user.user, req.params.id)
    res.status(200).json(RestResultv2.list(await ApprovalVote.forJob(req.params.id)));
  } catch (err) {
    if (err.name === 'NotFoundError') {
      res.status(404).json(RestResultv2.error(err.message));
    } else if (err.name === 'AccessDeniedError') {
      res.status(403).json(RestResultv2.error(err.message));
    } else {
      res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedVotes'), publicMessage(req, err)));
    }
  }
};
const approveJob = async function(req, res) {

    // get the form data
    var jobid = req.params.id;
    if(!jobid){
      res.status(409).json(RestResultv2.error(i18n.t(req, 'jobs.mustProvideJobId')));
      return false
    }
    var user = req?.user?.user || {}
    try{
      // what the approver says with it, optional (kept with the vote, models/approvalVote.model.js)
      const comment = commentFrom(req);
      const result = await Job.approve(user, jobid, comment, onBehalfOfFrom(req));
      // a stage of several passed, the next one started (lib/approvalStages.js) : said as such
      if (result?.waiting && result.stage) {
        const detail = { ...(comment ? { comment } : {}), stage: result.stage, stages: result.stages };
        Audit.log({ user, ip: req.ip, action: 'job.approve', targetType: 'job', target: jobid, detail });
        res.status(200).json(RestResultv2.single({
          message: i18n.t(req, 'jobs.stagePassed', { id: jobid, passed: result.stage - 1, stages: result.stages, stage: result.stage }),
          waiting: true, stage: result.stage, stages: result.stages,
        }));
        return;
      }
      // an approval needing several approvers, not reached yet : how far it is
      const progress = result?.waiting ? { approvals: result.approvals, required: result.required } : null;
      // an approval is a human decision to let privileged automation run : worth its
      // own entry beyond the generic 'someone POSTed here' the middleware records
      const detail = comment || progress ? { ...(comment ? { comment } : {}), ...(progress || {}) } : null;
      Audit.log({ user, ip: req.ip, action: 'job.approve', targetType: 'job', target: jobid, detail });
      res.status(200).json(RestResultv2.single(progress
        ? { message: i18n.t(req, 'jobs.approvalCounted', { id: jobid, count: progress.approvals, required: progress.required }), ...progress, waiting: true }
        : { message: i18n.t(req, 'jobs.approved', { id: jobid }) }));
    }catch(err){
      // Mapped like every sibling in this file. A bare 500 for a permission refusal is
      // wrong twice over: the caller is told the server broke, and auditMiddleware only
      // files 401/403 as outcome='denied' - so a refused approval was recorded as a
      // 'failure' and vanished from the very filter the audit log exists to provide.
      // (Audit.log above only runs on success, so the middleware row is the only trace.)
      if (err.name === 'NotFoundError') {
        res.status(404).json(RestResultv2.error(err.message));
      } else if (err.name === 'AccessDeniedError' || err.name === 'ForbiddenError') {
        // one's own job (four eyes), or a stage after one they approved : said in the approver's language
        const said = { OWN_JOB: 'jobs.cantApproveOwnJob', SAME_APPROVER: 'jobs.cantApproveTwoStages' }[err.code];
        res.status(403).json(RestResultv2.error(said ? i18n.t(req, said) : err.message));
      } else if (err.name === 'ConflictError') {
        res.status(409).json(RestResultv2.error(err.code === 'ALREADY_VOTED' ? i18n.t(req, 'jobs.alreadyVoted') : err.message));
      } else {
        logger.error(`Error: ${err.toString()}`)
        res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedApprove'), publicMessage(req, err)));
      }
    }    
};
const rejectJob = async function(req, res) {

    // get the form data
    var jobid = req.params.id;
    if(!jobid){
      res.status(409).json(RestResultv2.error(i18n.t(req, 'jobs.mustProvideJobId')));
      return false
    }
    var user = req?.user?.user || {}
    try{
      const comment = commentFrom(req);
      await Job.reject(user, jobid, comment, onBehalfOfFrom(req))
      Audit.log({ user, ip: req.ip, action: 'job.reject', targetType: 'job', target: jobid, detail: comment ? { comment } : null });
      res.status(200).json(RestResultv2.single({ message: i18n.t(req, 'jobs.rejected', { id: jobid }) }));
    }catch(err){
      // Mapped like every sibling in this file. A bare 500 for a permission refusal is
      // wrong twice over: the caller is told the server broke, and auditMiddleware only
      // files 401/403 as outcome='denied' - so a refused approval was recorded as a
      // 'failure' and vanished from the very filter the audit log exists to provide.
      // (Audit.log above only runs on success, so the middleware row is the only trace.)
      if (err.name === 'NotFoundError') {
        res.status(404).json(RestResultv2.error(err.message));
      } else if (err.name === 'AccessDeniedError' || err.name === 'ForbiddenError') {
        res.status(403).json(RestResultv2.error(err.message));
      } else if (err.name === 'ConflictError') {
        res.status(409).json(RestResultv2.error(err.code === 'ALREADY_VOTED' ? i18n.t(req, 'jobs.alreadyVoted') : err.message));
      } else {
        logger.error(`Error: ${err.toString()}`)
        res.status(500).json(RestResultv2.error(i18n.t(req, 'jobs.failedReject'), publicMessage(req, err)));
      }
    }    

};

export { MAX_JOBS_LIST };
export default {
  getJobEvents,
  getJobEvent,
  abortJob,
  pauseJob,
  resumeJob,
  getJob,
  getWorkflowNode,
  findAllJobs,
  listJobs,
  listSelectable,
  listValues,
  countJobs,
  findApprovals,
  findPaused,
  download,
  getRawFormData,
  deleteJob,
  launch,
  relaunchJob,
  getRelaunchOptions,
  getCheckMode,
  getFormHistory,
  approveJob,
  rejectJob,
  getJobVotes
};