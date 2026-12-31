"use strict";
import { publish } from "../lib/liveEvents.js";
import fs from "fs";
import moment from "moment";
import Helpers from "../lib/common.js";
import Errors from "../lib/errors.js";
import Settings from "./settings.model.js";
import logger from "../lib/logger.js";
import { safeParse } from "../lib/safejson.js";
import appConfig from "../../config/app.config.js";
import mysql from "./db.model.js";
import NotificationChannel from "./notificationChannel.model.js";
import Form from "./form.model.js";
import ApprovalVote, { voteLine, commentOf, timeoutLine } from "./approvalVote.model.js";
import { startApproval, currentOf, limitedStage, nextStage, passedRounds, mayApprove, isNamedApprover, approverSql, stageLine, stageNotice, stagePlace, voteTitle } from "../lib/approvalStages.js";
import { readJobsQuery, jobsWhere, jobsOrder, jobsBefore, stepFound, COLUMNS as LIST_FILTERS, VALUE_COLUMNS } from "../lib/jobsQuery.js";
import ApprovalDecision from "./approvalDecision.model.js";
import ApprovalDelegation, { refOf, userRef } from "./approvalDelegation.model.js";
import ApprovalMessage from "./approvalMessage.model.js";
import NotificationDelivery from "./notificationDelivery.model.js";
import { decideLink, decideLinks } from "../lib/approvalLinks.js";
import Expression from "./expression.model.js";
import Query from "./query.model.js";
import { resolveFormQuery } from "../lib/queryPolicy.js";
import { createFormServices } from "../lib/formServices.js";
import { validateLaunch, describeLaunchErrors, compareExtravars, stepModel } from "../lib/launchValidation.js";
import { filterRawFormData, readModelPath, maskPasswords } from "../lib/formEngine/output.js";
import { collectSecrets, registerJobSecrets, maskOutput } from "../lib/outputMask.js";
import { injectionOf } from "../lib/credentialInjections.js";
import { startJobTrace, markJob, withTrace } from "../lib/tracing.js";
import { sealPasswords, openPasswords, maskSealed, maskSealedText } from "../lib/jobPasswords.js";
import { sha256 } from "../lib/formEngine/node/hash.js";
import path from "path";
import { fileURLToPath } from "url";
import i18n from "../lib/i18n.js";
import { dispatch, resolveRunner } from "../runners/orchestrator.js";
import Credential from "./credential.model.v2.js";
import { scopeFromRoles, assertRunnerAllowed, runWithScope } from "../lib/resourceScope.js";
import { getRunner } from "../runners/index.js";
import Runner from "./runner.model.js";
import { stripTrailingSlashes } from "../lib/url.js";
import { nodeId } from "../lib/role.js";
import { NODE_DEAD_SECONDS } from "../lib/nodes.js";
import { SOCKET_MODES, queueMinutes } from "../rte/socket/protocol.js";
import { runWorkflow, findWorkflow, canceledGraph } from "./workflowRun.js";
import { parkResumable } from "../rte/abandon.js";
import { checkpointProgress, resumeRefusal, removeCheckpoints, removeEndedCheckpoints } from "../lib/jobCheckpoints.js";
import { workflowHash, fromFailedNodeCheck } from "../lib/workflowRelaunch.js";
import { jobTypeOf } from "../lib/jobTypes.js";
import { hostsFromEvents, hostsFromRecap, ranHostsFromRecap, rerunDiffers, rerunLimit, fallbackLimit, changedHostsFromEvents } from "../lib/failedHosts.js";
import { SELF_REPOSITORY } from "../lib/selfRepository.js";
import { storedJobOfLaunch, markStoredJobUsed } from "../lib/storedJobUse.js";
import { attentionFromArtifacts, withoutAttention, MESSAGE_MAX } from "../lib/jobAttention.js";
import { setAnsibleformsExtravars, withJobId, storedUser } from "../lib/ansibleformsExtravars.js";
import { takeCheckToggle, assertCheckAllowed, markCheckRun, carriedCheck, checkForChild, isCheckRun } from "../lib/checkMode.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// the form's own options that reach the job as reserved extravars (`__limit__`, `__tags__` ...)
const LAUNCH_OPTIONS = [
  "template",
  "awx",
  "runner",
  "playbook",
  "tags",
  "limit",
  "executionEnvironment",
  "check",
  "diff",
  "verbose",
  "keepExtravars",
  "allowJinjaInExtravars",
  "credentials",
  "inventory",
  "awxCredentials",
  "ansibleCredentials",
  "vaultCredentials",
  "instanceGroups",
  "scmBranch",
  "playbookSubPath",
  // the repository the playbook runs from (its root : its ansible.cfg, roles and collections
  // apply) ; none : the first repository used for playbooks, from its playbooks folder
  "playbookRepository",
  // a workflow node's run (models/workflowRun.js) : AWX's skip_tags and verbosity level
  "skipTags",
  "verbosity",
  // a playbook that resumes from its checkpoints when its RTE restarted (7.10.0)
  "resumable"
];
// read by the launch and by the runner themselves : never encrypted, even set by a password field
const READABLE_EXTRAVARS = new Set(LAUNCH_OPTIONS.map((name) => `__${name}__`));

function pushForminfoToExtravars(formObj, extravars, creds = {}) {
  // push top form fields to extravars
  // change in 4.0.16 => easier to process & available in playbook, might be handy
  // no credentials added here, because then can also come from asCredential property and these would get lost.
  for (const fieldName of LAUNCH_OPTIONS) {
    // Check if the field exists in formObj and if the property is not present in extravars
    if (
      Object.prototype.hasOwnProperty.call(formObj, fieldName) &&
      extravars[`__${fieldName}__`] === undefined
    ) {
      extravars[`__${fieldName}__`] = formObj[fieldName];
    }
  }
  // playbookRepository: __self__ still : the form is in no repository (Form.load resolves it), so
  // its playbook has no root to run from
  if (extravars.__playbookRepository__ === SELF_REPOSITORY) {
    throw new Errors.BadRequestError(`Form '${formObj.name}' runs its playbook from its own repository (playbookRepository: ${SELF_REPOSITORY}), and the form is in none`);
  }
  // the form schema spells it scm_branch ; the reserved key stayed __scmBranch__
  if (extravars.__scmBranch__ === undefined && formObj.scm_branch !== undefined) extravars.__scmBranch__ = formObj.scm_branch;
  // `job:` is `template:` in a Rundeck's or a Jenkins' words : the runners read __template__
  if (extravars.__template__ === undefined && formObj.job !== undefined) extravars.__template__ = formObj.job;
  extravars["__credentials__"] = { ...extravars["__credentials__"], ...creds };
  // console.log(extravars)
}
/**
 * Strip the reserved `__x__` execution parameters from a CLIENT-supplied extravars object.
 *
 * pushForminfoToExtravars copies playbook, inventory, tags, limit, credentials and friends
 * out of the FORM definition into `__x__` keys - but only when the key is not already set.
 * Since the launch controller passed req.body.extravars through untouched, a caller could
 * pre-set them and win:
 *
 *   {"formName":"Some form I may run","extravars":{"__playbook__":"provision.yml"}}
 *
 * ...which runs a playbook the role filter on forms was there to keep them away from, with
 * __playbookSubPath__ choosing the working directory and __ansibleCredentials__ choosing
 * whose credentials to inject. These belong to the form, never to the request.
 *
 * `__verbose__` is the one exception: it is a real client choice and the controller checks
 * allowVerboseMode before this runs.
 */
const CLIENT_SETTABLE_RESERVED = new Set(["__verbose__"]);
// the most lines a re-run's first output says of where it comes from (relaunchOriginLines)
const MAX_ORIGIN_LINES = 5;

/**
 * The reserved keys the FORM declares as fields of its own.
 *
 * Several `__x__` keys are a documented feature: "you can also dynamically set the template
 * by using a field called `__template__`" (help.yaml), and the same for `__playbook__`,
 * `__inventory__` and `__tags__`. Such a field is declared in config.yaml, so it is the FORM
 * author's decision - but its value is submitted by the browser like any other field, which
 * makes it indistinguishable on the wire from a key an attacker injected into a raw API
 * call. Stripping every `__x__` therefore silently disabled the documented overrides: the
 * key was dropped, pushForminfoToExtravars then filled it from the static form property
 * (it only writes a reserved key when it is absent), and the job ran the WRONG template
 * while reporting success.
 *
 * The form definition is the thing that tells the two apart, so it is the gate: a reserved
 * key is accepted only when the form declares a field that writes it - by that name, by its
 * `model`, or inside a wizard step's subform. A client that
 * invents `__playbook__` for a form which never declared it is still refused, which is the
 * hole this was written to close.
 */
function declaredReservedFields(formObj) {
  const names = new Set();
  if (!formObj || typeof formObj !== "object") return names;
  const reserved = (key) => typeof key === "string" && /^__.*__$/.test(key);
  // The top-level extravar a field writes, as the client builds it : its `model` (one or
  // several) or else its name, under the wizard step's defaultModel unless the model starts
  // with "/" (written at the root). "a.b" and "a[0]" land under "a".
  const topKeys = (field, prefix = "") => {
    const models = field.model !== undefined && field.model !== null ? [].concat(field.model) : [field.name];
    return models
      .filter((m) => typeof m === "string" && m.trim())
      .map((m) => (m.startsWith("/") ? m.slice(1) : prefix ? `${prefix}.${m}` : m))
      .map((m) => m.split(/\s*\.\s*/)[0].replace(/\[[0-9]+\]$/, "").trim());
  };
  const addFields = (fields, prefix = "") => {
    for (const field of fields || []) {
      if (!field || typeof field !== "object") continue;
      // the field's own name, as before : a field called __playbook__ is a declaration
      if (!prefix && reserved(field.name)) names.add(field.name);
      for (const key of topKeys(field, prefix)) if (reserved(key)) names.add(key);
    }
  };
  addFields(formObj.fields);
  // multistep: each step carries its own fields, and a step is launched as a form of its own
  for (const step of formObj.steps || []) addFields(step?.fields);
  // wizard: each step is a subform whose fields are merged into the extravars, under the
  // step's defaultModel when it has one. Form.load inlines those subforms as formObj.subforms.
  for (const step of Array.isArray(formObj.wizard) ? formObj.wizard : []) {
    const sub = (formObj.subforms || []).find((s) => s?.name === step?.subform);
    if (!sub) continue;
    const prefix = typeof step.defaultModel === "string" ? step.defaultModel.trim().replace(/^\.+|\.+$/g, "") : "";
    addFields(sub.fields, prefix);
  }
  return names;
}
function stripReservedExtravars(extravars, formObj = null) {
  if (!extravars || typeof extravars !== "object") return {};
  const declared = declaredReservedFields(formObj);
  const removed = [];
  for (const key of Object.keys(extravars)) {
    if (/^__.*__$/.test(key) && !CLIENT_SETTABLE_RESERVED.has(key) && !declared.has(key)) {
      delete extravars[key];
      removed.push(key);
    }
  }
  if (removed.length) {
    logger.warning(`Ignoring reserved extravars supplied by the client: ${removed.join(", ")}`);
  }
  return extravars;
}

/**
 * Keep only the credentials a CLIENT may send : the ones the form declares.
 *
 * The browser sends a credentials map built from the form's credential fields (a field of
 * type `credential`, or any field with `asCredential: true`), keyed by the field's name.
 * pushForminfoToExtravars merges that map into `__credentials__`, so a raw REST call could
 * add a key of its own and hand the job any stored credential, under any name, on a form
 * that never asked for one. The form definition is the gate, as for the reserved extravars :
 * a key survives only when the form (one of its multistep steps, or a wizard step's
 * subform) declares a credential field by that name.
 *
 * Args:
 *   credentials (object): the credentials map from the request body.
 *   formObj (object): the form being launched, as Form.load returned it.
 *
 * Returns:
 *   object: a new map holding only the declared keys ; {} when none is declared or the
 *     map is not an object.
 */
function stripUndeclaredCredentials(credentials, formObj = null) {
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) return {};
  const declared = new Set();
  const addFields = (fields) => {
    for (const field of fields || []) {
      if (!field || typeof field !== "object" || typeof field.name !== "string") continue;
      if (field.asCredential === true || field.type === "credential") declared.add(field.name);
    }
  };
  addFields(formObj?.fields);
  // multistep: each step carries its own fields
  for (const step of formObj?.steps || []) addFields(step?.fields);
  // wizard: each step is a subform, inlined by Form.load as formObj.subforms
  for (const step of Array.isArray(formObj?.wizard) ? formObj.wizard : []) {
    const sub = (formObj.subforms || []).find((s) => s?.name === step?.subform);
    if (sub) addFields(sub.fields);
  }
  const kept = {};
  const removed = [];
  for (const [key, value] of Object.entries(credentials)) {
    if (declared.has(key)) kept[key] = value;
    else removed.push(key);
  }
  if (removed.length) {
    logger.warning(`Ignoring credentials supplied by the client that the form does not declare: ${removed.join(", ")}`);
  }
  return kept;
}

/**
 * The raw form data a job keeps, for a relaunch : the user's input only, filtered by the
 * form's fields (filterRawFormData). A wizard has no fields of its own ; its raw form data
 * is its step drafts (`{ __wizard__: true, drafts, skipped }`), each draft filtered by its
 * step's subform, so that a relaunch can check the steps again.
 *
 * Args:
 *   formObj (object): the form, its subforms inlined.
 *   rawFormData (object): the raw form data the launch sent.
 *
 * Returns:
 *   object: the filtered raw form data.
 */
function filterRawFormDataOf(formObj, rawFormData) {
  const subforms = formObj?.subforms || [];
  const steps = Array.isArray(formObj?.wizard) ? formObj.wizard.filter((step) => step && !step.summary) : [];
  if (!steps.length) return filterRawFormData(formObj?.fields || [], rawFormData, subforms);
  if (rawFormData?.__wizard__ !== true || !rawFormData.drafts || typeof rawFormData.drafts !== "object") return {};
  const drafts = {};
  const skipped = {};
  for (const step of steps) {
    const name = step.name || step.subform;
    const sub = subforms.find((s) => s?.name === step.subform);
    const draft = rawFormData.drafts[name];
    if (sub && draft && typeof draft === "object" && !Array.isArray(draft)) {
      drafts[name] = filterRawFormData(sub.fields || [], draft, subforms);
    }
    if (rawFormData.skipped?.[name] === true) skipped[name] = true;
  }
  return { __wizard__: true, drafts, skipped };
}

/**
 * The scope of a user : the credentials, secret stores and runners their roles allow
 * (lib/resourceScope.js), from the roles of the configuration as it is now.
 *
 * Args:
 *   user (object): the user.
 *
 * Returns:
 *   Promise<object|null>: the scope, or null when nothing limits the user.
 */
async function scopeOfUser(user) {
  if (!user || (user.roles || []).includes("admin")) return null;
  const base = await Form.load(null, null, null, true);
  return scopeFromRoles(user, base?.roles || []);
}

/**
 * Refuses a launch whose credentials or runner the user's roles do not allow : every
 * credential the job passes on (its credential map, the ansible and vault credentials) and
 * the runner it would run on. Checked as the launching user, before the job exists ; the job's
 * own dispatch then runs with no request scope, so an approver's roles never judge it.
 *
 * Args:
 *   user (object): the launching user.
 *   jobType (string): ansible, awx or multistep.
 *   extravars (object): the job's extravars (its __credentials__, __runner__ ...).
 *   creds (object): the job's credential map.
 *
 * Raises:
 *   Errors.AccessDeniedError: a credential, a secret store or the runner is not allowed.
 */
async function assertLaunchScope(user, jobType, extravars, creds, formType) {
  const scope = await scopeOfUser(user);
  if (!scope) return;
  const specs = [...Object.values(extravars.__credentials__ || creds || {}), extravars.__ansibleCredentials__, extravars.__vaultCredentials__];
  for (const spec of specs) await Credential.assertAllowed(spec, scope);
  if (scope.runners && (jobType === "ansible" || jobType === "awx")) {
    let runner = null;
    try {
      runner = (await resolveRunner({ jobType, formType, extravars }))?.row || null;
    } catch {
      // no runner at all : the dispatch fails the job and says why
    }
    if (runner) assertRunnerAllowed(runner.name, scope);
  }
}

/**
 * Put the launching user into the extravars/**
 * Put the launching user into the extravars as `ansibleforms_user`, trimmed to whatever the
 * instance and the form asked for (see Helpers.userForExtravars).
 *
 * Called from Job.launch rather than from the four places that used to assign the object -
 * the two launch controllers, the schedule and the datasource - because this is the first
 * point where the FORM is known, and the form may override the global setting with its own
 * `userExtravars`. One place instead of four, and it runs before the job row is written, so
 * the copy in jobs.extravars is trimmed too : that copy, not just the one AWX receives, is
 * half of what the setting exists to stop leaking.
 *
 * Delete first, ALWAYS. A client controls req.body.extravars and the controllers used to
 * overwrite `ansibleforms_user` with the real user - but under `none` there is nothing to
 * overwrite it with, so an assignment that is merely skipped would leave a forged object
 * standing in for the one the setting took away.
 *
 * Whose user object it is : the `user` passed to Job.launch, always, with one exception.
 * A relaunch (`replay`) replays a stored job, whose extravars carry the user who SUBMITTED
 * it, and replaying a job must not rewrite who ran it, so that one is kept. If the stored
 * job has none, because it ran under `none`, the replay gets none either; filling in the
 * person who pressed relaunch would make them the submitter.
 *
 * Nothing else may keep a user found in the extravars. The launch controllers get them
 * from a request body, and the schedule and the datasource get them from their own
 * `extra_vars` YAML, which whoever edits the schedule writes. Either way an
 * `ansibleforms_user` in there is somebody claiming to be a user they are not, which is
 * precisely the claim the FAQ tells playbook authors to assert on.
 */
function setUserExtravars(extravars, user, formObj, replay = false) {
  // a stored job's submitter : in __ansibleforms__.user, or ansibleforms_user of a job stored before it
  const source = replay ? storedUser(extravars) : user;
  delete extravars.ansibleforms_user;
  if (source === undefined || source === null) return extravars;
  const trimmed = Helpers.userForExtravars(source, formObj?.userExtravars);
  if (trimmed !== undefined) extravars.ansibleforms_user = trimmed;
  return extravars;
}

function getTimestamp() {
  return moment.utc(Date.now()).format("YYYY-MM-DD HH:mm:ss");
}

//job stuff... interaction with job database
var Job = function (job) {
  if (job.form && job.form != "") {
    // first time insert
    this.form = job.form;
    this.target = job.target;
    this.user = job.user;
    this.user_type = job.user_type;
    this.job_type = job.job_type;
    this.start = getTimestamp();
    this.extravars = job.extravars;
    this.credentials = job.credentials;
    this.notifications = job.notifications;
    // the stored job it was launched from (lib/storedJobUse.js), only when there is one
    if (job.stored_job_id) this.stored_job_id = job.stored_job_id;
    // the schedule that started it (Schedule.launch), only when there is one
    if (job.schedule_id) this.schedule_id = job.schedule_id;
    // a playbook (job_type ansible, every one since 7.10.0 : its RTE records checkpoints), only when it is one
    if (job.resumable) this.resumable = 1;
    // run in check mode, whoever asked for it (the form, a field, the toggle, a workflow node), only when it is
    if (job.check_mode) this.check_mode = 1;
  }
  if (job.step && job.step != "") {
    // allow single step update
    this.step = job.step;
  }
  if (job.status && job.status != "") {
    // allow single status update
    this.status = job.status;
  }
  if (job.end && job.end != "") {
    // allow single status update
    this.end = job.end;
  }
  if (job.parent_id) {
    this.parent_id = job.parent_id;
  }
};
Job.create = async function (record) {
  // create job
  logger.notice(`Creating job`);
  // the node that follows this job (tracks it on its runner, drives its steps) : when that
  // node restarts or dies, its jobs are ended rather than left 'running' for good
  const res = await mysql.do("INSERT INTO AnsibleForms.`jobs` set ?", { tracker: nodeId, ...record });
  return res.insertId;
};
// ─── the sweeps : jobs nobody follows any more end as abandoned ───
//
// A sweep matches only a job that is still under way : status 'running' (and, where the loop
// that drove it is known to be gone, a workflow job waiting on one of its approval nodes). It
// never matches on abort_requested alone : that flag outlives the job when the abort came too
// late (an aborted workflow, an RTE, AWX or Semaphore job that succeeded before the cancel
// reached it, an approval gate aborted and then rejected), and matching on it turned those
// finished jobs into 'abandoned' after the fact.

// a workflow job waiting on an approval node : under way, but only while its loop lives
const WAITING_WORKFLOW = "(status='approve' AND job_type='workflow')";

/**
 * The hourly sweep : running jobs that showed no sign of life for a day.
 *
 * The age is measured from the job's last activity, not from its start : the latest of its
 * start and its last output line. A workflow or a job that waited more than a day for its
 * approval and was approved just now prints its "approved by" line when it runs on, so it is
 * not abandoned while it runs. Only jobs no runner claimed : one running on an RTE (jobs.host
 * = its name) carries on when the app restarts, and that RTE cleans up its own jobs when it
 * restarts.
 *
 * Args:
 *   all (boolean): every running job, whatever its age (no caller today).
 *
 * Returns:
 *   Promise<number>: the jobs abandoned.
 */
Job.abandon = async function (all = false) {
  logger.notice(`Abandoning jobs`);
  // step 1 : only running jobs, the abort flag answered with the status
  var sql =
    "UPDATE AnsibleForms.`jobs` j set j.status='abandoned',j.abandoned_at=UTC_TIMESTAMP(),j.abort_requested=0 where j.status='running' and j.host IS NULL ";
  if (!all) {
    // step 2 : a day old, and quiet for a day (no output line since)
    sql = sql +
      "and (j.start < (NOW() - INTERVAL 1 DAY)) " +
      "and NOT EXISTS (SELECT 1 FROM AnsibleForms.`job_output` o WHERE o.job_id=j.id AND o.`timestamp` > (NOW() - INTERVAL 1 DAY))";
  }
  const res = await mysql.do(sql);
  return res.changedRows;
};

/**
 * At a process start : the jobs this node followed died with its previous run - the running
 * ones, and the workflow jobs waiting on an approval node (their loop lived in this process
 * too : approved, nothing would run them on). `untracked` adds the jobs no node follows
 * (started before 7) ; only the worker's start passes it, so they are swept once per database,
 * not by every app node that starts.
 *
 * Args:
 *   tracker (string|null): the node whose jobs end (null : none, with untracked only).
 *   options (object):
 *     untracked (boolean): also the jobs no node follows.
 *
 * Returns:
 *   Promise<number>: the jobs abandoned.
 */
Job.abandonOwn = async function (tracker, { untracked = false } = {}) {
  const res = await mysql.do(
    `UPDATE AnsibleForms.\`jobs\` set status='abandoned',abandoned_at=UTC_TIMESTAMP(),abort_requested=0 where (status='running' or ${WAITING_WORKFLOW}) and host IS NULL and (tracker=?` +
      (untracked ? " or tracker IS NULL" : "") + ")",
    [tracker]);
  return res.changedRows;
};

/**
 * The worker, every minute : the jobs of a node that stopped answering (its row in `nodes` is
 * older than NODE_DEAD_SECONDS, or gone) - a container that was replaced and will never come
 * back under the same name to clean up after itself. A job belongs to the RTE running it
 * (jobs.host) when there is one - it carries on when the app node that started it goes - and
 * otherwise to the node following it (jobs.tracker). A workflow job waiting on an approval
 * node goes too : its loop died with that node.
 *
 * A job running on a socket-mode RTE (its runner's rte_mode is outbound or inbound) is given
 * RTE_QUEUE_MINUTES instead (0 : for ever). Its row in `nodes` is written by the app node
 * holding the RTE's socket, so it ages while the connection is down, while the playbook runs on
 * and the RTE spools its output : back within that time, it sends what it kept and the job goes
 * on ; back without the job, the hub abandons it (runners/rteHub.js abandonLost). A
 * database-mode RTE writes its own row, and an app or a worker node too : NODE_DEAD_SECONDS.
 *
 * Args:
 *   self (string): this node, whose own jobs are never swept here.
 *
 * Returns:
 *   Promise<number>: the jobs abandoned.
 */
Job.abandonDeadNodes = async function (self = nodeId) {
  const owner = "COALESCE(j.host, j.tracker)";
  // step 1 : a job a socket-mode RTE claimed (jobs.host), on a runner in a socket mode now
  const onSocketRte =
    "j.host IS NOT NULL AND EXISTS (SELECT 1 FROM AnsibleForms.`runners` r WHERE r.name=j.runner AND r.type='rte' " +
    "AND r.rte_mode IN (?))";
  // step 2 : that RTE's row seen within RTE_QUEUE_MINUTES (0 : kept for ever, its row or not)
  const minutes = queueMinutes();
  const rteRecent = minutes
    ? " AND EXISTS (SELECT 1 FROM AnsibleForms.`nodes` rn WHERE rn.id=j.host AND rn.role='rte' AND rn.last_seen > (NOW() - INTERVAL ? SECOND))"
    : "";
  // step 3 : a resumable playbook with its checkpoints on such an RTE : parked, paused, rather than
  // abandoned (rte/abandon.js parkResumable : a Resume starts it again at its first unfinished task)
  const deadHost =
    `(j.status IN ('running','paused')) and j.host IS NOT NULL and j.host<>? ` +
    "and NOT EXISTS (SELECT 1 FROM AnsibleForms.`nodes` n WHERE n.id=j.host AND n.last_seen > (NOW() - INTERVAL ? SECOND)) " +
    `and NOT (${onSocketRte}${rteRecent})`;
  await parkResumable(deadHost, [self, NODE_DEAD_SECONDS, SOCKET_MODES, ...(minutes ? [minutes * 60] : [])]).catch((e) =>
    logger.warning(`The resumable playbooks of stopped runners were not parked: ${e.message}`)
  );
  // step 4 : the dead-node rule, but for the jobs of a socket-mode RTE still in its window
  const res = await mysql.do(
    "UPDATE AnsibleForms.`jobs` j set j.status='abandoned',j.abandoned_at=UTC_TIMESTAMP(),j.abort_requested=0 " +
    // and a playbook paused on that RTE : its process is gone with it (a paused workflow job is
    // nobody's : any node resumes it)
    `where (j.status='running' or (j.status='approve' and j.job_type='workflow') or (j.status='paused' and j.job_type='ansible' and j.host IS NOT NULL)) and ${owner} IS NOT NULL and ${owner}<>? ` +
    `and NOT EXISTS (SELECT 1 FROM AnsibleForms.\`nodes\` n WHERE n.id=${owner} AND n.last_seen > (NOW() - INTERVAL ? SECOND)) ` +
    `and NOT (${onSocketRte}${rteRecent})`,
    [self, NODE_DEAD_SECONDS, SOCKET_MODES, ...(minutes ? [minutes * 60] : [])], true);
  return res.changedRows;
};

// an abandoned job may be followed again (lib/jobResume.js) or end after all : its notification
// waits this long, as its trace does (lib/tracing.js)
const ABANDONED_NOTIFY_MINUTES = 10;
// a job quiet for longer than this when a sweep finds it is old news : it notifies nobody
const ABANDONED_NOTIFY_DAYS = 30;
// how many are sent in one run : the rest at the next one, a minute later
const ABANDONED_NOTIFY_BATCH = 100;

/**
 * The worker, every minute : sends the end notification of the jobs a sweep abandoned that are
 * still abandoned ABANDONED_NOTIFY_MINUTES later. Once per job : each is claimed in one statement
 * before it is sent, so of several nodes only one sends it, and a job followed again and
 * abandoned a second time says nothing more.
 *
 * Left out : the jobs abandoned before the app kept the time (no abandoned_at), the ones no node
 * followed (started before 7) and the ones quiet for ABANDONED_NOTIFY_DAYS - a first start may
 * sweep hundreds of them. A multistep whose step still runs waits for that step, which may end it.
 *
 * Returns:
 *   Promise<number>: the notifications sent.
 */
Job.notifyAbandoned = async function () {
  // step 1 : the jobs that waited long enough
  const rows = await mysql.do(
    "SELECT j.id FROM AnsibleForms.`jobs` j WHERE j.status='abandoned' AND j.abandoned_notified=0 AND j.tracker IS NOT NULL " +
      "AND j.abandoned_at <= (UTC_TIMESTAMP() - INTERVAL ? MINUTE) " +
      "AND (j.start > (NOW() - INTERVAL ? DAY) OR EXISTS (SELECT 1 FROM AnsibleForms.`job_output` o WHERE o.job_id=j.id AND o.`timestamp` > (NOW() - INTERVAL ? DAY))) " +
      "AND NOT EXISTS (SELECT 1 FROM AnsibleForms.`jobs` c WHERE c.parent_id=j.id AND c.status IN ('running','paused','approve')) " +
      "ORDER BY j.id LIMIT ?",
    [ABANDONED_NOTIFY_MINUTES, ABANDONED_NOTIFY_DAYS, ABANDONED_NOTIFY_DAYS, ABANDONED_NOTIFY_BATCH]
  );
  let sent = 0;
  for (const { id } of rows || []) {
    // step 2 : claimed, unless another node did or the job went on meanwhile
    const res = await mysql.do("UPDATE AnsibleForms.`jobs` SET abandoned_notified=1 WHERE id=? AND status='abandoned' AND abandoned_notified=0", [id]);
    if (!res?.affectedRows) continue;
    // step 3 : sent as any other end (a failure is logged there, never tried again)
    if (await Job.sendStatusNotification(id)) sent++;
  }
  return sent;
};

/**
 * Whether another node follows a job now : it was taken over (lib/jobResume.js claim) while
 * this node's heartbeat had lapsed. The node that lost it stops following it - no more output
 * lines, no end of its own - so the job is written by one follower only.
 *
 * A job no node names (from before 7) or one an RTE runs (jobs.host) is nobody else's.
 *
 * Args:
 *   id (number): the job.
 *   self (string): this node.
 *
 * Returns:
 *   Promise<boolean>: true when jobs.tracker names another node.
 */
/**
 * A multistep moves on to its next step : the step written, in one statement that matches only
 * a multistep still running and still followed by this node. A sweep that abandoned it, an end
 * written meanwhile, or a take-over by another node leaves it as it is.
 *
 * Args:
 *   id (number): the multistep job.
 *   step (string): the step's name.
 *   self (string): this node.
 *
 * Returns:
 *   Promise<boolean>: true when this loop may run the step.
 */
Job.claimNextStep = async function (id, step, self = nodeId) {
  const res = await mysql.do(
    "UPDATE AnsibleForms.`jobs` SET step=? WHERE id=? AND status='running' AND (tracker IS NULL OR tracker=?)",
    [step, id, self]);
  return (res?.affectedRows || 0) > 0;
};

Job.followedElsewhere = async function (id, self = nodeId) {
  const rows = await mysql.do("SELECT tracker, host FROM AnsibleForms.`jobs` WHERE id=?", [id], true);
  const row = rows?.[0];
  if (!row) return false;
  if (row.host) return false;
  return row.tracker != null && row.tracker !== self;
};
Job.resetAbortRequested = async function (id) {
  logger.debug(`Resetting abort requested for job ${id}`);
  await mysql.do(
    "UPDATE AnsibleForms.`jobs` set abort_requested=0 WHERE id=?",
    [id]
  );
};

Job.update = async function (record, id) {
  logger.notice(`Updating job ${id} -> status=${record.status}`);
  try {
    await mysql.do("UPDATE AnsibleForms.`jobs` set ? WHERE id=?", [record, id]);
  } catch (error) {
    logger.error("Failed to update job", error);
  }
};
/**
 * Moves a job to another status only from the ones given : one statement, so of two writers
 * racing for the same job (the RTE's own end, a sweep that gave it up, the app failing it) only
 * the first one wins.
 *
 * Args:
 *   id (number): the job.
 *   from (string[]): the statuses it may move from.
 *   fields (object): what to write, the new status included.
 *
 * Returns:
 *   Promise<boolean>: true when this call moved it.
 */
Job.transitionStatus = async function (id, from, fields) {
  // a job that ends answers its abort in the same statement : the flag must not outlive the
  // job (a sweep, a relaunch and a second abort all read it). A rejected workflow job is the
  // exception : only its approval node was rejected, its loop runs on, and an abort that came
  // in while it waited must still stop it.
  const write = { ...fields };
  if (TERMINAL_STATUS.includes(write.status) && !("abort_requested" in write)) {
    write.abort_requested = write.status === "rejected" ? KEEP_WORKFLOW_ABORT : 0;
  }
  // and its pause : an ended job has none to answer (a rejected workflow job's loop runs on, its
  // pause with it)
  if (TERMINAL_STATUS.includes(write.status) && write.status !== "rejected" && !("pause_requested" in write)) {
    write.pause_requested = 0;
  }
  const res = await mysql.do("UPDATE AnsibleForms.`jobs` SET ? WHERE id=? AND status IN (?)", [write, id, from]);
  const moved = (res?.affectedRows || 0) > 0;
  // the phase its trace shows from here (lib/tracing.js)
  if (moved && write.status) await markJob(id, write.status);
  return moved;
};

// the abort flag of a job moved to 'rejected' : kept for a workflow job (its loop reads it),
// cleared for any other (written as SQL, so one statement decides on the row's own job type)
const KEEP_WORKFLOW_ABORT = { toSqlString: () => "IF(job_type='workflow', abort_requested, 0)" };

// the statuses a job ends from : running, and abandoned - a job the app gave up on (its node
// stopped answering) that its runner finished after all ends with what really happened - and
// paused : a paused job aborted (paused -> aborted), or a paused playbook whose process ended
const ENDS_FROM = ["running", "abandoned", "paused"];

// opts.rethrow : a failure is thrown to the caller, not only logged - the RTE hub then does not
// ack the end, and the RTE sends it again (runners/rteHub.js onItem)
Job.endJobStatus = async (
  jobid,
  counter,
  stream,
  status,
  message,
  awx_artifacts = {},
  opts = {}
) => {
  try {
    // a playbook that succeeded may say it needs attention (lib/jobAttention.js) : the job then
    // ends as 'warning', with the playbook's message. A failed or aborted job stays what it is.
    // opts.statusMessage : the message of a warning the app itself decides on (a multistep).
    let statusMessage = opts.statusMessage || null;
    let statusDetail = null;
    const attention = attentionFromArtifacts(awx_artifacts);
    if (attention && status === "success") {
      if (attention.error) {
        message += `\n[WARNING]: The job status was ignored: ${attention.error}`;
      } else if (attention.attention) {
        status = "warning";
        stream = "stdout";
        statusMessage = attention.message;
        statusDetail = attention.detail;
        message += `\n[WARNING]: Needs attention: ${attention.message}`;
        if (attention.detailDropped) message += `\n[WARNING]: The job status detail was too large and was not stored`;
      }
    }
    // the end is written once : a second writer (a late RTE, a sweep, the app failing it) finds
    // the job ended and leaves it - no second last line, no second mail
    // the abort flag is answered in the same statement : an ended job never carries it
    const moved = await Job.transitionStatus(jobid, ENDS_FROM, {
      status: status,
      end: getTimestamp(),
      awx_artifacts: JSON.stringify(withoutAttention(awx_artifacts)),
      abort_requested: 0,
      // masked as the output is : a message that echoes a credential does not store it
      status_message: status === "warning" && statusMessage ? maskOutput(jobid, String(statusMessage).slice(0, MESSAGE_MAX)) : null,
      status_detail: status === "warning" && statusDetail != null ? maskOutput(jobid, JSON.stringify(statusDetail)) : null,
      pause_requested: 0,
    });
    if (!moved) {
      logger.debug(`Job ${jobid} has ended already: not ending it again as ${status}`);
      return;
    }
    // a resumable playbook's checkpoints : of no use any more
    await removeCheckpoints(jobid).catch((e) => logger.debug(`Job ${jobid}: its checkpoints were not removed: ${e.message}`));
    await Job.createOutput({
      output: message,
      output_type: stream,
      job_id: jobid,
      order: counter,
    });
    return await Job.sendStatusNotification(jobid);
  } catch (error) {
    logger.error("Failed to end the job.", error);
    if (opts.rethrow) throw error;
  }
};
Job.printJobOutput = async (data, type, jobid, counter, incrementIssue) => {
  if (incrementIssue) {
    await Job.deleteOutput({ job_id: jobid });
  }
  return await Job.createOutput({
    output: data,
    output_type: type,
    job_id: jobid,
    order: counter,
  });
};
// the last output line written for a job ; the next one is this + 1. Every writer (the
// app, an RTE) continues from the database, so two of them never collide.
Job.lastOrder = async function (jobId) {
  const res = await mysql.do("SELECT COALESCE(MAX(`order`),0) AS last FROM AnsibleForms.`job_output` WHERE job_id=?", [jobId]);
  return Number(res?.[0]?.last) || 0;
};
/**
 * A job's output rows, in order : what a runner reads back when it follows the job again
 * (runners/awx/api.js Awx.resume).
 *
 * Args:
 *   jobId (number): the job.
 *
 * Returns:
 *   Promise<object[]>: [{ order, output_type, output }].
 */
Job.outputRows = async function (jobId) {
  return mysql.do("SELECT `order`, output_type, output FROM AnsibleForms.`job_output` WHERE job_id=? ORDER BY `order`", [jobId]);
};
/**
 * Drops the stdout a tracker stored after it launched a job (after the "Launched template" line,
 * or the last "Following job ... again" line) : the tracker that follows the job again reads
 * the remote job's full stdout, which replaces it. The other lines (the launch, an abort
 * request, an error) stay.
 *
 * Args:
 *   jobId (number): the job.
 *   rows (object[]): its output rows (Job.outputRows).
 *
 * Returns:
 *   Promise<number>: the rows dropped.
 */
Job.dropTrackedStdout = async function (jobId, rows) {
  const mark = (rows || [])
    .filter((r) => /^ok: \[(Launched template |Following job )/.test(String(r.output || "")))
    .reduce((max, r) => Math.max(max, Number(r.order)), -1);
  if (mark < 0) return 0;
  const res = await mysql.do(
    "DELETE FROM AnsibleForms.`job_output` WHERE job_id=? AND output_type='stdout' AND `order`>?",
    [jobId, mark]
  );
  return res?.affectedRows || 0;
};
Job.isAbortRequested = async function (id) {
  const res = await mysql.do(
    "SELECT abort_requested FROM AnsibleForms.`jobs` WHERE id=?;",
    [id]
  );
  return !!res[0].abort_requested;
};
/**
 * Whether a user acts on every user's jobs (abort, delete, relaunch) : an admin, or a role with
 * manageAllJobs.
 *
 * Args:
 *   user (object): the user.
 *
 * Returns:
 *   boolean: true when they may.
 */
export function managesAllJobs(user) {
  return (user?.roles || []).includes("admin") || !!user?.options?.manageAllJobs;
}

/**
 * Whether a user sees every user's jobs : an admin, showAllJobLogs, or manageAllJobs (acting on
 * a job means seeing it).
 *
 * Args:
 *   user (object): the user.
 *
 * Returns:
 *   boolean: true when they may.
 */
export function seesAllJobs(user) {
  return managesAllJobs(user) || !!user?.options?.showAllJobLogs;
}

/**
 * @param {object} user The caller. REQUIRED - this had no authorization at all, so any
 *   authenticated user could abort any other user's running playbook by id. Every sibling
 *   (delete, findById) filters on j.user/j.user_type; this one did not, which also made
 *   the AccessDeniedError branch in both job controllers dead code.
 *   Aborting is a mutation of somebody else's run, so it uses the OWNER rule rather than
 *   the read rule - showAllJobLogs lets you watch a job, not kill it.
 */
Job.abort = async function (user, id) {
  logger.notice(`Aborting job ${id}`);
  await assertManages(user, id);
  // here, not in requestAbort : what the app aborts itself (the jobs of a workflow or a multistep
  // being aborted, a job paused too long) goes on working
  await assertAbortable(user, id);
  const abort_requested = await Job.isAbortRequested(id);
  if (abort_requested) {
    throw new Errors.ConflictError("Abort already requested for this job");
  }

  const res = await Job.requestAbort(id);
  if (res.changedRows != 1) {
    throw new Errors.ConflictError("This job was not running");
  }
  // a paused job that nothing runs any more : a workflow (its loop stopped when it paused), a
  // playbook whose process is gone (no runner holds it) - ended here, paused -> aborted
  if (await endPausedAbort(id, user)) return res;

  // A multistep runs each step as a job of its own (jobs.parent_id = the multistep), and
  // that step's runner - Exec.executeCommand for a playbook, Awx.trackJob(Workflow
  // Job) for AWX - only watches the flag of its OWN row. Flagging just the multistep made it
  // skip the steps that had not started yet, while the step already running carried on to
  // the end : a playbook kept running for as long as it took, and an AWX job was never
  // cancelled. So the running step gets the same abort as a single job would.
  // Ownership was checked on the multistep above, and its steps run as the same user.
  const runningSteps = await mysql.do(
    "SELECT id FROM AnsibleForms.`jobs` WHERE parent_id=? AND status='running'",
    [id]
  );
  for (const step of runningSteps || []) {
    logger.notice(`Aborting step ${step.id} of multistep job ${id}`);
    try {
      await Job.requestAbort(step.id);
    } catch (err) {
      // the multistep itself is flagged already, so it still stops after this step
      logger.error(`[Job ${step.id}] Failed to abort step of job ${id}: ${err.message}`);
    }
  }
  return res;
};
/**
 * Whether a user may act on a job (abort, pause, resume it) : its owner, an admin, or a role with
 * manageAllJobs. Aborting, pausing and resuming change somebody else's run, so they follow the
 * owner rule rather than the read rule : showAllJobLogs lets one watch a job, not stop it.
 *
 * Args:
 *   user (object): the caller.
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<void>: once the access is checked.
 *
 * Raises:
 *   NotFoundError: no such job.
 *   AccessDeniedError: the user may not act on it.
 */
async function assertManages(user, id) {
  await Job.checkExists(id);
  if (!user || !user.username) {
    throw new Errors.AccessDeniedError(`You do not have access to job ${id}`);
  }
  // the owner, an admin, or a role with manageAllJobs
  if (!managesAllJobs(user)) {
    const owned = await mysql.do(
      "SELECT id FROM AnsibleForms.`jobs` WHERE id=? AND user=? AND user_type=?",
      [id, user.username, user.type]
    );
    if (owned.length !== 1) {
      throw new Errors.AccessDeniedError(`You do not have access to job ${id}`);
    }
  }
}

/**
 * Whether a user aborts any job, whatever its form says (abortable: false) : an admin only, so a
 * job that runs away can still be stopped. A role with manageAllJobs does not.
 *
 * Args:
 *   user (object): the caller.
 *
 * Returns:
 *   boolean: true when they do.
 */
const abortsAnyJob = (user) => (user?.roles || []).includes("admin");

/**
 * The forms whose jobs only an admin may abort (abortable: false), as they are now. Every form,
 * whatever the caller's roles : one they no longer see keeps its rule. A form that is gone
 * (removed or renamed) has none left, so its jobs can be aborted as any other.
 *
 * Returns:
 *   Promise<Set<string>>: their names.
 *
 * Raises:
 *   Error: the forms cannot be read.
 */
Job.unabortableForms = async function () {
  const config = await Form.load(["admin"]);
  return new Set((config?.forms || []).filter((f) => f?.abortable === false).map((f) => f.name));
};

/**
 * Refuses the abort of a job whose form turns it off (abortable: false), for anyone but an admin.
 * The steps of a multistep and the nodes of a workflow carry the form they were launched from, so
 * they follow it too ; an execution environment's build comes from no form.
 *
 * Args:
 *   user (object): the caller.
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<void>: once it is checked.
 *
 * Raises:
 *   AccessDeniedError: the form turns it off.
 *   Error: the forms cannot be read (nothing says the abort is allowed).
 */
async function assertAbortable(user, id) {
  if (abortsAnyJob(user)) return;
  const rows = await mysql.do("SELECT form, job_type FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  const job = rows?.[0];
  if (!job?.form || job.job_type === "build") return;
  if ((await Job.unabortableForms()).has(job.form)) {
    throw new Errors.AccessDeniedError(`Form '${job.form}' does not allow aborting its jobs, only an admin can`);
  }
}

/**
 * Marks the jobs under way this user may not abort because their form turns it off (abortable :
 * false), so the jobs list and the job page offer no Abort the server would refuse. Nothing is
 * marked for an admin, who aborts them all the same.
 *
 * Args:
 *   user (object): the caller.
 *   rows (object[]): the jobs.
 *
 * Returns:
 *   Promise<object[]>: the same rows.
 */
Job.markAbortable = async function (user, rows) {
  if (abortsAnyJob(user)) return rows;
  const underWay = (rows || []).filter((r) => ["running", "paused", "approve"].includes(r.status) && r.job_type !== "build");
  if (!underWay.length) return rows;
  try {
    const off = await Job.unabortableForms();
    for (const r of underWay) if (off.has(r.form)) r.abortable = false;
  } catch (err) {
    // nothing marked then : the abort still answers for itself
    logger.debug(`The forms whose jobs may not be aborted could not be read: ${err.message}`);
  }
  return rows;
};

// ─── pause and resume ─────────────────────────────────────────────────────────
//
// A pause means "do not start the next step" : the running one finishes, never stopped half way
// (no SIGSTOP : ssh and remote commands would time out underneath). A workflow job pauses after
// its running nodes, before its next one (models/workflowRun.js) ; a playbook on an RTE before its
// next task (the af_events callback plugin holds it there, the process alive). A template job of
// AWX, AAP, Ascender, Semaphore, Rundeck or Jenkins has no pause : Abort only. A multistep neither
// (deprecated, removed in 8.0.0).
//
//   running --pause asked--> running, pause_requested --its step ended--> paused
//   paused --resume--> running ; paused --abort--> aborted
//
// A paused job is not ended : no end notification, and the sweeps of jobs nobody follows leave it
// (they match status 'running'). The pause time limit (JOB_PAUSE_MAX_HOURS, the Paused jobs
// system task) aborts a job paused too long.

// the jobs that can pause : a workflow job of its own (a nested one runs as its parent's node, which
// waits on it), and a playbook on an RTE (the app's own runner)
const PAUSABLE_SQL = "((job_type='workflow' AND parent_id IS NULL) OR (job_type='ansible' AND runner_kind='rte'))";

/**
 * Whether a job can be paused, by its type : a workflow job of its own, or a playbook on an RTE.
 *
 * Args:
 *   job (object): { job_type, parent_id, runner_kind }.
 *
 * Returns:
 *   boolean: true when it can.
 */
export function pausable(job) {
  if (job?.job_type === "workflow") return !job.parent_id;
  return job?.job_type === "ansible" && job?.runner_kind === "rte";
}

/**
 * Whether a pause was asked of a job and not answered yet : its loop (a workflow) reads it before
 * it starts the next node.
 *
 * Args:
 *   id (number): the job.
 *
 * Returns:
 *   Promise<boolean>: true when a pause is asked.
 */
Job.isPauseRequested = async function (id) {
  const res = await mysql.do("SELECT pause_requested FROM AnsibleForms.`jobs` WHERE id=?;", [id]);
  return !!Number(res?.[0]?.pause_requested);
};

/**
 * Tells a job's runner that its pause is wanted or no longer wanted : an RTE holds the playbook
 * before its next task, or lets it go on. Only an RTE has a pause ; a socket-mode one hears it from
 * the node holding its socket (within seconds from any other node), a database-mode one reads it
 * from the database.
 *
 * Args:
 *   id (number): the job.
 *   paused (boolean): true to hold it, false to let it go on.
 *   by (string): who asked the pause, or resumes it (the plugin's line says it).
 *
 * Returns:
 *   Promise<void>
 */
async function pauseOnRunner(id, paused, by = "") {
  const rows = await mysql.do("SELECT runner, job_type FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  if (!rows?.[0]?.runner || rows[0].job_type !== "ansible") return;
  const row = await Runner.findByName(rows[0].runner);
  if (!row) return;
  const impl = getRunner(row.type);
  if (impl.pause) await impl.pause({ jobId: id, runner: row, paused, by });
}

/**
 * Asks a running workflow or playbook job to pause after its current step : a workflow after the
 * nodes running now, a playbook after the task running now. The job runs on until then, and says
 * "Paused after ..." once it stopped there. Same rights as Abort : the owner, an admin, or a role
 * with manageAllJobs.
 *
 * Args:
 *   user (object): the caller.
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<object>: { id }.
 *
 * Raises:
 *   NotFoundError, AccessDeniedError: as Abort.
 *   ConflictError: the job cannot pause (its type), is not running, or a pause or an abort is
 *     asked already.
 */
Job.pause = async function (user, id) {
  logger.notice(`Pausing job ${id}`);
  await assertManages(user, id);
  const rows = await mysql.do(
    "SELECT status, job_type, parent_id, runner_kind, pause_requested, abort_requested FROM AnsibleForms.`jobs` WHERE id=?",
    [id]
  );
  const job = rows?.[0] || {};
  // step 1 : what can pause, and when
  if (!pausable(job)) throw new Errors.ConflictError(`Job ${id} cannot pause: only a workflow job or a playbook on an AnsibleForms runner can`);
  if (job.status !== "running") throw new Errors.ConflictError(`Job ${id} is not running (status=${job.status})`);
  if (Number(job.abort_requested)) throw new Errors.ConflictError("Abort already requested for this job");
  if (Number(job.pause_requested)) throw new Errors.ConflictError("Pause already requested for this job");
  // step 2 : asked, in one statement that matches a running job only
  const res = await mysql.do(
    `UPDATE AnsibleForms.\`jobs\` SET pause_requested=1, paused_by=? WHERE id=? AND status='running' AND COALESCE(pause_requested,0)=0 AND COALESCE(abort_requested,0)=0 AND ${PAUSABLE_SQL}`,
    [user.username, id]
  );
  if ((res?.affectedRows || 0) !== 1) throw new Errors.ConflictError(`Job ${id} is no longer running`);
  // step 3 : a playbook's runner told at once (a workflow's loop reads the flag itself). No line
  // here : the job's output is the run's to write, in its own order (the workflow's loop says it
  // pauses, the RTE's plugin says after which task)
  await pauseOnRunner(id, true, user.username).catch((e) => logger.debug(`[Job ${id}] the pause did not reach the runner: ${e.message}`));
  return { id };
};

/**
 * Whether a playbook's pause is wanted now : asked and not reached yet, or reached and not
 * resumed. Its RTE holds the playbook before its next task while it is (a database-mode RTE polls
 * this ; the hub sends the socket-mode ones a message).
 *
 * Args:
 *   id (number): the job.
 *
 * Returns:
 *   Promise<object>: { paused, by } : by, who asked it.
 */
Job.pauseWanted = async function (id) {
  const rows = await mysql.do("SELECT status, pause_requested, paused_by FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  const row = rows?.[0];
  if (!row) return { paused: false, by: "" };
  return { paused: row.status === "paused" || (row.status === "running" && !!Number(row.pause_requested)), by: row.paused_by || "" };
};

/**
 * A playbook's RTE says it holds before its next task : the job is paused (running -> paused),
 * when the pause is still asked - one taken back meanwhile leaves it running (the RTE was told).
 *
 * Args:
 *   id (number): the job.
 *
 * Returns:
 *   Promise<boolean>: true when it moved to paused.
 */
Job.markPaused = async function (id) {
  const res = await mysql.do(
    "UPDATE AnsibleForms.`jobs` SET status='paused', pause_requested=0, paused_at=? WHERE id=? AND status='running' AND pause_requested=1 AND COALESCE(abort_requested,0)=0",
    [getTimestamp(), id]
  );
  const moved = (res?.affectedRows || 0) > 0;
  if (moved) await markJob(id, "paused");
  return moved;
};

/**
 * Adds the time a paused job has been paused so far to its paused_seconds : called as it runs
 * again, so its duration counts only the time it ran (a job ended while paused keeps its
 * paused_at, which the duration stops at).
 *
 * Args:
 *   id (number): the job.
 *
 * Returns:
 *   Promise<void>: once written.
 */
Job.countPausedTime = async function (id) {
  await mysql.do(
    "UPDATE AnsibleForms.`jobs` SET paused_seconds=COALESCE(paused_seconds,0)+GREATEST(0,TIMESTAMPDIFF(SECOND,paused_at,UTC_TIMESTAMP())) WHERE id=? AND status='paused' AND paused_at IS NOT NULL",
    [id]
  );
};

/**
 * A playbook's RTE says it goes on with its next task : the job runs again (paused -> running),
 * when a resume did not move it already.
 *
 * Args:
 *   id (number): the job.
 *
 * Returns:
 *   Promise<boolean>: true when it moved to running here.
 */
Job.markResumed = async function (id) {
  // the time it was paused, left out of its duration (the jobs page counts it from paused_seconds)
  await Job.countPausedTime(id);
  const res = await mysql.do("UPDATE AnsibleForms.`jobs` SET status='running', paused_at=NULL WHERE id=? AND status='paused'", [id]);
  const moved = (res?.affectedRows || 0) > 0;
  if (moved) await markJob(id, "running");
  return moved;
};

/**
 * Stops a workflow job's run where it is : status paused, with what its run needs to go on later
 * on any node (models/workflowRun.js), and the line "Paused by <user>" in its output.
 * Called by the workflow's own loop once nothing of it runs any more.
 *
 * Args:
 *   id (number): the workflow job.
 *   state (object): { user, formObj } : who launched it and what of its form the run reads.
 *
 * Returns:
 *   Promise<boolean>: true when it paused ; false when it was no longer running (aborted,
 *     abandoned, ended) or the pause was taken back meanwhile.
 */
Job.pauseWorkflow = async function (id, { state = {} } = {}) {
  const rows = await mysql.do("SELECT paused_by FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  const by = rows?.[0]?.paused_by || "";
  const res = await mysql.do(
    "UPDATE AnsibleForms.`jobs` SET status='paused', pause_requested=0, paused_at=?, pause_state=? WHERE id=? AND status='running' AND pause_requested=1 AND COALESCE(abort_requested,0)=0",
    [getTimestamp(), JSON.stringify(state), id]
  );
  if ((res?.affectedRows || 0) !== 1) return false;
  await markJob(id, "paused");
  // who paused it, as Resumed by says who resumed it
  await Job.printJobOutput(`changed: [Paused${by ? ` by ${by}` : ""}]`, "stdout", id, (await Job.lastOrder(id)) + 1);
  return true;
};

/**
 * Ends a paused job that is aborted when nothing runs it any more : a workflow job (its loop
 * stopped when it paused), or a playbook whose process is gone (no RTE holds it, jobs.host NULL).
 * A playbook held by its RTE ends when the RTE stopped it, as a running one.
 *
 * Args:
 *   id (number): the job.
 *   user (object|null): who aborted it (null : the pause time limit).
 *   reason (string): the job's last line.
 *
 * Returns:
 *   Promise<boolean>: true when it ended here.
 */
async function endPausedAbort(id, user, reason = "") {
  const rows = await mysql.do("SELECT status, job_type, host, awx_workflow FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  const job = rows?.[0];
  if (!job || job.status !== "paused") return false;
  if (job.job_type === "ansible" && job.host) return false;
  // a workflow's graph : what never ran, never will
  if (job.job_type === "workflow" && job.awx_workflow) {
    await Job.update({ awx_workflow: canceledGraph(job.awx_workflow) }, id);
  }
  const what = job.job_type === "workflow" ? "workflow" : "playbook";
  const message = reason || `[ERROR]: ${what} aborted while paused${user?.username ? ` by ${user.username}` : ""}`;
  await Job.endJobStatus(id, (await Job.lastOrder(id)) + 1, "stderr", "aborted", message);
  return true;
}

/**
 * Why a paused playbook cannot go on, if it cannot : its process is gone (no RTE holds it) and it
 * is not resumable (it started before 7.10.0), kept no checkpoint, or stopped where nothing can be restored
 * (a pending handler, a dynamic include before it ...). The job page then offers Abort only.
 *
 * Args:
 *   job (object): { status, job_type, host, resumable, id }.
 *
 * Returns:
 *   Promise<string|null>: the reason, null when it can resume (or is no paused playbook).
 */
Job.resumeRefusal = async function (job) {
  if (job?.status !== "paused" || job.job_type !== "ansible" || job.host) return null;
  if (!Number(job.resumable)) return "its runner no longer runs it, and it kept no checkpoint (it started before 7.10.0)";
  return resumeRefusal(await checkpointProgress(job.id));
};

/**
 * Why a paused job cannot go on, by its id (the job page hides Resume then, Abort is left).
 *
 * Args:
 *   id (number): the job.
 *
 * Returns:
 *   Promise<string|null>: the reason, null when it can resume.
 */
Job.pausedRefusal = async function (id) {
  const rows = await mysql.do("SELECT id, status, job_type, host, resumable FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  return rows?.[0] ? Job.resumeRefusal(rows[0]) : null;
};

/**
 * Resumes a resumable playbook whose process is gone (its RTE restarted) : running again, its
 * runner runs it once more from its first unfinished task, with the facts and the variables its
 * checkpoints kept (runners/rteHub.js runMessage), followed by this node.
 *
 * Args:
 *   user (object): who resumes it.
 *   job (object): the job's row.
 *
 * Returns:
 *   Promise<object>: { id }.
 *
 * Raises:
 *   ConflictError: it cannot resume (Job.resumeRefusal says why).
 */
async function resumeFromCheckpoints(user, job) {
  const id = job.id;
  const refused = await Job.resumeRefusal(job);
  if (refused) throw new Errors.ConflictError(`Job ${id} cannot resume: ${refused}. Abort it`);
  const progress = await checkpointProgress(id);
  // the time it was paused, left out of its duration (the jobs page counts it from paused_seconds)
  await Job.countPausedTime(id);
  const moved = await Job.transitionStatus(id, ["paused"], { status: "running", tracker: nodeId, paused_at: null, pause_requested: 0, paused_by: null });
  if (!moved) throw new Errors.ConflictError(`Job ${id} is no longer paused`);
  await markJob(id, "queued");
  // its process is gone : nothing else writes its output now
  await Job.printJobOutput(
    `changed: [Resumed by ${user.username}: the playbook starts again at ${progress?.next ? `task ${progress.next}` : "its start"}]`,
    "stdout",
    id,
    (await Job.lastOrder(id)) + 1
  );
  // its runner takes it again : this node at once when it holds the runner's socket, another
  // within seconds (runners/rteHub.js dispatch)
  const rows = await mysql.do("SELECT runner FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  const row = rows?.[0]?.runner ? await Runner.findByName(rows[0].runner) : null;
  if (row && SOCKET_MODES.includes(row.rte_mode)) {
    const { kick } = await import("../runners/rteHub.js");
    kick(id, row);
  }
  return { id };
}

/**
 * Aborts the jobs paused longer than the pause time limit (JOB_PAUSE_MAX_HOURS, the Paused jobs
 * system task) : a workflow job, or a playbook whose process is gone, ends at once ; a playbook its
 * RTE holds ends once the RTE stopped it, as any abort.
 *
 * Args:
 *   hours (number): the limit, in hours (above 0).
 *
 * Returns:
 *   Promise<number>: the jobs aborted.
 */
// the checkpoints of the jobs no longer under way (lib/jobCheckpoints.js), for the Paused jobs task
Job.removeEndedCheckpoints = () => removeEndedCheckpoints();

Job.abortPausedTooLong = async function (hours) {
  const rows = await mysql.do(
    "SELECT id FROM AnsibleForms.`jobs` WHERE status='paused' AND paused_at IS NOT NULL AND paused_at < (UTC_TIMESTAMP() - INTERVAL ? HOUR)",
    [Number(hours)]
  );
  let aborted = 0;
  for (const { id } of rows || []) {
    const res = await Job.requestAbort(id);
    if (res?.changedRows !== 1) continue;
    await endPausedAbort(id, null, `[ERROR]: aborted after ${hours} hours paused (JOB_PAUSE_MAX_HOURS)`);
    aborted++;
  }
  return aborted;
};

/**
 * Resumes a paused job : a workflow runs on from its next node(s), on this node (it follows it
 * from now on) ; a playbook goes on with its next task. A pause asked of a job that is still
 * running (not reached yet) is taken back. Same rights as Abort.
 *
 * Args:
 *   user (object): the caller.
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<object>: { id, withdrawn } : withdrawn when a pause not reached yet was taken back.
 *
 * Raises:
 *   NotFoundError, AccessDeniedError: as Abort.
 *   ConflictError: the job is not paused, or cannot go on (said why : only Abort is left).
 */
Job.resume = async function (user, id) {
  logger.notice(`Resuming job ${id}`);
  await assertManages(user, id);
  const rows = await mysql.do(
    "SELECT id, form, status, job_type, parent_id, runner, runner_kind, host, resumable, extravars, credentials, pause_requested, pause_state, workflow_hash FROM AnsibleForms.`jobs` WHERE id=?",
    [id]
  );
  const job = rows?.[0];
  if (!job) throw new Errors.NotFoundError(`Job ${id} does not exist`);
  // a pause asked and not reached yet : taken back, the job runs on
  if (job.status === "running" && Number(job.pause_requested)) {
    const res = await mysql.do("UPDATE AnsibleForms.`jobs` SET pause_requested=0, paused_by=NULL WHERE id=? AND status='running' AND pause_requested=1", [id]);
    if ((res?.affectedRows || 0) === 1) {
      await pauseOnRunner(id, false, user.username).catch(() => {});
      return { id, withdrawn: true };
    }
  }
  if (job.status !== "paused") throw new Errors.ConflictError(`Job ${id} is not paused (status=${job.status})`);
  if (job.job_type === "workflow") return resumeWorkflow(user, job);
  if (job.job_type === "ansible") return resumePlaybook(user, job);
  throw new Errors.ConflictError(`Job ${id} cannot resume: abort it`);
};

/**
 * Resumes a paused workflow job : its run starts again on this node (the tracker from now on),
 * from the nodes kept as they ended (workflow_node_runs), with who launched it and its form as
 * they were when it paused - while the workflow is the one it ran.
 *
 * Args:
 *   user (object): who resumes it.
 *   job (object): the job's row.
 *
 * Returns:
 *   Promise<object>: { id }.
 *
 * Raises:
 *   ConflictError: no state to resume from, or the workflow changed since.
 */
async function resumeWorkflow(user, job) {
  const id = job.id;
  const state = safeParse(job.pause_state, null, `job.pause_state id=${id}`);
  if (!state?.formObj?.workflow) throw new Errors.ConflictError(`Job ${id} kept nothing to resume from: abort it`);
  // step 1 : the workflow it ran, unchanged
  let found;
  try {
    found = await findWorkflow(state.formObj.workflow);
  } catch (e) {
    throw new Errors.ConflictError(`Job ${id} cannot resume: ${e.message}`);
  }
  if (job.workflow_hash && workflowHash(found.workflow) !== job.workflow_hash) {
    throw new Errors.ConflictError(`Job ${id} cannot resume: its workflow changed since it paused. Abort it and launch it again`);
  }
  // step 2 : running again, followed by this node
  // the time it was paused, left out of its duration (the jobs page counts it from paused_seconds)
  await Job.countPausedTime(id);
  const moved = await Job.transitionStatus(id, ["paused"], { status: "running", tracker: nodeId, paused_at: null, pause_requested: 0, paused_by: null });
  if (!moved) throw new Errors.ConflictError(`Job ${id} is no longer paused`);
  await Job.printJobOutput(`changed: [Resumed by ${user.username}]`, "stdout", id, (await Job.lastOrder(id)) + 1);
  // step 3 : its run, in the background, from its next node(s)
  const extravars = safeParse(job.extravars, {}, `job.extravars id=${id}`);
  const credentials = safeParse(job.credentials, {}, `job.credentials id=${id}`);
  runWorkflow({ Job, form: job.form, formObj: state.formObj, user: state.user || user, extravars, credentials, jobid: id, resume: true })
    .catch((err) => failJobOnError(id, err, "Resumed workflow job"));
  return { id };
}

/**
 * Resumes a paused playbook : its RTE lets it go on with its next task (its process lives).
 *
 * Args:
 *   user (object): who resumes it.
 *   job (object): the job's row.
 *
 * Returns:
 *   Promise<object>: { id }.
 *
 * Raises:
 *   ConflictError: no runner holds its process any more.
 */
async function resumePlaybook(user, job) {
  const id = job.id;
  if (!job.host) return resumeFromCheckpoints(user, job);
  // the time it was paused, left out of its duration (the jobs page counts it from paused_seconds)
  await Job.countPausedTime(id);
  const moved = await Job.transitionStatus(id, ["paused"], { status: "running", paused_at: null, pause_requested: 0, paused_by: null });
  if (!moved) throw new Errors.ConflictError(`Job ${id} is no longer paused`);
  // the RTE's plugin says it goes on, in the playbook's output
  await pauseOnRunner(id, false, user.username).catch((e) => logger.debug(`[Job ${id}] the resume did not reach the runner: ${e.message}`));
  return { id };
}

/**
 * Flags one running job for abort and asks its runner to cancel it right away (an RTE stops
 * the playbook, AWX cancels its job). The flag is what actually counts : the runner polls it
 * and stops the job itself if the direct cancel did not reach it.
 * No access check here - callers do that (Job.abort, and the multistep runner for its
 * own steps).
 *
 * @param {number|string} id The job to abort.
 * @returns {Promise<object>} The result of the flag update ; changedRows is 1 when the
 *   job was running and is now flagged, 0 when it was not running (or already flagged).
 */
Job.requestAbort = async function (id) {
  // Set the abort_requested flag first (database as source of truth)
  const res = await mysql.do(
    // a workflow job waiting for an approval node is still under way : its run ends it
    // and a paused job : its process lives on (a playbook) or its run ends it (Job.abort)
    "UPDATE AnsibleForms.`jobs` set abort_requested=1 WHERE id=? AND (status IN ('running','paused') OR (status='approve' AND job_type='workflow'))",
    [id]
  );
  
  if (res.changedRows == 1) {
    // The runner running the job sees the flag within seconds and stops it ; a direct
    // cancel on the runner (an RTE, AWX) stops it at once.
    cancelOnRunner(id).catch((e) => logger.debug(`[Job ${id}] cancel on the runner failed: ${e.message}`));
  }
  return res;
};
// the runner a job was handed to, from jobs.runner (set by the orchestrator)
async function cancelOnRunner(id) {
  const rows = await mysql.do("SELECT runner FROM AnsibleForms.`jobs` WHERE id=?", [id]);
  const name = rows?.[0]?.runner;
  if (!name) return;
  const row = await Runner.findByName(name);
  if (!row) return;
  const impl = getRunner(row.type);
  if (impl.cancel) await impl.cancel({ jobId: id, runner: row });
}
/**
 * Replaces the stdout a tracker stored while a job ran with the job's final, complete stdout.
 *
 * The final stdout is written first, at the order of the first tracked row, and only then
 * are the chunks it replaces deleted, so the job never shows an empty log in between. Only
 * stdout rows are replaced : the error lines written meanwhile (an abort request, a notice)
 * stay.
 *
 * Args:
 *   jobId (number): the job.
 *   fromOrder (number): the order of the first row the tracker could have written.
 *   output (string): the final stdout.
 *
 * Returns:
 *   Promise<void>: settles once the stdout is replaced.
 */
Job.replaceTrackedOutput = async function (jobId, fromOrder, output) {
  if (!output) return;
  output = maskOutput(jobId, output);
  const res = await mysql.do("INSERT INTO AnsibleForms.`job_output` set ?;", [
    { output, output_type: "stdout", job_id: jobId, order: fromOrder },
  ]);
  await mysql.do(
    "DELETE FROM AnsibleForms.`job_output` WHERE job_id=? AND output_type='stdout' AND `order`>=? AND id<>?",
    [jobId, fromOrder, res.insertId]
  );
};
Job.deleteOutput = async function (record) {
  // delete last output
  await mysql.do(
    "DELETE FROM AnsibleForms.`job_output` WHERE job_id=? ORDER BY `order` DESC LIMIT 1",
    [record.job_id]
  );
};
Job.createOutput = async function (record) {
  // logger.debug(`Creating job output`)
  if (record.output) {
    // the secrets the runner registered for this job never reach the table
    record = { ...record, output: maskOutput(record.job_id, record.output) };
    // insert output and return status in 1 go
    await Job.checkExists(record.job_id);
    await mysql.do(
      "INSERT INTO AnsibleForms.`job_output` set ?;",
      [record]
    );
  }
  return await Job.isAbortRequested(record.job_id);
};
/**
 * Stores an output row of a socket-mode RTE once : a row the app stored already (the same job
 * and order, resent after a reconnect) is skipped, so each line is stored exactly once. Masked as
 * every output.
 *
 * Args:
 *   record (object): { output, output_type, job_id, order }.
 *
 * Returns:
 *   Promise<boolean>: true when stored, false when it was there already (or empty).
 */
Job.createOutputOnce = async function (record) {
  if (!record?.output) return false;
  const res = await mysql.do(
    "INSERT INTO AnsibleForms.`job_output` (output, output_type, job_id, `order`) " +
      "SELECT ?, ?, ?, ? FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM AnsibleForms.`job_output` WHERE job_id=? AND `order`=?)",
    [maskOutput(record.job_id, record.output), record.output_type, record.job_id, record.order, record.job_id, record.order]
  );
  return (res?.affectedRows || 0) > 0;
};
Job.delete = async function (user, id) {
  logger.notice(`Deleting job ${id}`);
  // a role option : on unless a role turns it off (allowJobDeletion), then no job is deleted by
  // this user, theirs included - the job history stays whole
  if (user?.options?.allowJobDeletion === false) {
    throw new Errors.AccessDeniedError(`You may not delete jobs`);
  }

  var query;
  var params;
  await Job.checkExists(id);
  // every user's job : an admin, or manageAllJobs ; seeing them (showAllJobLogs) is not deleting them
  if (managesAllJobs(user)) {
    query =
      "SELECT j.*,sj.subjobs,j2.no_of_records,o.counter FROM AnsibleForms.jobs j LEFT JOIN (SELECT parent_id,GROUP_CONCAT(id separator ',') subjobs FROM AnsibleForms.jobs GROUP BY parent_id) sj ON sj.parent_id=j.id,(SELECT COUNT(id) no_of_records FROM AnsibleForms.jobs)j2,(SELECT max(`order`)+1 counter FROM AnsibleForms.job_output WHERE job_output.job_id=?)o WHERE j.id=?;";
    params = [id, id];
  } else {
    // Owner only. This query was copied from Job.findById, which also lets a non-owner
    // see every job waiting for approval (`OR j.status='approve'`) so an approver can open
    // and approve it. Reading is not deleting : with that clause any signed-in user could
    // delete another user's pending job - and with it the approval that was mailed out -
    // through the API ; only the button was hidden in the UI. Approving and rejecting
    // check the approval roles themselves, so nothing an approver needs goes through here.
    query =
      "SELECT j.*,sj.subjobs,j2.no_of_records,o.counter FROM AnsibleForms.jobs j LEFT JOIN (SELECT parent_id,GROUP_CONCAT(id separator ',') subjobs FROM AnsibleForms.jobs GROUP BY parent_id) sj ON sj.parent_id=j.id,(SELECT COUNT(id) no_of_records FROM AnsibleForms.jobs WHERE user=? AND user_type=?)j2,(SELECT max(`order`)+1 counter FROM AnsibleForms.job_output WHERE job_output.job_id=?)o WHERE j.id=? AND j.user=? AND j.user_type=?;";
    params = [user.username, user.type, id, id, user.username, user.type];
  }
  // get normal data
  var res = await mysql.do(query, params, true);
  if (res.length != 1) {
    throw new Errors.AccessDeniedError(`You do not have access to job ${id}`);
  }
  // the last good build of an execution environment holds the image its jobs run in : not deleted
  // (imported here : lib/eeBuilds.js imports this model)
  const { assertBuildNotNeeded } = await import("../lib/eeBuilds.js");
  await assertBuildNotNeeded(res[0]);
  // Send delete notification BEFORE deleting the job
  await Job.sendEventNotification(id, 'delete', user);
  const result = await mysql.do(
    "DELETE FROM AnsibleForms.`jobs` WHERE id = ? OR parent_id = ?",
    [id, id]
  );
  // the messages that asked for its approval say it is gone, then go with it ; not awaited, so a
  // slow channel never delays the delete (the votes stay : they are the trail, models/approvalVote)
  ApprovalMessage.changed(id, { deleted: true })
    .then(() => ApprovalMessage.removeFor([id]))
    .catch((err) => logger.warning(`Job ${id}: its approval messages could not be removed: ${err.message || err}`));
  return result;
};
// Retention. `job_output.job_id` is ON DELETE CASCADE, so output rows follow their
// job automatically - but `parent_id` has NO foreign key, so a multistep parent has
// to take its children with it explicitly or they are orphaned (the same reason
// Job.delete above matches `id = ? OR parent_id = ?`).
//
// Only FINISHED jobs are eligible : `end IS NOT NULL` plus an explicit exclusion of
// 'running', so a long-running or awaiting-approval job is never removed however old
// it is. Parents are selected first and deleted with their children, which also means
// a child is never deleted out from under a parent that is still running.
//
// The last good build of each execution environment stays, whatever its age : its job holds
// the image the environment's jobs run in (lib/eeBuilds.js lastGoodBuildIds).
//
// Deleted in batches : the first run on an instance that has never pruned could
// otherwise lock the table for minutes.
// The statuses a job can never leave. WHITELISTED on purpose : blacklisting 'running'
// looked equivalent and was not, because all four approval paths write status 'approve'
// TOGETHER WITH an `end` timestamp (see the Job.update calls around the approval
// handling). A job awaiting approval therefore looks finished, and pruning it destroys
// un-executed work plus the approval link that was mailed out - not history.
// 'abandoned' has no `end` at all (Job.abandon only sets the status), so age is measured
// on COALESCE(end, start) or those rows would never be prunable.
// 'warning' belongs here : Multistep.launch writes it as a FINAL status when a step failed
// with continue:true. Leaving it out meant the retention sweep never selected those parents,
// and because children are only removed via `OR parent_id IN (?)`, every step row and all
// their job_output survived too - for exactly the jobs that tend to be the largest.
const TERMINAL_STATUS = ['success', 'failed', 'aborted', 'rejected', 'abandoned', 'warning'];

Job.removeOlderThan = async function (days, batchSize = 500) {
  const keep = parseInt(days, 10);
  // 0 / absent / negative means keep for ever - never turn that into a delete
  if (!keep || keep < 1) return 0;
  // read once, before anything goes (imported here : lib/eeBuilds.js imports this model)
  const { lastGoodBuildIds } = await import("../lib/eeBuilds.js");
  const builds = await lastGoodBuildIds();
  var removed = 0;
  for (;;) {
    const candidates = await mysql.do(
      "SELECT id FROM AnsibleForms.`jobs` " +
      "WHERE parent_id IS NULL AND status IN (?) " +
      "AND COALESCE(`end`, `start`) < (NOW() - INTERVAL ? DAY) " +
      (builds.length ? "AND id NOT IN (?) " : "") + "LIMIT ?",
      [TERMINAL_STATUS, keep, ...(builds.length ? [builds] : []), batchSize]
    );
    if (candidates.length === 0) break;
    const ids = candidates.map((r) => r.id);
    const res = await mysql.do(
      "DELETE FROM AnsibleForms.`jobs` WHERE id IN (?) OR parent_id IN (?)",
      [ids, ids]
    );
    removed += res?.affectedRows || 0;
    // their approval messages go with them (long said decided : an ended job no longer waits)
    await ApprovalMessage.removeFor(ids).catch((err) => logger.warning(`The approval messages of removed jobs could not be removed: ${err.message || err}`));
    // a batch that deleted nothing would loop for ever
    if (!res?.affectedRows) break;
  }
  return removed;
};
Job.checkExists = async function (id) {
  const res = await mysql.do(
    "SELECT id FROM AnsibleForms.`jobs` WHERE id = ?",
    [id]
  );
  if (res.length == 1) {
    return;
  } else {
    throw new Errors.NotFoundError(`Job ${id} not found`);
  }
};
/**
 * The SQL condition that lets an approver read a job someone else launched : it waits for an
 * approval (status approve) and the user is an approver of the stage it waits on (one of its
 * roles, groups or users) - the rule
 * Job.findApprovals counts with, and Job.approve and Job.reject check. A job waiting for an
 * approval used to be readable by every signed-in user, its extra vars and output included.
 *
 * Args:
 *   user (object): the caller (its roles).
 *   alias (string): the jobs table's alias with its dot ('j.'), or '' for none.
 *
 * Returns:
 *   {sql: string, params: string[]}: the condition, and the values of its placeholders ; a
 *     condition that is never true for a user without roles.
 */
async function approverCondition(user, alias = "") {
  // its roles, its groups or itself among the approvers of the stage the job waits on
  // (lib/approvalStages.js : at the approval's top for one stage, in its current for several),
  // or those of a user it stands in for today (models/approvalDelegation.model.js)
  return approverSql(user, alias, await ApprovalDelegation.delegatorsOf(user));
}

/**
 * The condition the jobs a user may read meet : every job for who sees them all, else their own
 * and those waiting for an approval they may give (Job.assertReadable's rule, for a list).
 *
 * Args:
 *   user (object): the caller.
 *   alias (string): the jobs table's alias with its dot ('j.'), or '' for none.
 *
 * Returns:
 *   Promise<{sql: string, params: any[], all: boolean}>: the condition, the values of its
 *     placeholders, and whether it is every job.
 */
export async function visibleJobs(user, alias = "") {
  if (seesAllJobs(user)) return { sql: "1=1", params: [], all: true };
  const approver = await approverCondition(user, alias);
  return {
    sql: `((${alias}user=? AND ${alias}user_type=?) OR ${approver.sql})`,
    params: [user?.username || "", user?.type || "", ...approver.params],
    all: false,
  };
}

/**
 * Who a vote on a job counts for : the voter, when the stage running names them (or they are an
 * admin), else a user they stand in for today whom it names (models/approvalDelegation.model.js) -
 * never the job's launcher (unless the approval allows approving one's own job), never someone
 * already voted for. Several : the one asked for, else the first by name.
 *
 * Args:
 *   user (object): the voter.
 *   job (object): the job (user, user_type).
 *   approval (object): its approval, as the job keeps it.
 *   stage (object): the stage running (currentOf).
 *   onBehalfOf (string|null): the user the voter asks to vote for (type/username), optional.
 *
 * Returns:
 *   Promise<{ ref: string, through: string|null }|null>: the user voted for (type/username) and
 *     the group or role the delegation reached the voter through (null for one by name) ; null
 *     for a vote of the voter's own.
 *
 * Raises:
 *   Errors.AccessDeniedError: the stage names neither the voter nor anyone they stand in for.
 */
async function voterFor(user, job, approval, stage, onBehalfOf = null) {
  const wanted = onBehalfOf ? userRef(onBehalfOf) : "";
  if (!wanted && mayApprove(user, stage)) return null;
  const launcher = refOf({ type: job.user_type || "local", username: job.user });
  const named = (await ApprovalDelegation.delegatorsOf(user))
    .filter((d) => isNamedApprover(d, stage))
    .filter((d) => approval?.allowSelf === true || refOf(d) !== launcher)
    .map((d) => ({ ref: refOf(d), through: d.via || null }))
    .sort((a, b) => a.ref.localeCompare(b.ref));
  if (wanted) {
    const found = named.find((n) => n.ref === wanted);
    if (found) return found;
    throw new Errors.AccessDeniedError(`${user.username} does not stand in for ${wanted} on job ${job.id}`);
  }
  for (const n of named) {
    if (!(await ApprovalVote.votedFor(job.id, stage?.round, n.ref))) return n;
  }
  if (named.length) return named[0];
  throw new Errors.AccessDeniedError(`Vote denied for user ${user.username}`);
}

/**
 * What a user may decide on a job waiting for approval, as Job.approve and Job.reject will judge
 * it : the job's page offers Approve and Reject by it (a link of a notification opens it there,
 * lib/approvalLinks.js). The stage running decides : its roles, groups and users, a delegation,
 * and the four-eyes rule on one's own job ; a vote given already is said by the votes.
 *
 * Args:
 *   user (object): the user, as req.user.user.
 *   job (object): the job, as Job.findById reads it (status, approval, user, user_type).
 *
 * Returns:
 *   Promise<object>: { approve, reject } ; both false for a job that does not wait.
 */
Job.decisionsFor = async function (user, job) {
  const none = { approve: false, reject: false };
  if (job?.status !== "approve") return none;
  const approval = typeof job.approval === "string" ? safeParse(job.approval, null, `job.approval id=${job.id}`) : job.approval;
  if (!approval || typeof approval !== "object") return { approve: true, reject: true };
  const stage = currentOf(approval);
  const allowed = (a) => voterFor(user, job, a, stage).then(() => true, () => false);
  const reject = await allowed({ ...approval, allowSelf: true });
  let approve = await allowed(approval);
  const ownJob = job.user === user?.username && (job.user_type || "local") === (user?.type || "local");
  if (approve && ownJob && approval.allowSelf !== true && !user?.roles?.includes("admin")) approve = false;
  return { approve, reject };
};
/**
 * Refuses a vote for someone already voted for in the round : the voter themselves (by a
 * delegate of theirs), or the user they stand in for (by that user, or another delegate).
 *
 * Args:
 *   job (object): the job.
 *   stage (object): the stage running.
 *   person (string): who the vote counts for (type/username).
 *
 * Raises:
 *   Errors.ConflictError: someone voted for them already (code ALREADY_VOTED).
 */
async function assertNotVotedFor(job, stage, person) {
  const before = await ApprovalVote.votedFor(job.id, stage?.round, person);
  if (!before) return;
  const by = `${before.user_type}/${before.user}`;
  throw Object.assign(new Errors.ConflictError(by === person ? `${person} already voted on job ${job.id}` : `${by} already voted for ${person} on job ${job.id}`), { code: "ALREADY_VOTED" });
}
/**
 * Checks that a user may read a job, without reading it : the same rule as Job.findById (who
 * sees every job, the job's owner, or an approver while it waits for their approval), for the
 * endpoints that only need the answer (its events). findById reads the whole output for it.
 *
 * Args:
 *   user (object): the caller.
 *   id (number|string): the job.
 *
 * Returns:
 *   Promise<void>: settles when the user may read it.
 *
 * Raises:
 *   Errors.NotFoundError: no such job.
 *   Errors.AccessDeniedError: the user may not read it.
 */
Job.assertReadable = async function (user, id) {
  await Job.checkExists(id);
  if (seesAllJobs(user)) return;
  if (!user?.username) throw new Errors.AccessDeniedError(`You do not have access to job ${id}`);
  // the owner, or an approver of the job's approval while it waits for it
  const approver = await approverCondition(user);
  const res = await mysql.do(
    "SELECT id FROM AnsibleForms.`jobs` WHERE id=? AND ((user=? AND user_type=?) OR " + approver.sql + ")",
    [id, user.username, user.type, ...approver.params]
  );
  if (res.length != 1) throw new Errors.AccessDeniedError(`You do not have access to job ${id}`);
};
/**
 * Marks the jobs waiting for approval the user already voted on in their current round (voted :
 * true) : an approval needing several approvers asks each of them once (the list's review, the
 * desktop notifications).
 *
 * Args:
 *   user (object): the caller.
 *   rows (object[]): the jobs listed.
 *
 * Returns:
 *   Promise<object[]>: the same rows.
 */
async function markVoted(user, rows) {
  const waiting = (rows || []).filter((r) => r.status === "approve");
  if (!waiting.length) return rows;
  const voted = await ApprovalVote.votedBy(user, waiting).catch(() => new Set());
  for (const r of waiting) if (voted.has(Number(r.id))) r.voted = true;
  return markApprover(user, rows);
}

/**
 * Marks the jobs waiting for approval the user may vote on (approver : true or false), as the
 * server judges a vote : an approver of the stage running (its roles, groups or users, an admin)
 * or a delegate of one, to them by name, to one of their groups or to one of their roles
 * (models/approvalDelegation.model.js). The list's review and the desktop notifications' Mine to
 * approve read it, the bell counting the same (Job.findApprovals) ; the four-eyes rule on one's
 * own job is the client's still (lib/jobNotifications.js mayApprove).
 *
 * Args:
 *   user (object): the caller.
 *   rows (object[]): the jobs listed.
 *
 * Returns:
 *   Promise<object[]>: the same rows.
 */
async function markApprover(user, rows) {
  const waiting = (rows || []).filter((r) => r.status === "approve");
  if (!waiting.length) return rows;
  const delegators = user?.roles?.includes("admin") ? [] : await ApprovalDelegation.delegatorsOf(user);
  for (const r of waiting) {
    const stage = currentOf(safeParse(r.approval, null, `job.approval id=${r.id}`));
    r.approver = !stage || mayApprove(user, stage) || delegators.some((d) => isNamedApprover(d, stage));
  }
  return rows;
}
// the forms a user may relaunch jobs of, kept a short while per set of roles : the jobs list is
// read again at every change, and a form saved shows here within that time (the relaunch itself
// checks the form as it is now, assertRelaunchable)
const RELAUNCH_FORMS_TTL_MS = 30 * 1000;
const relaunchForms = new Map();

/**
 * The forms whose jobs this user may relaunch : the forms they see that do not turn it off
 * (allowRelaunch: false), as the relaunch checks them (assertRelaunchable).
 *
 * Args:
 *   user (object): the caller.
 *
 * Returns:
 *   Promise<object|null>: { seen : the names of the forms they see, off : those that turn it off },
 *     null when the forms cannot be read (nothing is marked then : the relaunch still answers for
 *     itself).
 */
Job.relaunchableForms = async function (user) {
  const key = JSON.stringify([...(user?.roles || [])].sort());
  const hit = relaunchForms.get(key);
  if (hit && Date.now() - hit.at < RELAUNCH_FORMS_TTL_MS) return hit.names;
  try {
    const config = await Form.load(user?.roles);
    const forms = (config?.forms || []).filter((f) => f?.name);
    const names = { seen: new Set(forms.map((f) => f.name)), off: new Set(forms.filter((f) => f.allowRelaunch === false).map((f) => f.name)) };
    if (relaunchForms.size >= 100) relaunchForms.delete(relaunchForms.keys().next().value);
    relaunchForms.set(key, { at: Date.now(), names });
    return names;
  } catch (err) {
    logger.debug(`The forms whose jobs may be relaunched could not be read: ${err.message}`);
    return null;
  }
};

/**
 * Marks the jobs whose form does not let them be relaunched (relaunchable : false, and why in
 * relaunch_off : 'form' for a form that turns it off, allowRelaunch: false ; 'gone' for a form the
 * user no longer sees, removed or out of their roles), so the jobs list and the
 * job page offer no Relaunch the server would refuse, as Ascender's prevent_relaunch hides it. Only
 * for a user who may relaunch at all ; an execution environment's build is relaunched by its own
 * rule (allowRteBuild).
 *
 * Args:
 *   user (object): the caller.
 *   rows (object[]): the jobs.
 *
 * Returns:
 *   Promise<object[]>: the same rows.
 */
Job.markRelaunchable = async function (user, rows) {
  if (!user?.options?.allowJobRelaunch || !rows?.length) return rows;
  const names = await Job.relaunchableForms(user);
  if (!names) return rows;
  for (const r of rows) {
    if (r.job_type === "build" || !r.form) continue;
    const off = !names.seen.has(r.form) ? "gone" : names.off.has(r.form) ? "form" : null;
    if (off) Object.assign(r, { relaunchable: false, relaunch_off: off });
  }
  return rows;
};

// what a list reads of a job : not its variables, its credentials nor its output
const LIST_COLUMNS =
  "id,form,target,status,start,end,paused_at,user,user_type,job_type,parent_id,approval,runner,runner_kind,status_message,schedule_id,check_mode,paused_seconds,TIMESTAMPDIFF(SECOND, start, paused_at) - COALESCE(paused_seconds,0) AS ran_before_pause";

/**
 * Marks the jobs of a list with what the user may do with them : not abortable, already voted on,
 * theirs to approve, not relaunchable.
 *
 * Args:
 *   user (object): the caller.
 *   rows (object[]): the jobs.
 *
 * Returns:
 *   Promise<object[]>: the same rows.
 */
const markListed = async (user, rows) => Job.markRelaunchable(user, await markVoted(user, await Job.markAbortable(user, rows)));

Job.findAll = async function (user, records, filter = {}) {
  logger.info("Finding all jobs");
  // narrowed to one user's jobs (user and user_type), one runner's (a settings page's Jobs tab),
  // one stored job's or one schedule's (their Runs tab) ; within what the caller may see either way
  const where = [];
  const vars = [];
  if (filter.user) { where.push("user=? AND user_type=?"); vars.push(String(filter.user), String(filter.userType || "local")); }
  if (filter.runner) { where.push("runner=?"); vars.push(String(filter.runner)); }
  // the jobs launched from one stored job (its page's Runs tab) ; an id that is no number, none
  if (filter.storedJob !== undefined && filter.storedJob !== null && filter.storedJob !== "") {
    const storedJob = Number(filter.storedJob);
    if (Number.isInteger(storedJob) && storedJob > 0) { where.push("stored_job_id=?"); vars.push(storedJob); }
    else where.push("1=0");
  }
  // the jobs one schedule started (its page's Runs tab) ; an id that is no number, none
  if (filter.schedule !== undefined && filter.schedule !== null && filter.schedule !== "") {
    const schedule = Number(filter.schedule);
    if (Number.isInteger(schedule) && schedule > 0) { where.push("schedule_id=?"); vars.push(schedule); }
    else where.push("1=0");
  }
  const narrowed = where.length ? where.join(" AND ") : "1=1";
  var query;
  if (seesAllJobs(user)) {
    query =
      "SELECT " + LIST_COLUMNS + " FROM AnsibleForms.`jobs` WHERE " + narrowed + " ORDER BY id DESC LIMIT ?";
    return await markListed(user, await mysql.do(query, [...vars, records], true));
  } else {
    // their own jobs, and the ones waiting for an approval one of their roles may give
    const approver = await approverCondition(user);
    query =
      "SELECT " + LIST_COLUMNS + " FROM AnsibleForms.`jobs` WHERE ((user=? AND user_type=?) OR " + approver.sql + ") AND " + narrowed + " ORDER BY id DESC LIMIT ?";
    return await markListed(user, await mysql.do(query, [user.username, user.type, ...approver.params, ...vars, records], true));
  }
};
// ─── the jobs list, a page at a time (lib/jobsQuery.js) ───────────────────────
// the most jobs one page holds
const MAX_PAGE = 500;

/**
 * The jobs a user may tick in the list, as a condition : those they may delete (theirs, or anyone's
 * for who manages them all ; none waiting for approval, a running one by who manages them all), and
 * the paused ones they may resume. The page's own rule (client lib/jobActions.js, canSelect).
 *
 * Args:
 *   user (object): the caller.
 *
 * Returns:
 *   object: { sql, vars }.
 */
function selectable(user) {
  const all = managesAllJobs(user);
  const kinds = ["status='paused'"];
  if (user?.options?.allowJobDeletion !== false) kinds.push(all ? "status<>'approve'" : "status NOT IN ('approve','running')");
  const own = all ? { sql: "1=1", vars: [] } : { sql: "(user=? AND user_type=?)", vars: [user?.username || "", user?.type || "local"] };
  return { sql: `(${own.sql} AND (${kinds.join(" OR ")}))`, vars: own.vars };
}

/**
 * The jobs list's question of a request, with the jobs the caller sees.
 *
 * Args:
 *   user (object): the caller.
 *   query (object): the request's query (lib/jobsQuery.js readJobsQuery).
 *   except (string): a column whose own filter is left aside.
 *
 * Returns:
 *   Promise<object>: { ask, from (the table and its conditions), vars (their values), visible }.
 *
 * Raises:
 *   Errors.BadRequestError: the sort, its direction or the filters are none.
 */
async function askJobs(user, query, except = "") {
  const ask = readJobsQuery(query);
  if (!ask) throw new Errors.BadRequestError(`Sort on ${[...LIST_FILTERS.keys()].join(", ")}, with dir asc or desc ; filters is a JSON object by column`);
  const visible = await visibleJobs(user);
  const where = jobsWhere(ask, { visibleSteps: await visibleJobs(user, "c."), except });
  return { ask, visible, from: `FROM AnsibleForms.\`jobs\` WHERE ${where.sql} AND ${visible.sql}`, vars: [...where.vars, ...visible.params] };
}

/**
 * A page of the jobs list, over every job kept that the caller sees : searched, filtered and sorted
 * by the database.
 *
 * Args:
 *   user (object): the caller.
 *   query (object): the question (lib/jobsQuery.js readJobsQuery), limit and offset, and find, a job :
 *     the page that holds it (a step's : its main job's) in the place of offset, when it is listed.
 *
 * Returns:
 *   Promise<object>: { total, selectable (how many of them the user may tick), limit, offset (the
 *     page given : the last one for an offset past the end), records (the main jobs), steps (those of
 *     the page's multistep jobs, and those the search finds) }.
 *
 * Raises:
 *   Errors.BadRequestError: the question is none (askJobs).
 */
Job.listPage = async function (user, query = {}) {
  const { ask, visible, from, vars } = await askJobs(user, query);
  const whole = (value, fallback) => {
    const n = parseInt(Array.isArray(value) ? value[0] : value, 10);
    return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
  };
  const limit = Math.min(Math.max(whole(query.limit, 20), 1), MAX_PAGE);
  // step 1 : how many there are, and how many can be ticked
  const ticked = selectable(user);
  const [counted] = await mysql.do(`SELECT COUNT(*) AS total, SUM(${ticked.sql}) AS selectable ${from}`, [...ticked.vars, ...vars], true);
  const total = Number(counted?.total) || 0;
  // step 2 : the page, the one that holds a job when one is looked for
  let offset = whole(query.offset, 0);
  const wanted = whole(query.find, 0);
  if (wanted && total) {
    const value = ask.sort ? LIST_FILTERS.get(ask.sort).sort(ask) : { sql: "NULL", vars: [] };
    const [found] = await mysql.do(
      `SELECT id, ${value.sql} AS value ${from} AND id=(SELECT COALESCE(w.parent_id, w.id) FROM AnsibleForms.\`jobs\` w WHERE w.id=?)`,
      [...value.vars, ...vars, wanted],
      true
    );
    if (found) {
      const before = jobsBefore(ask, found.id, found.value);
      const [place] = await mysql.do(`SELECT COUNT(*) AS place ${from} AND ${before.sql}`, [...vars, ...before.vars], true);
      offset = Number(place?.place) || 0;
    }
  }
  offset = Math.floor(Math.min(offset, Math.max(total - 1, 0)) / limit) * limit;
  // step 3 : its jobs, and their steps
  const order = jobsOrder(ask);
  const records = total ? await mysql.do(`SELECT ${LIST_COLUMNS} ${from} ORDER BY ${order.sql} LIMIT ? OFFSET ?`, [...vars, ...order.vars, limit, offset], true) : [];
  const steps = await stepsOf(records, ask, visible);
  await markListed(user, [...records, ...steps]);
  return { total, selectable: Number(counted?.selectable) || 0, limit, offset, records, steps };
};

/**
 * The steps a page of the jobs list shows : every one of its multistep jobs, and those the search
 * finds.
 *
 * Args:
 *   records (object[]): the page's main jobs.
 *   ask (object): the question.
 *   visible (object): the jobs the caller sees (visibleJobs).
 *
 * Returns:
 *   Promise<object[]>: the steps, in their order.
 */
async function stepsOf(records, ask, visible) {
  if (!records.length) return [];
  const multisteps = records.filter((r) => r.job_type === "multistep").map((r) => r.id);
  const any = [];
  const vars = [];
  if (multisteps.length) {
    any.push("parent_id IN (?)");
    vars.push(multisteps);
  }
  if (ask.search) {
    const found = stepFound(ask);
    any.push(`(parent_id IN (?) AND ${found.sql})`);
    vars.push(records.map((r) => r.id), ...found.vars);
  }
  if (!any.length) return [];
  return await mysql.do(`SELECT ${LIST_COLUMNS} FROM AnsibleForms.\`jobs\` WHERE (${any.join(" OR ")}) AND ${visible.sql} ORDER BY id`, [...vars, ...visible.params], true);
}

/**
 * Every job of the list the caller may tick, on all its pages (Select all) : what decides what can be
 * done with each, nothing more.
 *
 * Args:
 *   user (object): the caller.
 *   query (object): the question (lib/jobsQuery.js readJobsQuery).
 *
 * Returns:
 *   Promise<object[]>: { id, form, status, user, user_type, job_type, abortable (false : not theirs to
 *     abort) }.
 *
 * Raises:
 *   Errors.BadRequestError: the question is none (askJobs).
 */
Job.listSelectable = async function (user, query = {}) {
  const { from, vars } = await askJobs(user, query);
  const ticked = selectable(user);
  return await Job.markAbortable(user, await mysql.do(`SELECT id,form,status,user,user_type,job_type ${from} AND ${ticked.sql} ORDER BY id DESC`, [...vars, ...ticked.vars], true));
};

/**
 * The values a column's menu offers : as in a spreadsheet, those the search and the other columns'
 * filters leave.
 *
 * Args:
 *   user (object): the caller.
 *   column (string): form, job_type, status or user.
 *   query (object): the question (lib/jobsQuery.js readJobsQuery).
 *
 * Returns:
 *   Promise<string[]>: the values, as the list shows them (a status as it is stored) ; '' for none.
 *
 * Raises:
 *   Errors.BadRequestError: the column has no values, or the question is none (askJobs).
 */
Job.listValues = async function (user, column, query = {}) {
  if (!VALUE_COLUMNS.includes(column)) throw new Errors.BadRequestError(`The columns with values are ${VALUE_COLUMNS.join(", ")}`);
  const { ask, from, vars } = await askJobs(user, query, column);
  const text = LIST_FILTERS.get(column).text(ask);
  const rows = await mysql.do(`SELECT DISTINCT CONVERT(${text.sql} USING utf8mb4) COLLATE utf8mb4_bin AS value ${from}`, [...text.vars, ...vars], true);
  return (rows || []).map((r) => r.value);
};

/**
 * How many jobs a user sees of each status (the jobs menu's counts) : the main jobs, not a multistep
 * job's steps.
 *
 * Args:
 *   user (object): the caller.
 *
 * Returns:
 *   Promise<object>: the count by status, those that have some.
 */
Job.countByStatus = async function (user) {
  const visible = await visibleJobs(user);
  const rows = await mysql.do(`SELECT status, COUNT(*) AS count FROM AnsibleForms.\`jobs\` WHERE parent_id IS NULL AND ${visible.sql} GROUP BY status`, visible.params, true);
  return Object.fromEntries((rows || []).filter((r) => r.status).map((r) => [r.status, Number(r.count) || 0]));
};
/**
 * Counts the paused jobs a user sees under Jobs > Paused, for the header's bell : the main jobs
 * (not a multistep job's steps), every one for who sees every job, else the user's own.
 *
 * Args:
 *   user (object): the caller (its username, type, roles and options).
 *
 * Returns:
 *   Promise<number>: how many of them are paused.
 */
Job.countPaused = async function (user) {
  if (!user) return 0;
  const all = seesAllJobs(user);
  if (!all && !user.username) return 0;
  const res = await mysql.do(
    "SELECT COUNT(*) AS count FROM AnsibleForms.`jobs` WHERE status='paused' AND parent_id IS NULL" +
      (all ? "" : " AND user=? AND user_type=?"),
    all ? [] : [user.username, user.type],
    true
  );
  return Number(res?.[0]?.count) || 0;
};
/**
 * The jobs a user sees, at a glance (Observability > Overview > Summary) : the main jobs, not a
 * multistep job's steps.
 *
 * Args:
 *   user (object): the caller ; without seeing every job, their own and those they may approve.
 *   since (Date): when today started.
 *   until (Date|null): when the day ended, for another one than today : only those that ended in it,
 *     nothing runs or waits then.
 *
 * Returns:
 *   Promise<object>: { today, jobs } :
 *     today, the count per status : running, paused and approve as they are now, success, warning
 *     and failed as they ended today ;
 *     jobs, those counted, by status (warning aside), the last ones first : 100 of each at most,
 *     more than any window shows.
 */
Job.summary = async function (user, since, until = null) {
  // when those that ended did : another day than today ends too, and has none open
  const ended = until ? "end >= ? AND end < ?" : "end >= ?";
  const day = until ? [since, until] : [since];
  const visible = await visibleJobs(user);
  const mine = " AND " + visible.sql;
  const vars = visible.params;
  const from = "FROM AnsibleForms.`jobs` WHERE parent_id IS NULL";
  const counts = await mysql.do(
    `SELECT status, COUNT(*) AS count ${from} AND (${until ? "" : "status IN ('running','paused','approve') OR "}(status IN ('success','warning','failed') AND ${ended}))${mine} GROUP BY status`,
    [...day, ...vars],
    true
  );
  const today = { running: 0, paused: 0, approve: 0, success: 0, warning: 0, failed: 0 };
  for (const row of counts || []) today[row.status] = Number(row.count) || 0;
  // the jobs of each status that has some
  const list = async (status, closed) => {
    if (!today[status]) return [];
    return await mysql.do(
      `SELECT id, form, status, start, end, user, user_type, job_type, runner_kind, check_mode, paused_seconds, TIMESTAMPDIFF(SECOND, start, paused_at) - COALESCE(paused_seconds,0) AS ran_before_pause ${from} AND status=?${closed ? ` AND ${ended}` : ""}${mine} ORDER BY ${closed ? "end DESC, " : ""}id DESC LIMIT 100`,
      [status, ...(closed ? day : []), ...vars],
      true
    ) || [];
  };
  const [running, paused, approve, success, failed] = await Promise.all([
    list("running"), list("paused"), list("approve"), list("success", true), list("failed", true),
  ]);
  return { today, jobs: { running, paused, approve, success, failed } };
};
Job.findApprovals = async function (user) {
  logger.debug("Finding all approval jobs");
  var count = 0;
  var query =
    "SELECT id, approval FROM AnsibleForms.`jobs` WHERE status='approve' AND approval IS NOT NULL;";
  const waiting = await mysql.do(query, undefined, true);
  // a job the user already voted on (an approval needing several approvers) asks them no more
  const voted = await ApprovalVote.votedBy(user, waiting || []).catch(() => new Set());
  const res = (waiting || []).filter((item) => !voted.has(Number(item.id)));

  if (user.roles.includes("admin")) {
    return res.length;
  } else {
    // an approver of the stage each one waits on : its roles, groups or users (lib/approvalStages.js),
    // theirs or those of a user they stand in for today
    const delegators = await ApprovalDelegation.delegatorsOf(user);
    res.forEach((item) => {
      const stage = currentOf(safeParse(item.approval, null, `job.approval id=${item.id}`));
      if (mayApprove(user, stage) || delegators.some((d) => isNamedApprover(d, stage))) count++;
    });
    return count;
  }
};
// form name -> { at, fields, subforms } : the definitions masking needs, kept for a minute -
// a job being followed is read every few seconds, and Form.load reads the whole config
const PASSWORD_FIELDS_TTL_MS = 60 * 1000;
const passwordFieldsCache = new Map();

// a launch hands over the exact definition its job runs with : a password field added a
// moment ago is then masked on that job's very first read, whatever was cached before
function rememberFormFields(formName, formObj) {
  if (!formName || !formObj) return;
  if (passwordFieldsCache.size > 500) passwordFieldsCache.clear();
  passwordFieldsCache.set(formName, { at: Date.now(), fields: maskableFields(formObj), subforms: formObj.subforms || [] });
}

/**
 * The fields whose values land in a form's extravars, for masking : the form's own, and for
 * a wizard every step's subform fields under the model the step writes them to.
 *
 * Args:
 *   formObj (object): the form, its subforms inlined.
 *
 * Returns:
 *   object[]: the fields.
 */
function maskableFields(formObj) {
  const fields = [...(formObj?.fields || [])];
  for (const step of Array.isArray(formObj?.wizard) ? formObj.wizard : []) {
    if (!step || step.summary) continue;
    const sub = (formObj.subforms || []).find((s) => s?.name === step.subform);
    const prefix = typeof step.defaultModel === "string" ? step.defaultModel.trim().replace(/^\.+|\.+$/g, "") : "";
    for (const f of sub?.fields || []) if (f?.name) fields.push({ ...f, model: stepModel(f, prefix) });
  }
  return fields;
}

/**
 * A job's extravars with the form's password fields encrypted, as the job stores them and carries
 * them until its runner gets them (lib/jobPasswords.js).
 *
 * Args:
 *   formObj (object): the form, its subforms inlined.
 *   extravars (object): the extravars.
 *   trusted (boolean): they come from a stored job or from the parent job, encrypted already.
 *
 * Returns:
 *   object: the encrypted copy.
 *
 * Raises:
 *   Error: they cannot be encrypted ; the job is not launched then.
 */
function sealFormPasswords(formObj, extravars, trusted) {
  return sealPasswords(extravars, maskableFields(formObj), formObj?.subforms || [], { trusted, readable: READABLE_EXTRAVARS });
}

/**
 * Refuses to relaunch a job whose stored password fields can no longer be decrypted.
 *
 * Args:
 *   id (number|string): the job.
 *   extravars (object): its stored extravars.
 *
 * Raises:
 *   ConflictError: they were encrypted with an ENCRYPTION_SECRET that is not given any more.
 */
function assertPasswordsReadable(id, extravars) {
  try {
    openPasswords(extravars);
  } catch (err) {
    throw new Errors.ConflictError(`Job ${id} cannot be relaunched: ${err.message}. Launch the form again and enter it`);
  }
}

async function formFieldsFor(formName) {
  const hit = passwordFieldsCache.get(formName);
  if (hit && Date.now() - hit.at < PASSWORD_FIELDS_TTL_MS) return hit;
  // the definition is only read to know which fields are passwords, never returned : load
  // it regardless of the reader's roles (an approver may not have the form's role)
  const formObj = (await Form.load(["admin"], formName))?.forms?.[0];
  const entry = { at: Date.now(), fields: maskableFields(formObj), subforms: formObj?.subforms || [] };
  if (passwordFieldsCache.size > 500) passwordFieldsCache.clear();
  passwordFieldsCache.set(formName, entry);
  return entry;
}

/**
 * Stored extravars (JSON text) with the value of every password field of the form masked,
 * at its model path, list rows and yaml subforms included. Anything that goes wrong leaves
 * the text as it was - it has been through the key-name regex already. The encrypted values are
 * masked first, whatever the form says now.
 */
async function maskPasswordFields(formName, storedText) {
  const extravarsText = maskSealedText(storedText);
  if (!formName || !extravarsText) return extravarsText;
  try {
    const { fields, subforms } = await formFieldsFor(formName);
    const hasPassword = [{ fields }, ...subforms].some((f) => (f?.fields || []).some((x) => x?.type === 'password'));
    if (!hasPassword) return extravarsText;
    const data = JSON.parse(extravarsText);
    return JSON.stringify(maskPasswords(data, fields, subforms));
  } catch (err) {
    logger.debug(`Could not mask the password fields of form '${formName}': ${err.message}`);
    return extravarsText;
  }
}

/**
 * Stored extravars (JSON text) as they may leave the server : the keys that look like a
 * secret masked (Helpers.logSafe), then the form's password fields at their model path. What
 * Job.findById does for a job read logSafe ; a workflow node's child job goes through it too.
 *
 * Args:
 *   formName (string): the form the job ran, whose password fields are masked.
 *   extravarsText (string): the extravars as stored.
 *
 * Returns:
 *   Promise<string>: the masked JSON text ('' for none).
 */
Job.maskExtravars = async function (formName, extravarsText) {
  return maskPasswordFields(formName, Helpers.logSafe(extravarsText));
};

/**
 * The strings of `original` that `masked` replaced, at any depth : the values maskPasswords
 * hid.
 *
 * Args:
 *   original (any): the extravars as they are.
 *   masked (any): the same, with the password fields masked.
 *
 * Returns:
 *   string[]: the original strings that were masked.
 */
function maskedValues(original, masked) {
  if (typeof original === "string") return original !== masked ? [original] : [];
  if (Array.isArray(original)) return original.flatMap((v, i) => maskedValues(v, masked?.[i]));
  if (original && typeof original === "object") {
    return Object.entries(original).flatMap(([k, v]) => maskedValues(v, masked?.[k]));
  }
  return [];
}

/**
 * Registers what a running job's output must not show (lib/outputMask.js) : the secrets of
 * its resolved credentials, any other secret the runner holds (the ansible and vault
 * passwords), and the values of the form's password fields. Called by the runner that
 * resolves them, in its own process, before the job writes any output.
 *
 * Args:
 *   jobId (number): the job.
 *   form (string): the job's form, for its password fields.
 *   extravars (object): the job's extravars.
 *   credentials (object): the resolved credential map.
 *   extra (string[]): other secret values.
 *
 * Returns:
 *   Promise<void>: settles once registered ; a form that cannot be read registers the rest.
 */
Job.registerOutputSecrets = async function (jobId, { form = "", extravars = {}, credentials = {}, extra = [] } = {}) {
  // (the custom credentials' secret values, whose names say nothing, among them)
  const secrets = [...collectSecrets(credentials), ...injectionOf(credentials).secrets, ...extra];
  if (form) {
    try {
      const { fields, subforms } = await formFieldsFor(form);
      const data = JSON.parse(JSON.stringify(extravars || {}));
      secrets.push(...maskedValues(data, maskPasswords(JSON.parse(JSON.stringify(data)), fields, subforms)));
    } catch (err) {
      logger.debug(`[Job ${jobId}] Could not read the password fields of form '${form}': ${err.message}`);
    }
  }
  registerJobSecrets(jobId, secrets);
};

/**
 * Reads one job as the caller may see it (who sees every job, the job's owner, or an approver
 * while it waits for their approval), with its output or without it.
 *
 * Args:
 *   user (object): the caller.
 *   id (number|string): the job.
 *   asText (boolean): the output as plain text, else as the page's html.
 *   logSafe (boolean): the extravars with their passwords masked.
 *   withOutput (boolean): its output read too ; false : the job's own row alone, without
 *     `output` (the job page's first, light read : its facts, its buttons and its workflow
 *     graph, which is a column of the row, while the output may take a while to read).
 *
 * Returns:
 *   Promise<object>: the job.
 *
 * Raises:
 *   Errors.NotFoundError: no such job.
 *   Errors.AccessDeniedError: the user may not read it.
 */
Job.findById = async function (user, id, asText, logSafe = false, withOutput = true) {
  logger.info(`Finding job ${id}${withOutput ? "" : " (without its output)"}`);
  var query;
  var params;
  await Job.checkExists(id);
  
  if (seesAllJobs(user)) {
    query =
      "SELECT j.id,j.form,j.target,j.status,j.start,j.end,j.paused_at,j.user,j.user_type,j.job_type,j.runner,j.runner_kind,j.extravars,j.credentials,j.notifications,j.approval,j.step,j.parent_id,j.awx_id,j.awx_artifacts,j.awx_workflow,j.runner_job_url,j.image,j.job_log,j.status_message,j.status_detail,j.abort_requested,j.pause_requested,j.paused_by,j.paused_seconds,TIMESTAMPDIFF(SECOND, j.start, j.paused_at) - COALESCE(j.paused_seconds,0) AS ran_before_pause,j.raw_form_data,j.stored_job_id,j.check_mode,j.trace_id,sj.subjobs,j2.no_of_records,o.counter FROM AnsibleForms.jobs j LEFT JOIN (SELECT parent_id,GROUP_CONCAT(id separator ',') subjobs FROM AnsibleForms.jobs GROUP BY parent_id) sj ON sj.parent_id=j.id,(SELECT COUNT(id) no_of_records FROM AnsibleForms.jobs)j2,(SELECT max(`order`)+1 counter FROM AnsibleForms.job_output WHERE job_output.job_id=?)o WHERE j.id=?;";
    params = [id, id];
  } else {
    // the owner, or an approver of the job's approval while it waits for it (approverCondition)
    const approver = await approverCondition(user, "j.");
    query =
      "SELECT j.id,j.form,j.target,j.status,j.start,j.end,j.paused_at,j.user,j.user_type,j.job_type,j.runner,j.runner_kind,j.extravars,j.credentials,j.notifications,j.approval,j.step,j.parent_id,j.awx_id,j.awx_artifacts,j.awx_workflow,j.runner_job_url,j.image,j.job_log,j.status_message,j.status_detail,j.abort_requested,j.pause_requested,j.paused_by,j.paused_seconds,TIMESTAMPDIFF(SECOND, j.start, j.paused_at) - COALESCE(j.paused_seconds,0) AS ran_before_pause,j.raw_form_data,j.stored_job_id,j.check_mode,j.trace_id,sj.subjobs,j2.no_of_records,o.counter FROM AnsibleForms.jobs j LEFT JOIN (SELECT parent_id,GROUP_CONCAT(id separator ',') subjobs FROM AnsibleForms.jobs GROUP BY parent_id) sj ON sj.parent_id=j.id,(SELECT COUNT(id) no_of_records FROM AnsibleForms.jobs WHERE user=? AND user_type=?)j2,(SELECT max(`order`)+1 counter FROM AnsibleForms.job_output WHERE job_output.job_id=?)o WHERE j.id=? AND ((j.user=? AND j.user_type=?) OR " + approver.sql + ");";
    params = [user.username, user.type, id, id, user.username, user.type, ...approver.params];
  }
  try {
    var res = await mysql.do(query, params, true);

    if (res.length != 1) {
      throw new Errors.AccessDeniedError(`You do not have access to job ${id}`);
    }
    var job = res[0];
    // when the settings' time limit rejects its approval, waiting without a timeout of its own
    if (job.status === "approve") {
      const stage = limitedStage(safeParse(job.approval, null, `job.approval id=${id}`), Number(appConfig.approvalMaxHours) || 0);
      if (stage?.limitHours) job.approval_expires = stage.expires;
    }
    // convert artifacts
    job.awx_artifacts = safeParse(job.awx_artifacts, {}, `job.awx_artifacts id=${id}`);
    // convert awx workflow info (null when not a workflow job)
    job.awx_workflow = safeParse(job.awx_workflow, null, `job.awx_workflow id=${id}`);
    // mask passwords : by key name (MASK_EXTRAVARS_REGEX), and every password field of the
    // form by its definition - a password field whose key the regex does not catch (`pw`)
    // was returned readable
    if (logSafe) job.extravars = await maskPasswordFields(job.form, Helpers.logSafe(job.extravars));
    // the light read : the row alone, no `output` at all (an empty one would read as an output
    // with nothing in it)
    if (!withOutput) return { ...job, job_log: job.job_log ?? null };
    // get output summary
    res = await mysql.do(
      `SELECT 
        COALESCE(output,'') output,
        COALESCE(\`timestamp\`, '') \`timestamp\`,
        COALESCE(output_type,'stdout') output_type 
      FROM AnsibleForms.\`job_output\` 
      WHERE job_id=? 
      ORDER BY job_output.order;`,
      [id],
      true
    );

    // the job log file a playbook writes is stored on the job by the runner (jobs.job_log)
    return { ...job, ...{ output: Helpers.formatOutput(res, asText, job.job_type), job_log: job.job_log ?? null } };
  } catch (err) {
    // Rethrow. This used to `return []`, which swallowed the AccessDeniedError thrown a
    // few lines up - the comment above already described the symptom while the cause was
    // still here. Every caller then read [] as a job:
    //
    //   GET /api/v2/job/<someone else's id>  answered 200 with an empty body instead of
    //     403, and the controller's AccessDeniedError branch could never run;
    //   the download route produced an empty attachment named ...job-undefined.txt;
    //   worst, approve/reject read `job.approval` off [] as undefined, so the block that
    //     checks the caller against the job's approval roles was skipped entirely - the
    //     check only failed to be a hole because the status test after it threw.
    //
    // The controllers already map AccessDeniedError to 403 and NotFoundError to 404, and
    // a genuine database fault deserves a 500 rather than a plausible empty job.
    logger.error("Error: ", err);
    throw err;
  }
};
Job.getRawFormData = async function (user, id) {
  logger.info(`Getting raw form data for job ${id}`);
  
  try {
    // Check if user has access to this job
    const job = await Job.findById(user, id, false, false);
    logger.info(`Job found: ${job.form}`);
    
    // Get form to check relaunch permissions
    logger.info(`Loading form: ${job.form}`);
    const formConfig = await Form.load(user?.roles, job.form);
    const formObj = formConfig.forms?.[0];
    if (!formObj) {
      throw new Errors.NotFoundError(`Form '${job.form}' not found or you don't have access to it`);
    }
    logger.info(`Form loaded, checking allowRelaunch: ${formObj.allowRelaunch}`);
    
    assertRelaunchable(job, formObj, user);
    
    // Read raw form data from database
    logger.info(`Loading raw form data from database for job ${id}`);
    
    const result = await mysql.do(
      `SELECT raw_form_data FROM AnsibleForms.jobs WHERE id = ?`,
      [id]
    );
    
    if (!result || result.length === 0 || !result[0].raw_form_data) {
      throw new Errors.NotFoundError(`No saved form data found for job ${id}. This job may have been created before the relaunch feature was enabled.`);
    }
    
    const parsedData = safeParse(result[0].raw_form_data, null, `raw_form_data id=${id}`);
    if (!parsedData) {
      throw new Errors.BadRequestError(`Saved form data for job ${id} is corrupted and cannot be parsed.`);
    }
    
    // Validate form name matches
    if (parsedData.__form__ && parsedData.__form__ !== job.form) {
      throw new Errors.BadRequestError(`Cannot relaunch: saved data is from form '${parsedData.__form__}' but you're trying to load it into form '${job.form}'. Form names must match.`);
    }
    
    // Remove __form__ before returning to client
    // eslint-disable-next-line no-unused-vars -- destructured only to omit __form__ from cleanData
    const { __form__, ...cleanData } = parsedData;
    logger.info(`Successfully loaded raw form data for job ${id} with ${Object.keys(cleanData).length} fields`);
    // a dry run said with its values : the form it opens ticks check mode (never a field's name)
    return job.check_mode ? { ...cleanData, __checkMode__: true } : cleanData;
  } catch (err) {
    logger.error(`Error in getRawFormData: ${err.message}`, err);
    throw err;
  }
};


/**
 * LAUNCH_VALIDATION (or the form's `launchValidation`, the stricter wins) : validate the raw
 * field values of a REST launch with the form engine the browser and the MCP server use.
 *   - `off` (default) does nothing - the check re-runs the form's expressions and queries,
 *     so an upgrade must not start doing that unasked ;
 *   - `log` logs what would be refused, and where the client's extravars differ from the
 *     ones the server builds, so an operator can see what enforcing would do ;
 *   - `enforce` refuses an invalid launch with a ValidationError (422) carrying the failing
 *     fields, and for a valid one RETURNS the extravars and credentials the server built
 *     from the validated values : Job.launch runs those, not the client's. Otherwise valid
 *     rawFormData next to arbitrary extravars would pass. Computed fields are the server's
 *     evaluation. A wizard form is checked step by step from the step drafts it sends
 *     (lib/launchValidation.js validateWizardLaunch) ; a wizard launch without them is refused.
 *
 * A launch without rawFormData (a raw REST call leaving it out) cannot be
 * validated, and with enforcement on that is itself a refusal : otherwise leaving it out
 * would be the way around the check.
 *
 * @returns {Promise<{extravars: object, credentials: object}|undefined>} enforce only
 */
const LAUNCH_VALIDATION_LEVELS = ['off', 'log', 'enforce'];

/**
 * The launch validation of a form : the stricter of the form's `launchValidation` and the
 * LAUNCH_VALIDATION environment variable. An architect can make a form stricter than the
 * instance (a form that is launched over REST : enforce), never looser.
 */
function launchValidationMode(formObj) {
  const level = (v) => Math.max(0, LAUNCH_VALIDATION_LEVELS.indexOf(String(v || 'off').toLowerCase()));
  return LAUNCH_VALIDATION_LEVELS[Math.max(level(formObj?.launchValidation), level(appConfig.launchValidation))];
}

async function guardLaunch({ form, formConfig, formObj, user, rawFormData, extravars, files = {} }) {
  const mode = launchValidationMode(formObj);
  if (mode !== 'log' && mode !== 'enforce') return;
  const enforce = mode === 'enforce';
  const hasRaw = !!rawFormData && typeof rawFormData === 'object' && Object.keys(rawFormData).length > 0;
  const hasFields = (formObj?.fields || []).length > 0;
  let result;
  if (!hasRaw && hasFields) {
    result = { ok: false, reason: 'no rawFormData was sent (a raw REST call), so the field values cannot be validated' };
  } else {
    try {
      result = await validateLaunch({
        formConfig, formObj, user, rawFormData, extravars, files,
        uploadPath: appConfig.uploadPath,
        services: createFormServices({ user, formConfig, formObj, deps: { Expression, Query, resolveFormQuery } }),
        // an untouched list row passes only when the list's own source produces it : a
        // REST caller cannot slip a plain row past the row checks
        verifyUntouched: true,
      });
    } catch (err) {
      if (enforce) throw new Errors.ValidationError(`Launch validation of form '${form}' failed: ${err.message}`);
      logger.error(`Launch validation of form '${form}' failed, launching anyway (launch validation 'log'): ${err.message}`);
      return;
    }
  }
  if (result.skipped) {
    if (enforce) {
      const err = new Errors.ValidationError(`Form '${form}' cannot be launched with launch validation 'enforce' yet: ${result.skipped}`);
      err.details = { reason: result.skipped };
      throw err;
    }
    logger.debug(`Launch validation of form '${form}' skipped: ${result.skipped}`);
    return;
  }
  if (result.ok) {
    if (enforce) return result.payload;
    const differ = compareExtravars(extravars, result.payload.extravars, result.uploadKeys || []);
    if (differ.length) {
      logger.warning(`Launch of form '${form}': the extravars differ from the ones the server builds for ${differ.join(', ')} (launch validation 'log' ; 'enforce' would run the server's)`);
    }
    return;
  }
  const why = result.reason || describeLaunchErrors(result.errors);
  if (enforce) {
    const err = new Errors.ValidationError(`The form data of '${form}' is not valid - ${why}`);
    err.details = result.errors || { reason: result.reason };
    throw err;
  }
  logger.warning(`Launch validation would refuse form '${form}' for ${user?.username || 'unknown'} (launch validation 'log'): ${why}`);
}

/**
 * Whether a launch brought the form's values (the browser's rawFormData) to store with its job :
 * any object, an empty one included (a form with no fields, or only constants and passwords, sends
 * {}). Stored, the job can be relaunched under launch validation 'enforce' ; a launch without them
 * (the API, a schedule) stores none. Before, an empty one stored nothing, and such a job could not
 * be relaunched at all.
 *
 * Args:
 *   rawFormData (any): the launch's rawFormData.
 *
 * Returns:
 *   boolean: true when there are form values to store.
 */
export function hasRawFormData(rawFormData) {
  return !!rawFormData && typeof rawFormData === 'object' && !Array.isArray(rawFormData);
}

Job.launch = async function ({
  form,
  formObj = null,
  user,
  credentials = {},
  extravars = {},
  parentId = null,
  rawFormData = {},
  waitForCompletion = false,
  // Set ONLY by the two launch controllers : it means `extravars` came from a request body
  // and must be stripped of reserved keys the form did not declare. The other callers
  // (datasource, schedule, and a multistep launching its own steps) build extravars server
  // side from stored configuration, where a `__x__` key is legitimate and stripping it
  // would break the run.
  fromClient = false,
  // Set ONLY by Job.relaunch : keep the submitter stored in the replayed extravars instead
  // of putting `user` there (see setUserExtravars).
  replay = false,
  // Set ONLY by the MCP server, which resolved and validated the form with the same engine
  // just before : the launch validation below need not run it a second time.
  validated = false,
  // the uploads of the form's file fields (POST /api/v2/job/upload results), keyed by field
  files = {},
  // Set ONLY by the schedule : extravars the SERVER adds (the schedule's own record), merged
  // after the launch validation, so they are neither checked as form output nor replaced
  // by the extravars the server builds under 'enforce'.
  serverExtravars = {},
  // Set ONLY by the launch controller (the form opened with ?storedJob=<id>), the MCP
  // launch_job (a storedJob), a planned run as it fires (Schedule.launch, from the stored
  // job it was planned from ; never a schedule's) and a relaunch (the stored job of the job
  // relaunched) : the stored job the values came from, checked below (lib/storedJobUse.js)
  // before the job keeps it and its last use is recorded.
  storedJobId = null,
  // Set ONLY by a schedule's launch (Schedule.launch) : the schedule that starts it, kept by the
  // job (jobs.schedule_id) for the schedule's Runs tab ; a step of a multistep never names one,
  // its parent job does
  scheduleId = null,
  // how it was started (__ansibleforms__.job.launch, lib/ansibleformsExtravars.js) : set by a
  // caller the others do not tell apart (a relaunch with changes, the MCP server) ; else from
  // replay, scheduleId and storedJobId
  launch = null
}) {
  let creds = credentials; // Alias for backward compatibility internally

  // A step of a multistep arrives with its formObj already built; a real form arrives with
  // a name and is loaded below. The difference matters for the user trim further down, so
  // record it before the load overwrites the distinction.
  const isStep = !!formObj;

  // a formobj can be a full step pushed
  let formConfig = null;
  if (!formObj) {
    // we load it, it's an actual form
    formConfig = await Form.load(user?.roles, form);
    if (formConfig.forms.length == 0) {
      throw new Errors.NotFoundError(`No such form '${form}'`);
    }
    formObj = formConfig.forms[0]; // we take the first one, as it should be the only one
  }

  if (!isStep) rememberFormFields(form, formObj);

  // the check toggle of the form toolbar (lib/checkMode.js) : taken out here, written by the
  // server after the launch validation
  const checkToggle = fromClient && !isStep && takeCheckToggle(extravars, declaredReservedFields(formObj));
  if (checkToggle) assertCheckAllowed(user, formObj);

  // Here rather than in the controller : this is the first point where the FORM is known,
  // and the form is what says which reserved keys it declares as fields. It must run BEFORE
  // pushForminfoToExtravars, which fills a reserved key from the static form property only
  // when the key is absent - so stripping afterwards would be indistinguishable from the
  // form's own value. formObj comes from Form.load(user.roles, ...), so the declarations are
  // read from a form this user is allowed to run.
  if (fromClient) stripReservedExtravars(extravars, formObj);
  // the same gate for the credentials map : only the form's own credential fields
  if (fromClient) creds = stripUndeclaredCredentials(creds, formObj);

  // the field values of a REST launch against the form's rules, as the browser checks them
  if (fromClient && !validated && !isStep) {
    const built = await guardLaunch({ form, formConfig, formObj, user, rawFormData, extravars, files });
    // LAUNCH_VALIDATION=enforce : the job runs what the server built from the validated values
    if (built) {
      extravars = built.extravars;
      creds = built.credentials;
    }
  }

  if (checkToggle) markCheckRun(extravars, formObj);
  if (serverExtravars && typeof serverExtravars === "object") Object.assign(extravars, serverExtravars);
  // marked : in check mode, whatever else set it (a schedule's launch options say their own)
  if (isCheckRun(extravars)) extravars.__check__ = true;

  if (!isStep) setUserExtravars(extravars, user, formObj, replay);
  // what AnsibleForms tells the playbook about the job (__ansibleforms__), built here, never taken
  // from the extravars : a step's starts from its parent's
  setAnsibleformsExtravars(extravars, { form, formObj, parentId, launch: isStep ? "step" : launch ?? (replay ? "relaunch" : scheduleId ? "schedule" : storedJobId ? "stored" : "form") });

  pushForminfoToExtravars(formObj, extravars, creds);

  // the credentials and the runner this job would use, as the user's roles allow them
  await assertLaunchScope(user, jobTypeOf(formObj.type), extravars, creds, formObj.type);

  // the stored job this launch came from, when the user sees it and it is of this form : the job
  // keeps it (jobs.stored_job_id) and its last use is written ; a step of a multistep never names
  // one, its parent job does
  const fromStoredJob = isStep ? null : await storedJobOfLaunch(user, storedJobId, form, formObj);

  // we have form and we have access
  var notifications = formObj.notifications || {};
  // a template form (or awx, its old name) runs an awx job
  var jobtype = jobTypeOf(formObj.type);
  var target = formObj.name;

  if (!target) {
    throw new Errors.ConflictError("Invalid form or step info");
  }

  // create a new job in the database
  // if reuseId is passed, we don't create a new job and continue the existing one (for approve)
  logger.notice(`Launching form ${form}`);
  // the password fields encrypted from here on : the job stores and carries them so, and only its
  // runner gets them opened. A step's come encrypted from its parent, a replay's from its job
  extravars = sealFormPasswords(formObj, extravars, isStep || replay);
  var jobid;
  try {
    jobid = await Job.create(
      new Job({
        form: form,
        target: target,
        user: user.username,
        user_type: user.type,
        status: "running",
        job_type: jobtype,
        parent_id: parentId,
        extravars: JSON.stringify(extravars),
        credentials: JSON.stringify(creds),
        notifications: JSON.stringify(notifications),
        // the stored job it was launched from, checked above ; none for a launch without one
        stored_job_id: fromStoredJob,
        // the schedule that started it ; none for a step, nor a launch of another kind
        schedule_id: isStep ? null : scheduleId,
        // every playbook : its RTE records checkpoints, to resume from after a restart
        resumable: jobtype === "ansible",
        // a dry run says so in the jobs list and on its page
        check_mode: !!extravars.__check__,
      })
    );
  } catch (err) {
    logger.error("Failed to create job", err);
    throw new Errors.ApiError(
      `Failed to create job for form ${form}: ${err.message}`
    );
  }

  logger.debug(`Job id ${jobid} is created`);
  // its trace, when tracing is on (lib/tracing.js) : a step or a node is part of its parent's
  const traceId = await startJobTrace(jobid, parentId);
  withJobId(extravars, jobid);
  // and in the row : what the job shows is what its playbook gets, and a runner that reads the
  // row (an RTE of any version) has the id
  await mysql.do("UPDATE AnsibleForms.`jobs` SET extravars=? WHERE id=?", [JSON.stringify(extravars), jobid])
    .catch((err) => logger.error(`Job ${jobid}: could not store its id in its extravars`, err));

  // launched from a stored job : it was used just now (stored_jobs.last_used_at)
  if (fromStoredJob) await markStoredJobUsed(fromStoredJob, jobid);

  // a re-run of another job (Job.relaunch with failedHostsOnly) : its first output line says
  // of which job and on which hosts, before the approval or the runner writes anything
  // (at most a few lines : what it re-runs, and the names it left out)
  const origin = relaunchOriginLines(extravars).slice(0, MAX_ORIGIN_LINES);
  let order = 0;
  for (const line of origin) {
    order += 1;
    await Job.printJobOutput(line, order > 1 ? "stderr" : "stdout", jobid, order).catch((err) => logger.error(`Job ${jobid}: could not say where it comes from`, err));
  }
  
  // Store raw form data in database if provided (exclude sensitive/irrelevant fields). An empty
  // one is stored too (a form with no fields, or only constants and passwords, sends {}) : its
  // form name alone is what a relaunch under launch validation 'enforce' is built from
  if (hasRawFormData(rawFormData)) {
    try {
      const filteredRawFormData = {};
      
      // Add form name for validation on reload
      filteredRawFormData.__form__ = form;
      
      // Only the user's input : no constants, no passwords (list rows included), no
      // system fields - the same filter the browser applies before it sends them
      Object.assign(filteredRawFormData, filterRawFormDataOf(formObj, rawFormData));

      // Store in database
      const rawFormDataJson = JSON.stringify(filteredRawFormData);
      await mysql.do(
        `UPDATE AnsibleForms.jobs SET raw_form_data = ? WHERE id = ?`,
        [rawFormDataJson, jobid]
      );
      logger.debug(`Raw form data stored to database for job ${jobid} (filtered: constants, passwords, system fields excluded)`);
    } catch (err) {
      logger.error(`Failed to store raw form data for job ${jobid}:`, err);
    }
  }
  
  // Define the execution function
  const executeJob = async () => {
    // Send launch notification
    await Job.sendEventNotification(jobid, 'launch', user);
    
    // the rest is now happening in the background : the approval gate, then the runner,
    // which resolves the credentials itself
    if (jobtype == "ansible" || jobtype == "awx") {
      // outside the request's scope : assertLaunchScope checked the launching user already,
      // and the runner resolves the credentials for the job, whoever's request this is
      return await runWithScope(null, () => dispatch({
        jobId: jobid,
        jobType: jobtype,
        formType: formObj.type,
        extravars,
        credentialMap: creds,
        approval: parentId ? null : formObj.approval, // if multistep: no individual approvals checks
      }));
    }
    if (jobtype == "workflow") {
      // one of the designer's workflows, run as AWX runs it : its nodes jobs of their own
      return await runWorkflow({ Job, form, formObj, user, extravars, credentials: creds, jobid });
    }
    if (jobtype == "multistep") {
      return await Multistep.launch({
        form,
        steps: formObj.steps,
        user,
        extravars,
        credentials: creds,
        jobid,
        counter: null,
        approval: formObj.approval
      });
    }
  };

  // If waitForCompletion is true (multistep), return jobid immediately with a promise to await
  // Otherwise fire and forget - start execution in background and return job ID immediately
  if (waitForCompletion) {
    // the caller (a multistep's step, a workflow's node) waits on it and sees the error, but
    // only this job's own row can say it failed : ended here too, then passed on
    const completionPromise = withTrace(traceId, executeJob).catch(async (err) => {
      await failJobOnError(jobid, err, "Step job");
      throw err;
    });
    return { id: jobid, completionPromise };
  } else {
    withTrace(traceId, executeJob).catch((err) => failJobOnError(jobid, err, "Background job"));
    return { id: jobid };
  }
};

/**
 * Ends a job whose run threw : nothing else ends it, so it would stay running for ever, with
 * nothing in its output to say why. Ended once (endJobStatus leaves a job that has ended
 * already, an RTE's own end or an abort included) ; never throws.
 *
 * Args:
 *   jobid (number): the job.
 *   err (Error): what its run threw.
 *   what (string): how the log names it (Background job, Step job, Approved job).
 *
 * Returns:
 *   Promise<void>: once the job is ended (or the attempt failed, logged).
 */
async function failJobOnError(jobid, err, what) {
  logger.error(`${what} ${jobid} failed:`, err);
  try {
    const order = (await Job.lastOrder(jobid).catch(() => 0)) + 1;
    await Job.endJobStatus(jobid, order, "stderr", "failed", `[ERROR]: ${err?.message || err}`);
  } catch (e) {
    logger.error(`Could not end job ${jobid} as failed: ${e?.message || e}`);
  }
}


Job.continue = async function ({ form, user, credentials = {}, extravars = {}, jobid, comment = null, progress = null, line = null }) {
  const creds = credentials; // Alias for backward compatibility internally
  var formObj;
  // we load it, it's an actual form
  await Job.checkExists(jobid);
  const formConfig = await Form.load(user?.roles, form);
  if (formConfig.forms.length == 0) {
    throw new Errors.NotFoundError(`No such form '${form}'`);
  }
  formObj = formConfig.forms[0]; // we take the first one, as it should be the only one

  pushForminfoToExtravars(formObj, extravars, creds);
  withJobId(extravars, jobid);
  extravars = sealFormPasswords(formObj, extravars, true);

  // console.log(formObj)
  // we have form and we have access
  var jobtype = jobTypeOf(formObj.type);
  var target;
  if (jobtype == "ansible") {
    target = formObj.playbook;
  }
  if (jobtype == "awx") {
    target = formObj.template ?? formObj.job;
  }
  if (jobtype == "multistep") {
    target = formObj.name;
  }
  if (!target) {
    // throw "Invalid form or step info"
    throw new Errors.ConflictError("Invalid form or step info");
  }
  const job = await Job.findById(user, jobid, true);

  var step = job.step;
  var counter = job.counter;
  // who approved it, the quorum reached when it needed several, and what they said
  // (models/approvalVote.model.js)
  await Job.printJobOutput(
    // or the line of an approval that timed out and approves itself (Job.expireApprovals)
    line || voteLine("approve", user.username, comment, progress),
    "stdout",
    jobid,
    ++counter
  );
  // Conditional claim, not a blind update. Job.approve reads the row, sees 'approve' and
  // calls this - so two approvers clicking within the same second (or one double click)
  // both got here and both launched the SAME job: two ansible-playbook processes,
  // interleaved output, and jobs.pid overwritten by whichever started second, so a later
  // abort killed only one of them. Job.abort already uses this pattern.
  const claimed = await mysql.do(
    // and the node continuing it follows it from here
    "UPDATE AnsibleForms.`jobs` SET status='running', tracker=? WHERE id=? AND status='approve'",
    [nodeId, jobid]
  );
  if (!claimed.affectedRows) {
    logger.warning(`Job ${jobid} is no longer awaiting approval, not continuing`);
    return;
  }
  await markJob(jobid, "running");

  // A runner reads the job row, so the row holds the extravars this run continues with, their
  // password fields encrypted (a job that waited since before they were is encrypted now) :
  // pushForminfoToExtravars above may have added what the form gained since the launch.
  await mysql.do("UPDATE AnsibleForms.`jobs` SET extravars=? WHERE id=?", [JSON.stringify(extravars), jobid]);

  // Launch job in background and return immediately
  const executeApprovedJob = async () => {
    if (jobtype == "ansible" || jobtype == "awx") {
      // outside the approver's scope : the job was checked against its submitter's roles
      return await runWithScope(null, () => dispatch({
        jobId: jobid,
        jobType: jobtype,
        formType: formObj.type,
        extravars,
        credentialMap: creds,
        approval: formObj.approval,
        approved: true,
      }));
    }
    if (jobtype == "multistep") {
      return await Multistep.launch({
        form,
        steps: formObj.steps,
        user,
        extravars,
        credentials: creds,
        jobid,
        counter: ++counter,
        approval: formObj.approval,
        fromStep: step,
        approved: true
      });
    }
  };

  // Fire and forget - execute in background ; a run that throws ends the job as failed, or it
  // would stay running (approved, claimed by this node) with no word in its output
  executeApprovedJob().catch((err) => failJobOnError(jobid, err, "Approved job"));

  return { id: jobid };
};
/**
 * Whether this user may relaunch this job of this form : the form allows it
 * (allowRelaunch) and the user's roles grant
 * allowJobRelaunch. Shared by the plain replay, the raw form data read and the relaunch
 * with changes, so they can never disagree.
 */
function assertRelaunchable(job, formObj, user) {
  // Job.findById also hands a non-owner every job waiting for approval (so it can be
  // approved) : that is not a licence to read its form data or launch it again under
  // another name. Only the owner, an admin, or a role with manageAllJobs may ; seeing every
  // job (showAllJobLogs) is watching them, not launching them again.
  const managesAll = managesAllJobs(user);
  if (!managesAll && !(job.user === user?.username && (job.user_type ?? user?.type) === user?.type)) {
    throw new Errors.AccessDeniedError(`You can only relaunch your own jobs`);
  }
  if (formObj.allowRelaunch === false) {
    throw new Errors.AccessDeniedError(`Form '${job.form}' has job relaunch disabled`);
  }
  if (!user?.options?.allowJobRelaunch) {
    throw new Errors.AccessDeniedError(`You do not have permission to relaunch jobs. Contact your administrator to enable the 'allowJobRelaunch' role option.`);
  }
}

/** Launched by an admin-level schedule, as the Schedule Service : no form values of its own. */
function launchedBySchedule(job) {
  return job?.user_type === 'schedule' && !job?.raw_form_data;
}

/**
 * A schedule's job replayed as it ran, under 'enforce' too : only for who may manage schedules
 * (an admin, or allowScheduledJobs). The replay keeps the schedule's own extravars, reserved keys
 * included, which 'enforce' would otherwise keep from anyone else who sees every job.
 */
function replaysSchedule(job, user) {
  return launchedBySchedule(job) && ((user?.roles || []).includes("admin") || !!user?.options?.allowScheduledJobs);
}

/** An error the MCP server passes on with its own code (tools.js wrap) and the details. */
function codedError(ErrorClass, message, code, details = {}) {
  const err = new ErrorClass(message);
  err.code = code;
  err.details = details;
  return err;
}

/**
 * A wizard job's stored step drafts with the changes laid over them, for a relaunch : the
 * changes are given per step, as the browser's drafts are, and a step changed is walked again
 * even when the job skipped it.
 *
 * Args:
 *   formObj (object): the wizard form.
 *   stored (object): the job's raw form data ({ __wizard__: true, drafts, skipped }).
 *   values (object): the changes, { <step>: { <field>: value } }.
 *
 * Returns:
 *   object: the raw form data to validate.
 */
function wizardRelaunchData(formObj, stored, values) {
  const plain = (o) => o && typeof o === "object" && !Array.isArray(o);
  const steps = formObj.wizard.filter((s) => s && !s.summary && s.subform).map((s) => s.name || s.subform);
  if (values != null && !plain(values)) {
    throw codedError(Errors.BadRequestError, `'${formObj.name}' is a wizard form ; its changes are given per step (${steps.join(", ")})`, 'invalid_request');
  }
  const drafts = { ...(plain(stored.drafts) ? stored.drafts : {}) };
  const skipped = { ...(plain(stored.skipped) ? stored.skipped : {}) };
  for (const [name, v] of Object.entries(values || {})) {
    if (!steps.includes(name)) {
      throw codedError(Errors.BadRequestError, `'${formObj.name}' is a wizard form ; its changes are given per step (${steps.join(", ")}), not: ${name}`, 'invalid_request', { steps });
    }
    if (!plain(v)) throw codedError(Errors.BadRequestError, `The changes of step '${name}' are an object of its fields`, 'invalid_request');
    drafts[name] = { ...(plain(drafts[name]) ? drafts[name] : {}), ...v };
    delete skipped[name];
  }
  return { __wizard__: true, drafts, skipped };
}

/**
 * Relaunch a job with some fields changed : the stored raw form data, with `values` laid
 * over it, goes through the form engine again - resolved, validated, the extravars built
 * by the server - as a NEW launch by `user` (ansibleforms_user is the caller, not the
 * original submitter ; a plain Job.relaunch replays the stored extravars instead).
 *
 * Passwords are never stored and never reused, so a form with a password field anywhere -
 * its subforms included - cannot be relaunched this way : the data lost the password. The uploads of file fields are reused (verified
 * again). A wizard form goes through the engine step by step from the step drafts the job
 * stored, the changes given per step (`{ <step>: { <field>: value } }`) laid over them, a step
 * changed no longer skipped ; a wizard job that did not store its drafts (launched before 7)
 * is refused. Neither can a job from before raw form data was stored be relaunched with
 * changes.
 *
 * @param {object} args
 * @param {boolean} [args.preview]  resolve and build only : { form, extravars (passwords
 *   masked), credentials, payloadHash, warnings } - nothing is launched
 * @param {string} [args.expectedPayloadHash]  refuse when the payload differs (payload_mismatch)
 */
Job.relaunchWithValues = async function ({ user, id, values = {}, verbose = false, preview = false, expectedPayloadHash, failedHostsOnly = false, fromFailedNode = false, check = false }) {
  const job = await Job.findById(user, id, true); // not log-safe : the stored passwords are needed
  const formConfig = await Form.load(user?.roles, job.form);
  const formObj = formConfig.forms?.[0];
  if (!formObj) {
    throw new Errors.NotFoundError(`Form '${job.form}' not found or you don't have access to it`);
  }
  assertRelaunchable(job, formObj, user);
  if (verbose && !user?.options?.allowVerboseMode) {
    throw new Errors.AccessDeniedError(`You do not have permission to run jobs in verbose mode.`);
  }
  // asked as a dry run (lib/checkMode.js) ; one that was a dry run stays one without asking
  if (check) assertCheckAllowed(user, formObj);
  const changed = !!values && Object.keys(values).length > 0;
  // a re-run on the failed hosts : the same relaunch, its limit restricted to them (the
  // extravars the server adds after the launch validation, so never taken for form output)
  // or a workflow relaunched from its failed node : the nodes that succeeded carried over
  const rerun = preview ? null : await relaunchExtras(job, formObj, { failedHostsOnly, fromFailedNode });
  // a dry run relaunched is a dry run : its extravars are built anew here, the toggle is not in them
  const ranWith = safeParse(job.extravars, {}, `job.extravars id=${id}`) || {};
  const dryRun = carriedCheck(ranWith);
  if (check) {
    if (ranWith.__diff__ !== undefined) dryRun.__diff__ = ranWith.__diff__;
    markCheckRun(dryRun, formObj);
  }
  const checkMode = dryRun.__check__ === true || ranWith.__check__ === true;
  const serverExtravars = { ...dryRun, ...(rerun?.extravars || {}) };

  // no changes, and the form is not enforced : a replay of the job as it ran - its stored
  // extravars, on the server, as a relaunch always was (passwords included, they never leave
  // the server ; the preview masks them). The same for a job an admin-level schedule launched,
  // even under 'enforce' : its extravars are the schedule's own, set in the settings and built
  // on the server, never a client's, and it has no form values to validate (#1063)
  if (!changed && (launchValidationMode(formObj) !== 'enforce' || replaysSchedule(job, user))) {
    const storedExtravars = safeParse(job.extravars, {}, `job.extravars id=${id}`) || {};
    assertPasswordsReadable(id, storedExtravars);
    delete storedExtravars.__verbose__;
    const credentials = safeParse(job.credentials, {}, `job.credentials id=${id}`) || {};
    const payloadHash = sha256({ form: job.form, extravars: storedExtravars, credentials });
    if (expectedPayloadHash && expectedPayloadHash !== payloadHash) {
      throw codedError(Errors.ConflictError, 'The payload differs from the one that was previewed - preview again and have it confirmed.',
        'payload_mismatch', { expectedPayloadHash, payloadHash });
    }
    if (preview) {
      // masked with the form just loaded - by definition - and then by key name
      const byDefinition = maskPasswords(maskSealed(storedExtravars), maskableFields(formObj), formObj.subforms || []);
      const masked = safeParse(Helpers.logSafe(JSON.stringify(byDefinition)), {}, `masked extravars id=${id}`);
      return { form: job.form, replayed: true, checkMode, extravars: masked, credentials, payloadHash, warnings: [] };
    }
    const replayed = await replayJob(user, job, verbose, serverExtravars);
    return { ...replayed, replayed: true, payloadHash, warnings: [], ...(rerun?.answer || {}) };
  }

  // otherwise through the form engine : resolved, validated, the extravars built here
  const stored = job.raw_form_data ? safeParse(job.raw_form_data, null, `job.raw_form_data id=${id}`) : null;
  // a wizard is checked from its stored step drafts, and only when the job stored them (a
  // wizard job launched before 7 stored its merged output)
  const wizard = Array.isArray(formObj.wizard) && formObj.wizard.length > 0;
  if (wizard && stored && stored.__wizard__ !== true) {
    throw codedError(Errors.BadRequestError, `'${job.form}' is a wizard form ; this job did not store its step drafts, so it cannot be ${changed ? 'relaunched with changes' : 'checked under launch validation \'enforce\''}`, 'unsupported');
  }
  if (!stored) {
    const why = launchedBySchedule(job)
      ? 'it was launched by a schedule, which runs with its own extra vars and no form values'
      : 'it was launched before form values were stored with a job';
    throw codedError(Errors.BadRequestError, `Job ${id} cannot be relaunched with changes: ${why}. Relaunch it without changes instead.`, 'no_form_data');
  }
  if (stored.__form__ && stored.__form__ !== job.form) {
    throw new Errors.BadRequestError(`Cannot relaunch: saved data is from form '${stored.__form__}', not '${job.form}'.`);
  }
  const { __form__, ...raw } = stored; // eslint-disable-line no-unused-vars
  // read for the uploads only - never for a password
  const storedExtravars = safeParse(job.extravars, {}, `job.extravars id=${id}`) || {};
  const files = {};
  for (const f of formObj.fields || []) {
    if (f?.type !== 'file' || !f.name) continue;
    const upload = readModelPath(storedExtravars, [].concat(f.model || f.name)[0]);
    if (upload && typeof upload === 'object') files[f.name] = upload;
  }
  const rawFormData = wizard ? wizardRelaunchData(formObj, raw, values) : { ...raw, ...(values || {}) };
  const result = await validateLaunch({
    // no extravars : a password is never taken from the stored data here
    formConfig, formObj, user, rawFormData, extravars: {}, files,
    uploadPath: appConfig.uploadPath,
    services: createFormServices({ user, formConfig, formObj, deps: { Expression, Query, resolveFormQuery } }),
    allRows: true,
  });
  // a password is never stored in the form data, so a password field the form SHOWS - at the
  // top or in a row - lost its value : that cannot be relaunched from the data. One its
  // dependencies hide is not needed, and does not stand in the way.
  if (result.passwordsVisible?.length) {
    throw codedError(Errors.BadRequestError,
      `Job ${id} cannot be relaunched ${changed ? 'with changes' : 'under launch validation \'enforce\''}: its password field(s) ${result.passwordsVisible.join(', ')} are shown and passwords are never stored ; launch the form again and enter them`,
      'unsupported', { passwordFields: result.passwordsVisible });
  }
  if (!result.ok) {
    throw codedError(Errors.ValidationError,
      `Job ${id} cannot be relaunched with these values - ${describeLaunchErrors(result.errors)}`,
      'form_incomplete', result.errors);
  }
  const { extravars, credentials } = result.payload;
  delete extravars.__verbose__;
  const payloadHash = sha256({ form: job.form, extravars, credentials });
  if (expectedPayloadHash && expectedPayloadHash !== payloadHash) {
    throw codedError(Errors.ConflictError, 'The payload differs from the one that was previewed - preview again and have it confirmed.',
      'payload_mismatch', { expectedPayloadHash, payloadHash });
  }
  if (preview) {
    return {
      form: job.form,
      // a form's own check may differ with the values given
      checkMode: dryRun.__check__ === true || extravars.__check__ === true || formObj.check === true,
      extravars: maskPasswords(extravars, maskableFields(formObj), formObj.subforms || []),
      credentials,
      payloadHash,
      warnings: result.warnings,
    };
  }
  if (job.status == "running" || job.status == "paused" || job.abort_requested) {
    throw new Errors.ConflictError(`Job ${id} is not in a status to be relaunched (status=${job.status})`);
  }
  if (verbose) extravars.__verbose__ = true;
  logger.notice(`Relaunching job ${id} with form ${job.form}, with ${Object.keys(values || {}).length} changed field(s)`);
  const launched = await Job.launch({
    form: job.form, user, credentials, extravars, rawFormData, fromClient: true, validated: true, serverExtravars, launch: "relaunch",
    // launched from a stored job : so is its relaunch, with or without changes, as a launch of
    // the form after Load is with values changed. Checked again as the relauncher (a stored job
    // deleted since, or not theirs to see, is skipped) before the new job keeps it and its last
    // use is written (lib/storedJobUse.js)
    storedJobId: job.stored_job_id ?? null,
  });
  await Job.sendEventNotification(id, 'relaunch', user);
  return { ...launched, payloadHash, warnings: result.warnings, ...(rerun?.answer || {}) };
};

/**
 * Relaunch a job as it ran. A form under launch validation 'enforce' goes through the form
 * engine instead (relaunchWithValues without changes) : its stored extravars are not
 * trusted as they are, and a password field it shows makes it refuse.
 *
 * Args:
 *   user (object): who relaunches it.
 *   id (number): the job.
 *   verbose (boolean): run it verbose (allowVerboseMode).
 *   options (object): { failedHostsOnly } : re-run it on the hosts it failed on only (an ended
 *     playbook job, or an AWX, AAP or Ascender template job) - the same relaunch, its limit
 *     restricted to them (rerunExtravars).
 *
 * Returns:
 *   Promise<object>: { id } of the new job, with failedHosts for a re-run on them, or
 *     fromFailedNode.
 *
 * Raises:
 *   AccessDeniedError: the user may not relaunch it.
 *   BadRequestError: failedHostsOnly for a job that has no failed hosts, or cannot be re-run on
 *     them (code NO_FAILED_HOSTS) ; fromFailedNode for a job that cannot be relaunched from it
 *     (code NOT_FROM_FAILED_NODE).
 *   ConflictError: the job is still running.
 */
Job.relaunch = async function (user, id, verbose, { failedHostsOnly = false, fromFailedNode = false } = {}) {
  const job = await Job.findById(user, id, true);
  const formConfig = await Form.load(user?.roles, job.form);
  const formObj = formConfig.forms?.[0];
  if (!formObj) {
    throw new Errors.NotFoundError(`Form '${job.form}' not found or you don't have access to it`);
  }
  assertRelaunchable(job, formObj, user);
  if (launchValidationMode(formObj) === 'enforce') {
    return Job.relaunchWithValues({ user, id, values: {}, verbose, failedHostsOnly, fromFailedNode });
  }
  const rerun = await relaunchExtras(job, formObj, { failedHostsOnly, fromFailedNode });
  if (!rerun) return replayJob(user, job, verbose);
  const launched = await replayJob(user, job, verbose, rerun.extravars);
  return { ...launched, ...rerun.answer };
};

/**
 * The replay itself : the stored extravars, credentials and raw form data, launched again.
 *
 * Args:
 *   user (object): who relaunches it.
 *   job (object): the job (findById, not log safe).
 *   verbose (boolean): run it verbose.
 *   serverExtravars (object): what the server adds (a re-run's limit, rerunExtravars).
 *
 * Returns:
 *   Promise<object>: { id } of the new job.
 */
async function replayJob(user, job, verbose, serverExtravars = {}) {
  const id = job.id;
  var extravars = {};
  var credentials = {};
  var rawFormData = {};
  if (job.extravars) {
    extravars = safeParse(job.extravars, {}, `job.extravars id=${id}`);
  }
  // a replay of a re-run is a relaunch of that job : it runs on the same hosts (its limit is
  // kept), it is no re-run of the job before it
  delete extravars["__relaunchOf__"];
  // The stored extravars carry whatever the ORIGINAL launch used, __verbose__ included, so
  // a user without allowVerboseMode could relaunch a verbose job (or any job in 'approve',
  // which findById exposes to everyone) and get -vvv output. The controller checks the
  // ?verbose= query parameter; it never looked at what was already in the row.
  delete extravars["__verbose__"];
  if (verbose) {
    if (!user.options?.allowVerboseMode) {
      throw new Errors.AccessDeniedError(`You do not have permission to run jobs in verbose mode.`);
    }
    extravars["__verbose__"] = true;
  }
  if (job.credentials) {
    credentials = safeParse(job.credentials, {}, `job.credentials id=${id}`);
  }
  if (job.raw_form_data) {
    rawFormData = safeParse(job.raw_form_data, {}, `job.raw_form_data id=${id}`);
    logger.debug(`Retrieved raw form data for relaunch with ${Object.keys(rawFormData).length} fields`);
  }
  if (job.status != "running" && job.status != "paused" && !job.abort_requested) {
    assertPasswordsReadable(id, extravars);
    logger.notice(`Relaunching job ${id} with form ${job.form}`);
    const result = await Job.launch({
      form: job.form,
      user,
      credentials,
      extravars,
      rawFormData,
      replay: true,
      serverExtravars,
      // launched from a stored job : so is its relaunch. Checked again as the relauncher (a
      // stored job deleted since, or not theirs to see, is skipped) before the new job keeps it
      // and its last use is written (lib/storedJobUse.js)
      storedJobId: job.stored_job_id ?? null,
    });
    // Send relaunch notification
    await Job.sendEventNotification(id, 'relaunch', user);
    return result;
  } else {
    throw new Errors.ConflictError(
      `Job ${id} is not in a status to be relaunched (status=${job.status})`
    );
  }
}

// ─── what a relaunch adds ─────────────────────────────────────────────────────

/**
 * What a relaunch adds to the job it launches : a re-run on the failed hosts (rerunExtravars),
 * or a workflow relaunched from its failed node (__relaunchOf__ with scope failedNode : the run
 * carries the nodes that succeeded over, models/workflowRun.js ; an Ascender workflow job is
 * relaunched with Ascender's own `nodes: failed`, on the runner it ran on).
 *
 * Args:
 *   job (object): the job relaunched.
 *   formObj (object): its form.
 *   options (object): { failedHostsOnly, fromFailedNode } - one of them at most.
 *
 * Returns:
 *   Promise<object|null>: { extravars (what the server adds), answer (what the call answers
 *     beside the id) } ; null for a plain relaunch.
 *
 * Raises:
 *   BadRequestError: both asked ; failedHostsOnly without failed hosts (NO_FAILED_HOSTS) ;
 *     fromFailedNode for a job that cannot be relaunched from it (NOT_FROM_FAILED_NODE).
 */
async function relaunchExtras(job, formObj, { failedHostsOnly = false, fromFailedNode = false } = {}) {
  if (failedHostsOnly && fromFailedNode) {
    throw new Errors.BadRequestError("Relaunch on the failed hosts or from the failed node, not both");
  }
  if (failedHostsOnly) {
    const rerun = await rerunExtravars(job);
    return { extravars: rerun.extravars, answer: { failedHosts: rerun.hosts } };
  }
  if (!fromFailedNode) return null;
  const check = await Job.fromFailedNodeOf(job, formObj);
  if (!check?.ok) {
    throw Object.assign(
      new Errors.BadRequestError(`Job ${job.id} cannot be relaunched from its failed node (${check?.reason || "not a workflow job"})`),
      { code: "NOT_FROM_FAILED_NODE", reason: check?.reason || "unsupported" }
    );
  }
  const ascender = job.job_type === "awx";
  const extravars = { __relaunchOf__: { id: Number(job.id), scope: "failedNode", ...(ascender ? { awxId: job.awx_id } : {}) } };
  // an Ascender workflow job is relaunched where it ran : that Ascender knows its job
  if (ascender && job.runner) extravars.__runner__ = job.runner;
  return { extravars, answer: { fromFailedNode: true } };
}

/**
 * Whether a workflow job can be relaunched from its failed node : one of the designer's
 * workflows that failed, kept its nodes, and runs the same workflow now (lib/workflowRelaunch.js
 * fromFailedNodeCheck) ; or an Ascender workflow job that failed with a node that succeeded
 * (Ascender carries it over itself). A multistep, an AWX or AAP workflow job, a nested
 * workflow's own job : none.
 *
 * Args:
 *   job (object): the job (job_type, status, parent_id, runner_kind, awx_id, awx_workflow).
 *   formObj (object): its form (workflow : the workflow it runs).
 *
 * Returns:
 *   Promise<object|null>: { ok, reason } ; null when the job is no such workflow job at all.
 */
Job.fromFailedNodeOf = async function (job, formObj) {
  if (!job || job.parent_id) return null;
  // an Ascender workflow job : its graph says whether a node failed and one succeeded
  if (job.job_type === "awx") {
    const graph = typeof job.awx_workflow === "string" ? safeParse(job.awx_workflow, null, `job.awx_workflow id=${job.id}`) : job.awx_workflow;
    if (job.runner_kind !== "ascender" || !job.awx_id || !Array.isArray(graph?.nodes)) return null;
    if (job.status !== "failed") return { ok: false, reason: "not_failed" };
    if (!graph.nodes.some((n) => ["failed", "error", "canceled"].includes(n.status))) return { ok: false, reason: "no_failed_node" };
    if (!graph.nodes.some((n) => n.status === "successful")) return { ok: false, reason: "nothing_carried" };
    return { ok: true, reason: "" };
  }
  if (job.job_type !== "workflow") return null;
  const hashThen = (await mysql.do("SELECT workflow_hash FROM AnsibleForms.`jobs` WHERE id=?", [job.id]))?.[0]?.workflow_hash || null;
  const rows = await mysql.do("SELECT node, status, elapsed, node_job_id, carried, artifacts FROM AnsibleForms.`workflow_node_runs` WHERE job_id=?", [job.id]);
  // the workflow as the form names it now : unreadable (gone, two of that name) is a change
  let hashNow = null;
  try {
    hashNow = workflowHash((await findWorkflow(formObj?.workflow)).workflow);
  } catch (err) {
    logger.debug(`Job ${job.id}: its workflow cannot be read now (${err.message})`);
  }
  return fromFailedNodeCheck({ status: job.status, rows, hashThen, hashNow });
};

// ─── a re-run on the failed hosts ─────────────────────────────────────────────

// the runner kinds whose jobs re-run on their failed hosts : an RTE, through a limit file ;
// AWX, AAP and Ascender, through their own relaunch (`hosts: failed`)
const FAILED_HOSTS_KINDS = new Set(["awx", "aap", "ascender"]);

/**
 * The hosts a job failed on (failed tasks, or unreachable), when it can be re-run on them : an
 * ended playbook job (its events, else the PLAY RECAP of its output), or an ended AWX, AAP or
 * Ascender job template job (its job host summaries, else its stored events). A workflow, a
 * multistep, a step of one, a Jenkins, Semaphore or Rundeck job : none.
 *
 * Args:
 *   job (object): the job row (job_type, status, runner, runner_kind, awx_id, awx_workflow,
 *     parent_id, abort_requested).
 *
 * Returns:
 *   Promise<string[]|null>: the hosts, sorted ([] when none failed) ; null when the job cannot be
 *     re-run on its failed hosts at all.
 */
Job.failedHostsOf = async function (job) {
  if (!job || job.parent_id) return null;
  if (job.status === "running" || job.status === "approve" || job.status === "paused" || job.abort_requested) return null;
  const isPlaybook = job.job_type === "ansible";
  const awxWorkflow = job.awx_workflow && (typeof job.awx_workflow === "object" || String(job.awx_workflow) !== "null");
  const isTemplate = job.job_type === "awx" && FAILED_HOSTS_KINDS.has(job.runner_kind) && !!job.awx_id && !awxWorkflow;
  if (!isPlaybook && !isTemplate) return null;
  // an AWX job : its job host summaries, as AWX's own relaunch picks the hosts
  if (isTemplate) {
    try {
      const runner = job.runner ? await Runner.findByName(job.runner) : null;
      if (runner) {
        const { default: Awx } = await import("../runners/awx/api.js");
        return await Awx.failedHosts(runner, job.awx_id);
      }
    } catch (err) {
      logger.warning(`Job ${job.id}: could not read its failed hosts from ${job.runner_kind}, taking its stored events (${err.message})`);
    }
  }
  // the events that say a host failed, and the recap's counts (lib/failedHosts.js)
  const rows = await mysql.do(
    "SELECT `order`, type, host, data FROM AnsibleForms.`job_events` WHERE job_id=? AND type IN ('stats','failed','unreachable','ignored') ORDER BY `order`",
    [job.id]
  );
  if (rows?.length) {
    return hostsFromEvents(rows.map((r) => ({ ...r, data: r.type === "stats" ? safeParse(r.data, null, `job_events stats id=${job.id}`) : null })));
  }
  // a job from before the events : its PLAY RECAP lines, from the last record that holds one
  if (!isPlaybook) return [];
  const recap = await mysql.do(
    "SELECT output FROM AnsibleForms.`job_output` WHERE job_id=? AND `order` >= (SELECT COALESCE(MAX(`order`), 0) FROM AnsibleForms.`job_output` WHERE job_id=? AND output LIKE '%PLAY RECAP%') ORDER BY `order`",
    [job.id, job.id]
  );
  return hostsFromRecap((recap || []).map((r) => r.output).join("\n"));
};

/**
 * Every host an ended job ran on, failed or not : its recap's hosts (the `stats` event) and the
 * hosts its events name, else its PLAY RECAP lines ; for an AWX, AAP or Ascender job, how many
 * its job host summaries count. Tells a job that failed on some hosts from one that failed on all
 * it had (lib/failedHosts.js rerunDiffers).
 *
 * Args:
 *   job (object): the job (id, job_type, runner, runner_kind, awx_id).
 *
 * Returns:
 *   Promise<string[]|number|null>: the hosts, or their count (AWX), null when not known.
 */
Job.ranHostsOf = async function (job) {
  try {
    if (job.job_type === "awx") {
      const runner = job.runner ? await Runner.findByName(job.runner) : null;
      if (!runner || !job.awx_id) return null;
      const { default: Awx } = await import("../runners/awx/api.js");
      return await Awx.hostCount(runner, job.awx_id);
    }
    // the last recap of its events : every host it counted
    const hostsRun = new Set();
    const stats = await mysql.do(
      "SELECT data FROM AnsibleForms.`job_events` WHERE job_id=? AND type='stats' ORDER BY `order` DESC LIMIT 1",
      [job.id]
    );
    const data = stats?.length ? safeParse(stats[0].data, null, `job_events stats id=${job.id}`) : null;
    if (data && typeof data === "object") {
      for (const [host, counts] of Object.entries(data)) if (counts && typeof counts === "object") hostsRun.add(host);
    }
    // and the hosts its events name : without a recap, or left out by a resume (they had failed)
    const named = await mysql.do(
      "SELECT DISTINCT host FROM AnsibleForms.`job_events` WHERE job_id=? AND host IS NOT NULL AND host <> ''",
      [job.id]
    );
    for (const { host } of named || []) if (host) hostsRun.add(host);
    if (hostsRun.size) return [...hostsRun];
    // a job from before the events : its PLAY RECAP lines
    const recap = await mysql.do(
      "SELECT output FROM AnsibleForms.`job_output` WHERE job_id=? AND `order` >= (SELECT COALESCE(MAX(`order`), 0) FROM AnsibleForms.`job_output` WHERE job_id=? AND output LIKE '%PLAY RECAP%') ORDER BY `order`",
      [job.id, job.id]
    );
    const hosts = ranHostsFromRecap((recap || []).map((r) => r.output).join("\n"));
    return hosts.length ? hosts : null;
  } catch (err) {
    logger.warning(`Job ${job.id}: could not read the hosts it ran on (${err.message})`);
    return null;
  }
};

/**
 * What a job can be relaunched as, for the job page's Relaunch menu : its failed hosts when it
 * can be re-run on them, and for a workflow job whether it can be relaunched from its failed node. Read when the job has ended ; nothing for a user who may not relaunch it.
 *
 * Args:
 *   user (object): who asks.
 *   id (number): the job.
 *
 * Returns:
 *   Promise<object>: { failedHosts : the host names, or null when there is no such choice ;
 *     fromFailedNode : whether a workflow job can be relaunched from its failed node }.
 *
 * Raises:
 *   AccessDeniedError: the user may not see the job, or may not relaunch it.
 *   NotFoundError: there is no such job, or its form is gone.
 */
Job.relaunchOptions = async function (user, id) {
  await Job.checkExists(id);
  const rows = await mysql.do(
    "SELECT id, form, status, user, user_type, job_type, runner, runner_kind, awx_id, awx_workflow, parent_id, abort_requested FROM AnsibleForms.`jobs` WHERE id=?",
    [id]
  );
  const job = rows?.[0];
  if (!job) throw new Errors.NotFoundError(`Job ${id} not found`);
  const formConfig = await Form.load(user?.roles, job.form);
  const formObj = formConfig.forms?.[0];
  if (!formObj) throw new Errors.NotFoundError(`Form '${job.form}' not found or you don't have access to it`);
  // the same rule as the relaunch itself : the owner, or who manages every job
  assertRelaunchable(job, formObj, user);
  const hosts = await Job.failedHostsOf(job);
  // a re-run on the failed hosts that is a full relaunch (one host, or every host failed) is no
  // choice of its own : none offered
  const all = hosts?.length ? await Job.ranHostsOf(job) : null;
  // a workflow job : whether it can be relaunched from its failed node (an ended one only)
  const ended = job.status !== "running" && job.status !== "approve" && job.status !== "paused" && !job.abort_requested;
  const fromNode = ended ? await Job.fromFailedNodeOf(job, formObj) : null;
  return { failedHosts: rerunDiffers(hosts, all) ? hosts : null, fromFailedNode: !!fromNode?.ok };
};

/**
 * The extravars a re-run on the failed hosts adds to the relaunch : the hosts (__limitHosts__,
 * which the RTE writes to its limit file), the job's own limit as lines of that file
 * (__limitWithin__), the limit an RTE of an earlier release runs with instead (__limit__), and
 * where the job comes from (__relaunchOf__ : the job, and for AWX its job to relaunch, on the
 * runner it ran on).
 *
 * Args:
 *   job (object): the job re-run (its stored extravars a JSON text).
 *
 * Returns:
 *   Promise<object>: { extravars, hosts }.
 *
 * Raises:
 *   BadRequestError: the job cannot be re-run on its failed hosts, or none failed (code
 *     NO_FAILED_HOSTS).
 */
async function rerunExtravars(job) {
  const failed = await Job.failedHostsOf(job);
  if (!failed?.length) {
    throw Object.assign(new Errors.BadRequestError(`Job ${job.id} has no failed hosts to re-run`), { code: "NO_FAILED_HOSTS" });
  }
  const stored = safeParse(job.extravars, {}, `job.extravars id=${job.id}`) || {};
  // a re-run of a re-run : within the hosts and the limit of the one before
  const previous = Array.isArray(stored.__limitHosts__) ? stored.__limitHosts__ : null;
  const limit = previous ? stored.__limitWithin__ || [] : stored.__limit__ || "";
  const { hosts, within, skipped } = rerunLimit(failed, limit, previous);
  if (!hosts.length) {
    throw Object.assign(new Errors.BadRequestError(`Job ${job.id} has no failed hosts that can be re-run${skipped.length ? `: ${skipped.join(", ")} read as patterns` : ""}`), { code: "NO_FAILED_HOSTS" });
  }
  const awx = job.job_type === "awx";
  const extravars = {
    __limitHosts__: hosts,
    __limitWithin__: within,
    __limit__: fallbackLimit(hosts, within),
    __relaunchOf__: { id: Number(job.id), scope: "failedHosts", ...(skipped.length ? { skipped } : {}), ...(awx ? { awxId: job.awx_id } : {}) },
  };
  // an AWX job is relaunched where it ran : that AWX knows its job
  if (awx && job.runner) extravars.__runner__ = job.runner;
  return { extravars, hosts };
}

/**
 * The output lines a re-run starts with : of which job it is a re-run, and on which hosts ; and
 * the failed hosts left out (their names are patterns to ansible).
 *
 * Args:
 *   extravars (object): the new job's extravars.
 *
 * Returns:
 *   string[]: the lines, none for a job that is no re-run.
 */
function relaunchOriginLines(extravars) {
  const origin = extravars?.__relaunchOf__;
  if (!origin || typeof origin !== "object" || origin.scope !== "failedHosts") return [];
  const hosts = Array.isArray(extravars.__limitHosts__) ? extravars.__limitHosts__ : [];
  const lines = [`ok: [Re-run of job ${origin.id} on its ${hosts.length} failed host(s): ${hosts.join(", ")}]`];
  if (Array.isArray(origin.skipped) && origin.skipped.length) {
    lines.push(`[WARNING]: not re-run, ansible reads their names as patterns: ${origin.skipped.join(", ")}`);
  }
  return lines;
}

/**
 * Approves a job waiting for approval. The vote is kept first, with its comment, one per user and
 * round (models/approvalVote.model.js). An approval that needs several approvers (its required)
 * keeps waiting until that many distinct users approved, as Ascender's quorum ; then, or at once
 * for one approver, a workflow runs on from its approval node and any other job is continued
 * (Job.continue).
 *
 * Args:
 *   user (object): who approves ; one of the approval's roles, or an admin.
 *   id (number|string): the job.
 *   comment (any): what the approver says with it, optional.
 *   onBehalfOf (string|null): the user the approver votes for as their delegate (type/username),
 *     when they stand in for several ; none : chosen (voterFor).
 *   options (object): { via : where the vote came from when not the app ("Slack", its button
 *     through lib/slackSocket.js), said in the job's output }.
 *
 * A delegate (models/approvalDelegation.model.js) votes for a user they stand in for when the
 * stage names that user and not them : one vote per user and round, whoever gives it, said
 * "approved by john, for ldap/maria".
 *
 * An approval of several stages (lib/approvalStages.js) runs them in order : the quorum of the
 * stage running reached, the next one starts (a round of its own, its notification) and the job
 * keeps waiting ; the last one reached, the job runs on. Who approved a stage before is no
 * approver of a later one, unless the approval allows it (allowSameApprover).
 *
 * Returns:
 *   Promise<object|undefined>: { id } once the job runs on ; { id, waiting: true, approvals,
 *     required } while the quorum is not reached ; { id, waiting: true, stage, stages } once the
 *     next stage started ; undefined when another approval moved it on a moment before.
 *
 * Raises:
 *   AccessDeniedError: the user may not approve it (not an approver of the stage running, their
 *     own job, or a stage they approved before).
 *   ConflictError: the job is not, or no longer, waiting for approval, or the user already voted
 *     on this approval (code ALREADY_VOTED).
 */
Job.approve = async function (user, id, comment = null, onBehalfOf = null, { via = null } = {}) {
  const job = await Job.findById(user, id, true);
  // the vote's line in the job's output : who, for whom, where (", in Slack"), the stage, the count
  const lineOf = (said, progress, forWhom) => voteLine("approve", user.username, said, progress, forWhom, via, through);

  var approval = safeParse(job.approval, null, `job.approval id=${id}`);
  // the stage the job waits on, whatever the shape it keeps its approval in
  const stage = currentOf(approval);
  // who the vote counts for : the approver, or a user they stand in for (and the group or role
  // that delegation reached them through)
  let forWhom = null;
  let through = null;
  if (approval) {
    try {
      const pick = await voterFor(user, job, approval, stage, onBehalfOf);
      forWhom = pick?.ref || null;
      through = pick?.through || null;
      logger.notice(`Approve allowed for user ${user.username}${forWhom ? `, for ${forWhom}` : ""}`);
    } catch (err) {
      logger.warning(`Approve denied for user ${user.username}`);
      throw err instanceof Errors.AccessDeniedError ? new Errors.AccessDeniedError(`Approve denied for user ${user.username}`) : err;
    }
    // four eyes : who launched the job does not approve it themselves, unless the form's approval
    // allows it (allowSelf: true). An admin approves any job, their own included. Rejecting one's
    // own job (withdrawing it) stays allowed.
    const ownJob = job.user === user?.username && (job.user_type || "local") === (user?.type || "local");
    if (ownJob && approval.allowSelf !== true && !user?.roles?.includes("admin")) {
      logger.warning(`Approve denied for user ${user.username}: the job is their own`);
      // its code lets the controller say it in the approver's language
      throw Object.assign(new Errors.AccessDeniedError(i18n.t(null, "jobs.cantApproveOwnJob")), { code: "OWN_JOB" });
    }
    // four eyes across the stages : who approved a stage before approves no later one, unless the
    // approval allows it (allowSameApprover: true) ; an admin may, as for their own job
    if (
      stage?.staged &&
      approval.allowSameApprover !== true &&
      !user?.roles?.includes("admin") &&
      (await ApprovalVote.approvedIn(id, passedRounds(approval), [refOf(user), forWhom]))
    ) {
      logger.warning(`Approve denied for user ${user.username}: they approved an earlier stage of job ${id}`);
      throw Object.assign(new Errors.AccessDeniedError(i18n.t(null, "jobs.cantApproveTwoStages")), { code: "SAME_APPROVER" });
    }
  }
  var extravars = {};
  var credentials = {};
  if (job.extravars) {
    extravars = safeParse(job.extravars, {}, `job.extravars id=${id}`);
  }
  if (job.credentials) {
    credentials = safeParse(job.credentials, {}, `job.credentials id=${id}`);
  }
  if (job.status != "approve") {
    throw new Errors.ConflictError(`Job ${id} is not in approval status (status=${job.status})`);
  }
  // the vote first : one per user and round (a second is refused), and the quorum counts it ; kept
  // by the round of the stage running, its title naming the stage
  const said = commentOf(comment);
  // one vote per user and round, whoever gives it : the user voted for, else the approver
  if (approval) await assertNotVotedFor(job, stage, forWhom || refOf(user));
  await ApprovalVote.record({ job, approval: { round: stage?.round, title: voteTitle(approval) }, user, vote: "approve", comment: said, onBehalfOf: forWhom, onBehalfVia: through });
  const required = stage?.required || 1;
  const approvals = required > 1 ? await ApprovalVote.approvalsIn(id, stage?.round) : 1;
  const place = stagePlace(stage);
  const progress = required > 1 || place ? { count: Math.min(approvals, required), required, ...(place ? { place } : {}) } : null;
  if (approvals < required) {
    // not enough approvers yet : the job keeps waiting, the vote said in its output
    logger.notice(`Job ${id}: approved by ${user.username}, ${approvals} of ${required}`);
    await Job.printJobOutput(lineOf(said, progress, forWhom), "stdout", id, (await Job.lastOrder(id)) + 1);
    // the channels that asked say the vote (models/approvalMessage.model.js), after the reply
    ApprovalMessage.later(id);
    return { id, waiting: true, approvals, required };
  }
  // the approval, or its stage, is decided : kept once the job moved on (Observability > Insights > Approvals)
  const decidedAt = new Date();
  const keepDecision = () => ApprovalDecision.record({ job, approval, result: "approve", comment: said, now: decidedAt });
  // a stage of several reached its quorum, not the last : the next one starts, the job waits on
  if (stage?.staged && stage.index + 1 < stage.count) {
    const next = await Job.startNextStage(id, approval, stage, extravars, lineOf(said, progress, forWhom), "approved");
    if (next) await keepDecision();
    ApprovalMessage.later(id);
    return next;
  }
  // a workflow job waits on one of its approval nodes : approved, it runs on (its run sees it) -
  // the form is not launched again
  if (job.job_type == "workflow") {
    logger.notice(`Approving workflow job ${id}`);
    await Job.printJobOutput(lineOf(said, progress, forWhom), "stdout", id, (await Job.lastOrder(id)) + 1);
    const moved = await Job.transitionStatus(id, ["approve"], { status: "running", end: null });
    if (!moved) throw new Errors.ConflictError(`Job ${id} is no longer awaiting approval`);
    await keepDecision();
    ApprovalMessage.later(id);
    await Job.sendEventNotification(id, 'approve', user);
    return { id };
  }
  {
    logger.notice(`Approving job ${id} with form ${job.form}`);
    try {
      const result = await Job.continue({
        form: job.form,
        user,
        credentials,
        extravars,
        jobid: id,
        comment: said,
        progress,
        // a delegate's vote says who it was for, a vote from Slack where it came from
        ...(forWhom || via ? { line: lineOf(said, progress, forWhom) } : {})
      });
      if (result) await keepDecision();
      ApprovalMessage.later(id);
      // Send approve notification
      await Job.sendEventNotification(id, 'approve', user);
      return result;
    } catch (err) {
      logger.error("Failed to continue the job: ", err);
      throw err;
    }
  }
};
/**
 * Starts the next stage of a job's approval, its current one passed : the approval kept with the
 * next stage running (a round of its own), only while the stage that passed is still the one
 * running - two last votes at once, or a vote and the timeout, start it once. Its line and its
 * notification follow.
 *
 * Args:
 *   id (number|string): the job.
 *   approval (object): the approval as the job keeps it.
 *   stage (object): the stage that passed (lib/approvalStages.js currentOf).
 *   extravars (object): the job's extra vars, for the notification's placeholders.
 *   line (string): the output line of what passed it (the last vote, the timeout).
 *   how (string): approved, or timeout.
 *
 * Returns:
 *   Promise<object|undefined>: { id, waiting: true, stage, stages } ; undefined when something
 *     else moved the approval on first.
 */
Job.startNextStage = async function (id, approval, stage, extravars, line, how) {
  const next = nextStage(approval, how);
  const moved = await mysql.do(
    "UPDATE AnsibleForms.`jobs` SET approval=? WHERE id=? AND status='approve' AND JSON_VALID(approval) AND JSON_UNQUOTE(JSON_EXTRACT(approval, '$.current.round'))=?",
    [JSON.stringify(next), id, String(stage.round || "")]
  );
  if (!moved?.affectedRows) {
    logger.warning(`Job ${id}: its approval stage ${stage.index + 1} was moved on already`);
    return undefined;
  }
  const started = currentOf(next);
  logger.notice(`Job ${id}: approval stage ${stage.index + 1} of ${stage.count} passed, stage ${started.index + 1} started`);
  await Job.printJobOutput(line, "stdout", id, (await Job.lastOrder(id)) + 1);
  await Job.printJobOutput(stageLine(started), "stdout", id, (await Job.lastOrder(id)) + 1);
  try {
    await Job.sendApprovalNotification(stageNotice(next), extravars, id);
  } catch (e) {
    logger.warning(`Job ${id}: the notification of approval stage ${started.index + 1} failed: ${e.message}`);
  }
  return { id, waiting: true, stage: started.index + 1, stages: started.count };
};
/**
 * Helper method to build and send email notifications
 * @private
 */
Job._buildAndSendEmail = async function ({
  recipients,
  subject,
  templatePath,
  replacements = {},
  logContext = 'notification',
  server = null,
  event = null
}) {
  // what became of it, kept (Observability > Insights > Deliveries)
  const keep = async (outcome, error = null) => {
    let channel = server;
    try {
      channel = channel || (await NotificationChannel.findActive());
    } catch (err) {
      logger.debug(`The active mail channel could not be read: ${err.message}`);
    }
    // nothing sent and no error : no channel to send it with, or one without a server
    const reason = outcome === "skipped" ? (channel ? "no mail server" : "no active mail channel") : error;
    await NotificationDelivery.record({ channel: channel?.name, type: "mail", event, jobId: replacements.jobid, recipients, outcome, error: reason });
  };
  try {
    const config = await Settings.findUrl();
    const url = config.url ? stripTrailingSlashes(config.url) : config.url;

    if (!url) {
      logger.warning(
        `Host URL is not set, no ${logContext} can be sent. Go to 'settings' to correct this.`
      );
      await keep("failed", "Host URL is not set");
      return false;
    }

    // Read template : the bundled ones live in templates/email, but a copy mounted
    // where they used to be (src/templates, documented before 7) still overrides it
    var legacyTemplate = `${__dirname}/../templates/${templatePath}`;
    var templateFile = fs.existsSync(legacyTemplate) ? legacyTemplate : `${__dirname}/../../templates/email/${templatePath}`;
    var buffer = fs.readFileSync(templateFile);
    var message = buffer.toString();
    
    // Default replacements
    var color = "#158cba";
    var color2 = "#ffa73b";
    var logo = `${url}/assets/img/logo.png`;
    
    // Apply all replacements.
    // Every value goes in through a FUNCTION replacement so it is inserted verbatim. As a
    // plain string it is read for the special replacement patterns, so a job carrying $&
    // in its name, its message or its run details had the placeholder text itself pasted
    // back in ($&), or the whole surrounding template ($` / $'), into the mail body.
    const lit = (v) => () => (v ?? "");
    message = message
      .replace("${message}", lit(replacements.message))
      .replaceAll("${url}", lit(url))
      .replaceAll("${jobid}", lit(replacements.jobid))
      .replaceAll("${title}", lit(subject))
      .replaceAll("${logo}", lit(logo))
      .replaceAll("${color}", lit(color))
      .replaceAll("${color2}", lit(color2))
      .replaceAll("${heading}", lit(replacements.heading))
      .replaceAll("${subtitle}", lit(replacements.subtitle))
      .replaceAll("${buttonLabel}", lit(replacements.buttonLabel))
      .replaceAll("${regards}", lit(replacements.regards))
      .replaceAll("${runDetails}", lit(replacements.runDetails))
      // an approval's Approve and Reject buttons (lib/approvalLinks.js) : the stage's round given
      .replaceAll("${approveLink}", lit(decideLink(url, replacements.jobid, replacements.round, "approve")))
      .replaceAll("${rejectLink}", lit(decideLink(url, replacements.jobid, replacements.round, "reject")))
      .replaceAll("${approveLabel}", lit(replacements.approveLabel))
      .replaceAll("${rejectLabel}", lit(replacements.rejectLabel));
    
    // through the mail channel a form names (channels: [...]), else the active one
    const messageid = server
      ? await Settings.maildo(await NotificationChannel.toMailConfig(server), recipients.join(","), subject, message)
      : await Settings.mailsend(recipients.join(","), subject, message);
    
    if (!messageid) {
      logger.notice(`No ${logContext} sent`);
      await keep("skipped");
      return false;
    } else {
      logger.notice(`${logContext} sent to ${recipients.join(",")} with id ${messageid}`);
      await keep("sent");
      return true;
    }
  } catch (err) {
    logger.error(`Failed to send ${logContext}: `, err);
    await keep("failed", err.message);
    return false;
  }
};
/**
 * The channels a form names, split : its mail channels (turned on), which send the usual mail
 * through their own server instead of the active one, and the others by name (Slack, Teams,
 * Telegram, webhooks - and the names not found, which sendToChannels says in the log).
 *
 * Args:
 *   names (string[]): the channels' names.
 *
 * Returns:
 *   Promise<object>: { mail (the mail channels), others (the other names) }.
 */
Job._splitChannels = async function (names) {
  const mail = [];
  const others = [];
  for (const name of [...new Set((Array.isArray(names) ? names : []).filter(Boolean).map(String))]) {
    const channel = await NotificationChannel.findByName(name).catch(() => null);
    if (channel?.type === "mail") {
      if (channel.enabled) mail.push(channel);
      else logger.notice(`The mail channel '${name}' is turned off: the mail goes through the active one`);
    } else {
      others.push(name);
    }
  }
  return { mail, others };
};
/**
 * Sends the usual mail (its template) to the recipients : through each mail channel a form names,
 * else through the active one.
 *
 * Args:
 *   mailChannels (object[]): the mail channels named (none : the active one).
 *   options (object): what Job._buildAndSendEmail takes.
 *
 * Returns:
 *   Promise<boolean>: true when one mail at least was sent.
 */
Job._sendMails = async function (mailChannels, options) {
  if (!mailChannels.length) return Job._buildAndSendEmail(options);
  let sent = false;
  for (const server of mailChannels) {
    if (await Job._buildAndSendEmail({ ...options, server, logContext: `${options.logContext} (${server.name})` })) sent = true;
  }
  return sent;
};
/**
 * Sends a notification to the channels a form names (Connections > Notifications : Slack, Teams,
 * Telegram, a webhook, or a mail channel to the recipients) : the title, a short text and a
 * link to the job. Never throws : a notification never fails a job.
 *
 * Args:
 *   options (object): { channels (their names), recipients (a mail channel's addresses), title,
 *     text, status, event, job (the job, for its form and user), jobid, buttonLabel, context
 *     (for the log), round (an approval's : the stage's round, for its Approve and Reject
 *     links), results (an array : given each channel's result, sendToChannels) }.
 *
 * Returns:
 *   Promise<boolean>: true when one channel at least got it.
 */
Job._notifyChannels = async function ({ channels, recipients = [], title, text, status = "", statusMessage = "", event = "", job = {}, jobid, buttonLabel, context, round = null, results: collected = null }) {
  if (!Array.isArray(channels) || !channels.length) return false;
  try {
    const config = await Settings.findUrl().catch(() => ({}));
    const url = config?.url ? stripTrailingSlashes(config.url) : "";
    const { sendToChannels } = await import("../lib/notifiers.js");
    const results = await sendToChannels(
      channels,
      {
        title,
        text,
        status,
        statusMessage,
        event,
        job: { id: jobid, form: job.form || "", user: job.user || "" },
        link: url ? `${url}/jobs/${jobid}` : "",
        buttonLabel: buttonLabel || i18n.t(null, "notifications.openJob"),
        // an approval's Approve and Reject, without an address none (as the link to the job)
        decide: round ? decideLinks(url, jobid, round, { approve: i18n.t(null, "notifications.approve"), reject: i18n.t(null, "notifications.reject") }) : null,
        // the stage asked for : a Slack app's real Approve and Reject buttons name it, address or not
        approval: round ? { jobId: jobid, round } : null,
      },
      recipients,
      context,
    );
    if (Array.isArray(collected)) collected.push(...results);
    return results.some((r) => r.ok);
  } catch (err) {
    logger.error(`${context} could not be sent to its channels: `, err);
    return false;
  }
};
Job.sendApprovalNotification = async function (approval, extravars, jobid) {
  const hasMail = approval?.notifications?.length > 0;
  const hasChannels = Array.isArray(approval?.channels) && approval.channels.length > 0;
  if (!hasMail && !hasChannels) return false;
  // a title or a message naming a password field shows its mask
  extravars = maskSealed(extravars);
  
  var subject =
    Helpers.replacePlaceholders(approval.title, extravars) ||
    i18n.t(null, 'email.subject.approval');
  var approvalMessage = Helpers.replacePlaceholders(
    approval.message,
    extravars
  );
  
  // the approval's channels : the message, and the link to approve or reject on the job's page ;
  // the job's form and user for a webhook's payload
  const { mail: mailChannels, others } = hasChannels ? await Job._splitChannels(approval.channels) : { mail: [], others: [] };
  const asked = hasChannels
    ? (await mysql.do("SELECT form, user FROM AnsibleForms.`jobs` WHERE id = ?", [jobid]).catch(() => []))?.[0] || {}
    : {};
  // the stage asked for : its links carry its round, its messages are kept by it
  const round = currentOf(approval)?.round || null;
  const sent = [];
  const text = approvalMessage || i18n.t(null, 'email.approval.subtitle');
  const viaChannels = others.length
    ? await Job._notifyChannels({
        job: asked,
        channels: others,
        recipients: approval.notifications || [],
        title: subject,
        text,
        status: "approve",
        event: "approval",
        jobid,
        buttonLabel: i18n.t(null, 'notifications.openJob'),
        context: "Approval",
        round,
        results: sent,
      })
    : false;
  // each message that asked, kept to be edited or followed up as the stage is decided
  if (round) await ApprovalMessage.recordSent(jobid, round, sent, { title: subject, text });
  if (!hasMail) return viaChannels;
  const viaMail = await Job._sendMails(mailChannels, {
    recipients: approval.notifications,
    subject: subject,
    templatePath: "approval.html",
    replacements: {
      message: approvalMessage,
      jobid: jobid,
      heading: i18n.t(null, 'email.approval.heading'),
      subtitle: i18n.t(null, 'email.approval.subtitle'),
      buttonLabel: i18n.t(null, 'notifications.openJob'),
      regards: i18n.t(null, 'email.approval.regards'),
      round,
      approveLabel: i18n.t(null, 'notifications.approve'),
      rejectLabel: i18n.t(null, 'notifications.reject'),
    },
    event: "approval",
    logContext: "Approval mail"
  });
  return viaMail || viaChannels;
};
// the end statuses the changed trigger fires on, as Ascender's (succeeded and failed ; warning is
// a success that needs attention) : never an aborted job
const CHANGED_STATUSES = new Set(["success", "warning", "failed"]);
// the changed hosts a notification names ; the rest counted
const CHANGED_HOSTS_SHOWN = 20;
// how deep a workflow's or multistep's children are read for their changed hosts
const CHANGED_DEPTH = 5;

/**
 * The hosts an ended job changed something on (the changed notification trigger) : a playbook's
 * from its events, an AWX, AAP or Ascender job's from its job host summaries ; a workflow or a
 * multistep the hosts its jobs changed, as one changed run counts the whole.
 *
 * Args:
 *   job (object): the job (id, job_type, runner, runner_kind, awx_id, awx_workflow).
 *   depth (number): how deep in a workflow's children it is (stops at CHANGED_DEPTH).
 *
 * Returns:
 *   Promise<string[]|null>: the host names, sorted, each once ; null when it cannot be known
 *     (an AWX workflow job, a runner that did not answer).
 */
Job.changedHostsOf = async function (job, depth = 0) {
  try {
    if (job.job_type === "workflow" || job.job_type === "multistep") {
      if (depth >= CHANGED_DEPTH) return null;
      const children = await mysql.do(
        "SELECT id, job_type, runner, runner_kind, awx_id, awx_workflow FROM AnsibleForms.`jobs` WHERE parent_id=? ORDER BY id",
        [job.id]
      );
      const hosts = new Set();
      let known = false;
      for (const child of children || []) {
        const changed = await Job.changedHostsOf(child, depth + 1);
        if (!Array.isArray(changed)) continue;
        known = true;
        changed.forEach((h) => hosts.add(h));
      }
      return known ? [...hosts].sort() : null;
    }
    if (job.job_type === "awx") {
      const awxWorkflow = job.awx_workflow && (typeof job.awx_workflow === "object" || String(job.awx_workflow) !== "null");
      if (awxWorkflow || !job.awx_id || !FAILED_HOSTS_KINDS.has(job.runner_kind)) return null;
      const runner = job.runner ? await Runner.findByName(job.runner) : null;
      if (!runner) return null;
      const { default: Awx } = await import("../runners/awx/api.js");
      return await Awx.changedHosts(runner, job.awx_id);
    }
    const rows = await mysql.do(
      "SELECT `order`, type, host, data FROM AnsibleForms.`job_events` WHERE job_id=? AND type IN ('stats','changed') ORDER BY `order`",
      [job.id]
    );
    return changedHostsFromEvents((rows || []).map((r) => ({ ...r, data: r.type === "stats" ? safeParse(r.data, null, `job_events stats id=${job.id}`) : null })));
  } catch (err) {
    logger.warning(`Job ${job.id}: could not read the hosts it changed (${err.message})`);
    return null;
  }
};

/**
 * The line a notification says the changed hosts with, in the server's language : at most
 * CHANGED_HOSTS_SHOWN named, the rest counted.
 *
 * Args:
 *   hosts (string[]): the changed hosts.
 *
 * Returns:
 *   string: e.g. "Changed hosts (3): web01, web02, web03".
 */
Job.changedLine = function (hosts) {
  const shown = hosts.slice(0, CHANGED_HOSTS_SHOWN).join(", ");
  const list = hosts.length > CHANGED_HOSTS_SHOWN
    ? i18n.t(null, "notifications.changedMore", { hosts: shown, more: hosts.length - CHANGED_HOSTS_SHOWN })
    : shown;
  return i18n.t(null, "notifications.changedHosts", { count: hosts.length, hosts: list });
};

/**
 * Sends a job's end notification (the form's notifications.onStatus) by mail and to its
 * channels : on its status (or any), or, with changed, when it changed something on a host (on
 * success, warning or failed, as Ascender's changed trigger). One message either way : the
 * changed hosts are named in it when changed was asked and the job changed some.
 *
 * Args:
 *   jobid (number|string): the job.
 *
 * Returns:
 *   Promise<boolean>: true when something was sent.
 */
Job.sendStatusNotification = async function (jobid) {
  try {
    logger.notice(`Sending status mail for jobid ${jobid}`);
    var user = {
      roles: ["admin"],
    };

    const job = await Job.findById(user, jobid, false, true);
    var notifications = safeParse(job.notifications, null, `job.notifications id=${jobid}`);
    
    // Default to 'any' if onStatus not specified
    if (notifications && !notifications.onStatus) {
      notifications.onStatus = ["any"];
    }
    
    const channels = Array.isArray(notifications?.channels) ? notifications.channels : [];
    if (!notifications?.recipients && !channels.length) {
      logger.notice("No notifications set");
      return false;
    }
    
    const onStatus = Array.isArray(notifications.onStatus) ? notifications.onStatus : [];
    const byStatus = onStatus.includes(job.status) || onStatus.includes("any");
    // the changed trigger : read only when asked, and only for an end it fires on
    const changed = onStatus.includes("changed") && CHANGED_STATUSES.has(job.status) ? await Job.changedHostsOf(job) : null;
    const byChanged = Array.isArray(changed) && changed.length > 0;
    if (!byStatus && !byChanged) {
      logger.notice(`Skipping notification for status ${job.status}`);
      return false;
    }
    const changedLine = byChanged ? Job.changedLine(changed) : "";

    // its status in the subject, or Changed when only the changed trigger sends it
    var subject = Job.mailSubject(job, jobid, Job.mailWord('status', byStatus ? job.status : "changed"));
    const { mail: mailChannels, others } = await Job._splitChannels(channels);
    // the channels : a short text and the link to the job (its output is on its page)
    const viaChannels = await Job._notifyChannels({
      channels: others,
      recipients: notifications.recipients || [],
      title: subject,
      // and why it needs attention, when it does
      text: [i18n.t(null, 'notifications.statusText', { jobid, form: job.form, status: Job.mailWord('status', job.status) }), job.status_message, changedLine].filter(Boolean).join("\n"),
      status: job.status,
      statusMessage: job.status_message || "",
      event: "status",
      job,
      jobid,
      context: "Status notification",
    });
    if (!notifications.recipients) return viaChannels;
    
    // Send the mail : through the mail channels named, else the active one
    const viaMail = await Job._sendMails(mailChannels, {
      recipients: notifications.recipients,
      subject: subject,
      templatePath: "jobstatus.html",
      replacements: {
        // the changed hosts first, escaped as they go into the html as they are
        message: (changedLine ? `${Helpers.htmlEscape(changedLine)}<br><br>` : "") + job.output.replaceAll("\r\n", "<br>"),
        jobid: jobid,
        heading: i18n.t(null, 'email.jobstatus.heading'),
        subtitle: i18n.t(null, 'email.jobstatus.subtitle'),
        buttonLabel: i18n.t(null, 'email.jobstatus.button'),
        runDetails: i18n.t(null, 'email.jobstatus.runDetails'),
        regards: i18n.t(null, 'email.jobstatus.regards'),
      },
      event: "status",
      logContext: "Status mail"
    });
    return viaMail || viaChannels;
  } catch (err) {
    logger.error("Failed to send status notification: ", err);
    return false;
  }
};
/**
 * Sends a job event's notification (the form's notifications.onEvent) by mail and to its channels.
 *
 * Args:
 *   jobid (number|string): the job.
 *   eventType (string): launch, relaunch, delete, approve, reject or timeout.
 *   user (object|null): who did it, named in the sentence ; none for what no one did.
 *   message (string|null): the sentence itself, when the event's own does not say it all (a
 *     timeout : approved or rejected, after how long).
 *
 * Returns:
 *   Promise<boolean>: true when something was sent.
 */
Job.sendEventNotification = async function (jobid, eventType, user = null, message = null) {
  try {
    logger.notice(`Sending ${eventType} notification for jobid ${jobid}`);
    var adminUser = {
      roles: ["admin"],
    };

    const job = await Job.findById(adminUser, jobid, false, true);
    var notifications = safeParse(job.notifications, null, `job.notifications id=${jobid}`);
    
    // Check if this event type is in the onEvent array
    if (!notifications || !notifications.onEvent || !Array.isArray(notifications.onEvent)) {
      logger.notice(`No event notifications configured`);
      return false;
    }
    
    if (!notifications.onEvent.includes(eventType) && !notifications.onEvent.includes('any')) {
      logger.notice(`Event '${eventType}' not in notification list`);
      return false;
    }
    
    const channels = Array.isArray(notifications.channels) ? notifications.channels : [];
    if ((!notifications.recipients || notifications.recipients.length === 0) && !channels.length) {
      logger.notice("No notification recipients set");
      return false;
    }

    // Event-specific subject and message content, in the server's language
    const eventMessage = message || Job.eventMessage(eventType, user);

    var subject = Job.mailSubject(job, jobid, Job.mailWord('event', eventType));
    const { mail: mailChannels, others } = await Job._splitChannels(channels);
    // the channels : the event's sentence and the link to the job
    const viaChannels = await Job._notifyChannels({
      channels: others,
      recipients: notifications.recipients || [],
      title: subject,
      text: eventMessage,
      status: job.status,
      event: eventType,
      job,
      jobid,
      buttonLabel: i18n.t(null, 'email.jobevent.button'),
      context: `${eventType} notification`,
    });
    if (!notifications.recipients || notifications.recipients.length === 0) return viaChannels;
    
    const viaMail = await Job._sendMails(mailChannels, {
      recipients: notifications.recipients,
      subject: subject,
      templatePath: "jobevent.html",
      replacements: {
        message: eventMessage,
        jobid: jobid,
        buttonLabel: i18n.t(null, 'email.jobevent.button'),
        regards: i18n.t(null, 'email.jobevent.regards'),
      },
      event: eventType,
      logContext: `${eventType} notification`
    });
    return viaMail || viaChannels;
  } catch (err) {
    logger.error(`Failed to send ${eventType} notification: `, err);
    return false;
  }
};
/**
 * The subject of a job mail : "AnsibleForms '<form>' [<type>] (<id>) - <word>".
 *
 * Args:
 *   job (object): the job, for its form name and job type.
 *   jobid (number): the job id.
 *   word (string): what happened, already translated (see Job.mailWord).
 *
 * Returns:
 *   string: the subject line.
 */
Job.mailSubject = function (job, jobid, word) {
  return `AnsibleForms '${job.form}' [${job.job_type}] (${jobid}) - ${word}`;
};

/**
 * The translated word a job mail subject ends with, in the server's language.
 *
 * Args:
 *   kind (string): 'event' (launch, relaunch, ...) or 'status' (success, failed, ...).
 *   value (string): the event or the job status.
 *
 * Returns:
 *   string: the translation, or the value itself when it has none (a status added later
 *     still reads, untranslated, rather than as a translation key).
 */
Job.mailWord = function (kind, value) {
  const key = `email.subject.${kind}.${value}`;
  const word = i18n.t(null, key);
  return word === key ? value : word;
};

/**
 * The sentence of a job event mail, in the server's language.
 *
 * With a user it is a whole translated sentence naming them ("Job has been launched by
 * admin."), not an English " by admin" pasted into one : the word order differs per
 * language, and Japanese and Catalan put the name before the verb. The name is escaped,
 * because the message goes into the html mail as it is.
 *
 * Args:
 *   eventType (string): launch, relaunch, delete, approve or reject.
 *   user (object): the user who did it, or nothing when no one is known.
 *
 * Returns:
 *   string: the translated sentence.
 */
Job.eventMessage = function (eventType, user) {
  const username = user?.username;
  if (!username) return i18n.t(null, `email.jobevent.${eventType}`);
  return i18n.t(null, `email.jobevent.${eventType}By`, { user: Helpers.htmlEscape(String(username)) });
};
// who continues a job whose approval timed out and approves itself : no one, the app (its roles
// read the form as an admin's ; its name is in no line, Job.continue is given the timeout's)
const TIMEOUT_USER = Object.freeze({ username: "AnsibleForms", type: "system", roles: ["admin"], options: {} });

/**
 * Ends the approvals that timed out (the approval timeouts system task, every minute) : each job
 * waiting past its approval's expires is approved or rejected as its onTimeout says (rejected by
 * default), as Ascender's on_timeout. A workflow's approval node runs on or fails ; any other job
 * continues or ends rejected. The approval is marked timedOut (approve or reject), the output says
 * after how long, and the timeout event's notification goes out. An approval without a timeout of
 * its own is rejected after the time limit of the settings (APPROVAL_MAX_HOURS, 0 for none), those
 * already waiting too (lib/approvalStages.js limitedStage). A timeout is no vote. A human
 * decision at the same moment wins or loses as a whole (the status changes only from approve).
 *
 * Args:
 *   now (Date): the moment to compare with (now when not given).
 *
 * Returns:
 *   Promise<number>: how many approvals it ended.
 */
Job.expireApprovals = async function (now = new Date()) {
  const limit = Number(appConfig.approvalMaxHours) || 0;
  const rows = await mysql.do(
    // the expiry of the approval (one stage) or of its stage running (several, lib/approvalStages.js) ;
    // with a time limit in the settings, every approval waiting
    "SELECT id, form, job_type, approval, extravars, credentials FROM AnsibleForms.`jobs` WHERE status='approve' AND approval IS NOT NULL AND JSON_VALID(approval)" +
      (limit > 0 ? "" : " AND (JSON_EXTRACT(approval, '$.expires') IS NOT NULL OR JSON_EXTRACT(approval, '$.current.expires') IS NOT NULL)"),
    undefined,
    true
  );
  let ended = 0;
  for (const row of rows || []) {
    const approval = safeParse(row.approval, null, `job.approval id=${row.id}`);
    // the stage running : its own timeout decides it, not the whole approval
    const stage = limitedStage(approval, limit);
    const expires = Date.parse(stage?.expires);
    if (!approval || !Number.isFinite(expires) || expires > now.getTime()) continue;
    const outcome = stage.onTimeout;
    const seconds = stage.timeout;
    // the settings' limit is said in its hours
    const hours = stage.limitHours;
    const after = hours ? `${hours} h` : `${seconds} seconds`;
    const line = hours ? `changed: [expired after ${after} (APPROVAL_MAX_HOURS)]` : timeoutLine(outcome, seconds);
    const marked = JSON.stringify({ ...approval, timedOut: outcome });
    try {
      if (outcome === "approve" && stage.staged && stage.index + 1 < stage.count) {
        // a stage of several approved by its timeout, not the last : the next one starts
        const extravars = safeParse(row.extravars, {}, `job.extravars id=${row.id}`) || {};
        const started = await Job.startNextStage(row.id, approval, stage, extravars, line, "timeout");
        if (!started) continue;
        await ApprovalDecision.record({ job: row, approval, result: outcome, timedOut: true, now });
        logger.notice(`Job ${row.id}: its approval stage ${stage.index + 1} timed out after ${seconds} seconds and was approved`);
        ended++;
        ApprovalMessage.later(row.id);
        continue;
      }
      if (outcome === "reject") {
        const moved = await Job.transitionStatus(row.id, ["approve"], { status: "rejected", end: getTimestamp(), approval: marked });
        if (!moved) continue;
        await Job.printJobOutput(line, "stderr", row.id, (await Job.lastOrder(row.id)) + 1);
      } else if (row.job_type === "workflow") {
        // its run sees it running again : the approval node passes
        const moved = await Job.transitionStatus(row.id, ["approve"], { status: "running", end: null, approval: marked });
        if (!moved) continue;
        await Job.printJobOutput(line, "stdout", row.id, (await Job.lastOrder(row.id)) + 1);
      } else {
        // marked while it still waits, then continued as an approval continues it
        const marking = await mysql.do("UPDATE AnsibleForms.`jobs` SET approval=? WHERE id=? AND status='approve'", [marked, row.id]);
        if (!marking?.affectedRows) continue;
        const result = await Job.continue({
          form: row.form,
          user: TIMEOUT_USER,
          credentials: safeParse(row.credentials, {}, `job.credentials id=${row.id}`) || {},
          extravars: safeParse(row.extravars, {}, `job.extravars id=${row.id}`) || {},
          jobid: row.id,
          line,
        });
        if (!result) continue;
      }
      logger.notice(`Job ${row.id}: its approval timed out after ${after} and was ${outcome === "approve" ? "approved" : "rejected"}`);
      ended++;
      await ApprovalDecision.record({ job: row, approval, result: outcome, timedOut: true, now });
      // the channels that asked say it timed out (models/approvalMessage.model.js)
      ApprovalMessage.later(row.id);
      const message = hours
        ? i18n.t(null, "email.jobevent.limitRejected", { hours })
        : i18n.t(null, outcome === "approve" ? "email.jobevent.timeoutApproved" : "email.jobevent.timeoutRejected", { seconds });
      await Job.sendEventNotification(row.id, "timeout", null, message);
    } catch (err) {
      logger.error(`Job ${row.id}: ending its timed out approval failed: ${err.message || err}`);
    }
  }
  return ended;
};

/**
 * Rejects a job waiting for approval : it ends rejected, however many approved before (a single
 * reject ends it, as Ascender's). The vote is kept first, with its comment, one per user and round
 * (models/approvalVote.model.js) : who approved already does not reject. Who launched the job may
 * reject it (withdraw it).
 *
 * Args:
 *   user (object): who rejects ; one of the approval's roles, or an admin.
 *   id (number|string): the job.
 *   comment (any): what the approver says with it, optional.
 *   onBehalfOf (string|null): the user the approver votes for as their delegate, as approve.
 *   options (object): { via : where the vote came from when not the app ("Slack") }.
 *
 * Returns:
 *   Promise<object>: the status change.
 *
 * Raises:
 *   AccessDeniedError: the user may not reject it.
 *   ConflictError: the job is not, or no longer, waiting for approval, or the user already voted
 *     on this approval (code ALREADY_VOTED).
 */
Job.reject = async function (user, id, comment = null, onBehalfOf = null, { via = null } = {}) {
  const job = await Job.findById(user, id, true);

  var approval = safeParse(job.approval, null, `job.approval id=${id}`);
  // the stage the job waits on : only its approvers reject (a later stage's cannot end it early),
  // or a delegate for one of them (voterFor)
  const stage = currentOf(approval);
  let forWhom = null;
  let through = null;
  if (approval) {
    try {
      const pick = await voterFor(user, job, { ...approval, allowSelf: true }, stage, onBehalfOf);
      forWhom = pick?.ref || null;
      through = pick?.through || null;
      logger.notice(`Reject allowed for user ${user.username}${forWhom ? `, for ${forWhom}` : ""}`);
    } catch (err) {
      logger.warning(`Reject denied for user ${user.username}`);
      throw err instanceof Errors.AccessDeniedError ? new Errors.AccessDeniedError(`Reject denied for user ${user.username}`) : err;
    }
  }
  var counter = job.counter;
  if (job.status == "approve") {
    logger.notice(`Rejecting job ${id} with form ${job.form}`);
    const said = commentOf(comment);
    if (approval) await assertNotVotedFor(job, stage, forWhom || refOf(user));
    await ApprovalVote.record({ job, approval: { round: stage?.round, title: voteTitle(approval) }, user, vote: "reject", comment: said, onBehalfOf: forWhom, onBehalfVia: through });
    const place = stagePlace(stage);
    await Job.printJobOutput(
      voteLine("reject", user.username, said, place ? { place } : null, forWhom, via, through),
      "stderr",
      id,
      counter + 1
    );
    // only from approve : an approval racing the rejection wins or loses as a whole
    const result = await Job.transitionStatus(id, ["approve"], { status: "rejected", end: getTimestamp() });
    if (!result) throw new Errors.ConflictError(`Job ${id} is no longer awaiting approval`);
    await ApprovalDecision.record({ job, approval, result: "reject", comment: said });
    // the channels that asked say who rejected it (models/approvalMessage.model.js), after the reply
    ApprovalMessage.later(id);
    // Send reject notification
    await Job.sendEventNotification(id, 'reject', user);
    return result;
  } else {
    throw new Errors.ConflictError(
      `Job ${id} is not in rejectable status (status=${job.status})`
    );
  }
};
// Multistep stuff
var Multistep = function () {};


Multistep.launch = async function ({
  form,
  steps,
  user,
  extravars = {},
  credentials = {},
  jobid,
  counter = null,
  approval = null,
  fromStep = null,
  approved = false
}) {
  const creds = credentials; // Alias for backward compatibility internally
  // create a new job in the database
  if (!counter) {
    counter = 0;
  } else {
    counter++;
  }
  // global approval
  if (!fromStep && approval) {
    if (!approved) {
      // the approval as the job keeps it, the first stage running for one of several
      const kept = startApproval(approval, (a, now) => ApprovalVote.newRound(a, now));
      await Job.sendApprovalNotification(stageNotice(kept), extravars, jobid);
      await Job.printJobOutput(
        `APPROVE [${form}] ${"*".repeat(Math.max(0, 69 - String(form).length))}`,
        "stdout",
        jobid,
        counter + 1
      );
      const stage = currentOf(kept);
      if (stage.staged) await Job.printJobOutput(stageLine(stage), "stdout", jobid, counter + 2);
      // only a multistep still running waits for approval : one aborted or abandoned
      // meanwhile keeps the status it has ; this wait is a round of its own (its votes)
      await Job.transitionStatus(jobid, ["running"], {
        status: "approve",
        approval: JSON.stringify(kept),
        end: getTimestamp(),
      });
      return true;
    } else {
      logger.notice("Continuing multistep " + form + " it has been approved");
      // reset flag for steps
      approved = false;
    }
  }
  var ok = 0;
  var failed = 0;
  var skipped = 0;
  var abort_requested; // set per step, and re-read once all steps are done

  try {
    var finalSuccessStatus = true; // multistep success from start to end ?
    var partialstatus = false; // was there a step that failed and had continue ?
    const attentionSteps = []; // the steps that ended needing attention : "<step>: <message>"
    var approve = false; // flag to halt at approval
    for await (const step of steps) {
      try {
        // HANDLE SKIPPING --------------------------------
        // console.log("fromstep : " + fromStep)
        if (fromStep && fromStep != step.name) {
          // Job.printJobOutput(`STEP [${step.name}] ${'*'.repeat(72-step.name.length)}`,"stdout",jobid,++counter)
          // Job.printJobOutput(`skipped: due to continue`,"stdout",jobid,++counter)
          logger.info("Skipping step " + step.name + " - in continue phase");
          // skipped++
          continue; // next step
        }
        // reset from step
        fromStep = undefined;
        if (approve && !approved) {
          // Job.printJobOutput(`STEP [${step.name}] ${'*'.repeat(72-step.name.length)}`,"stdout",jobid,++counter)
          // Job.printJobOutput(`skipped: due to approval`,"stdout",jobid,++counter)
          logger.info("Skipping step " + step.name + " due to approval");
          // skipped++
          continue;
        }
        if (step.ifExtraVar && extravars[step.ifExtraVar] !== true) {
          await Job.printJobOutput(
            `STEP [${step.name}] ${"*".repeat(72 - step.name.length)}`,
            "stdout",
            jobid,
            ++counter
          );
          await Job.printJobOutput(
            `skipped: due to condition`,
            "stdout",
            jobid,
            ++counter
          );
          logger.info("Skipping step " + step.name + " due to condition");
          skipped++;
          continue;
        }
        // ------- SKIPPING HANDLED -----------------------
        logger.notice("Running step " + step.name);
        // conditional : only a multistep still running moves on to its next step. One the
        // app gave up on (abandoned by a sweep), ended, or taken over by another node is not
        // this loop's any more - writing 'running' over it would bring it back to life
        if (!(await Job.claimNextStep(jobid, step.name))) {
          logger.warning(`Multistep job ${jobid} is no longer running on this node: not starting step ${step.name}`);
          return false;
        }

        // set step in parent
        // if this step has an approval
        if (step.approval) {
          if (!approved) {
            logger.notice("Approve needed for " + step.name);
            // the approval as the job keeps it, the first stage running for one of several
            const kept = startApproval(step.approval, (a, now) => ApprovalVote.newRound(a, now));
            await Job.sendApprovalNotification(stageNotice(kept), extravars, jobid);
            await Job.printJobOutput(
              `APPROVE [${step.name}] ${"*".repeat(Math.max(0, 69 - String(step.name).length))}`,
              "stdout",
              jobid,
              ++counter
            );
            const stage = currentOf(kept);
            if (stage.staged) await Job.printJobOutput(stageLine(stage), "stdout", jobid, ++counter);
            try {
              // conditional, as the step's own claim above ; a round of its own (its votes)
              await Job.transitionStatus(jobid, ["running"], {
                status: "approve",
                approval: JSON.stringify(kept),
                end: getTimestamp(),
              });
            } catch (error) {
              logger.error("Failed to update job", error);
            }
            approve = true; // set approve flag
            continue; // complete this step
          } else {
            approved = false; // approved is done, reset approved flag
          }
        }
        // print title of new step and check abort
        abort_requested = await Job.printJobOutput(
          `STEP [${step.name}] ${"*".repeat(72 - step.name.length)}`,
          "stdout",
          jobid,
          ++counter
        );

        // if aborted is requested, stop the flow
        if (abort_requested) {
          skipped++;
          logger.debug("skipping: step " + step.name);
          finalSuccessStatus = false;
          await Job.printJobOutput(
            "skipping: [Abort is requested]",
            "stdout",
            jobid,
            ++counter
          );
          // fail this step
          continue;
        } // fail step due to abort
        else {
          // if the previous steps were ok (or failed with continue) OR step has always:true
          if (finalSuccessStatus || step.always) {
            // filter the extravars with "key"
            var ev = { ...extravars };
            // steps can have a key, we then take a partial piece of the extravars to send to the step
            if (step.key && ev[step.key]) {
              // logger.warning(step.key + " exists using it")
              ev = ev[step.key];
              // we copy the user profile in the step data - unless the form asked for no
              // user at all, in which case there is nothing to copy and assigning undefined
              // would put a key back that the setting just removed
              // the slice is client data, so one it carries itself is dropped either way
              if (extravars.ansibleforms_user !== undefined) {
                ev.ansibleforms_user = extravars.ansibleforms_user;
              } else {
                delete ev.ansibleforms_user;
              }
              // and what AnsibleForms tells the playbook : the step's own is built from it
              if (extravars.__ansibleforms__ !== undefined) ev.__ansibleforms__ = extravars.__ansibleforms__;
              else delete ev.__ansibleforms__;
              // a dry run : every step of it is one, unless the form lets the step say its own
              Object.assign(ev, checkForChild(extravars, ev.__check__ ?? step.check));
            }
            // wait the promise of step
            if (!finalSuccessStatus) {
              await Job.printJobOutput(
                `ALWAYS step ${step.name}`,
                "stdout",
                jobid,
                ++counter
              );
            }
            var jobSuccess = await Job.launch({
              form,
              formObj: step,
              user,
              credentials: creds,
              extravars: ev,
              parentId: jobid,
              waitForCompletion: true
            });
            if (jobSuccess && jobSuccess.id) {
              await Job.printJobOutput(
                `ok: [Launched step ${step.name} with jobid '${jobSuccess.id}']`,
                "stdout",
                jobid,
                ++counter
              );
              // an abort that came in after the check above but before this step's row
              // existed only flagged the multistep (Job.abort aborts the steps it finds
              // running) - pass it on, or this step would still run to the end
              // (a failure here must not skip the wait below : the step would carry on
              // unwatched while the multistep moved on as if it had failed)
              try {
                if (await Job.isAbortRequested(jobid)) {
                  await Job.requestAbort(jobSuccess.id);
                }
              } catch (err) {
                logger.error(`[Job ${jobSuccess.id}] Failed to pass the abort of job ${jobid} on to its step: ${err.message}`);
              }
              
              // Now wait for the step to complete
              if (jobSuccess.completionPromise) {
                await jobSuccess.completionPromise;
                
                // Check the actual status of the child job
                const childJob = await Job.findById(user, jobSuccess.id, false);
                // A step counts as passed only when it can be READ and says so. findById
                // returns [] on any internal error, and `[].status` is undefined - which
                // used to skip this throw entirely, so the multistep carried on to the next
                // step and reported success for a step whose outcome was never established.
                // Treat unreadable as a failure: a step you cannot check has not passed.
                const childStatus = Array.isArray(childJob) ? undefined : childJob?.status;
                if (!childStatus) {
                  throw new Errors.ApiError(
                    `Step ${step.name} (jobid ${jobSuccess.id}): could not read the step status, treating it as failed`
                  );
                }
                // only success or warning passes : abandoned (a runner restarted mid-step),
                // rejected and anything unknown did not complete the step
                if (childStatus !== 'success' && childStatus !== 'warning') {
                  throw new Errors.ApiError(
                    `Step ${step.name} (jobid ${jobSuccess.id}) ${childStatus}`
                  );
                }
                
                // a step that needs attention passes, and so does the multistep - needing attention too
                if (childStatus === 'warning') attentionSteps.push(`${step.name}: ${childJob.status_message || "needs attention"}`);
                await Job.printJobOutput(
                  `ok: [Completed step ${step.name} with jobid '${jobSuccess.id}']`,
                  "stdout",
                  jobid,
                  ++counter
                );
              }
            }
            if (!jobSuccess) {
              throw new Errors.ApiError(
                `Check the step-logs for jobid '${jobid}' for more information`
              );
            }
            // job was success
            ok++;
            continue;
          } else {
            // previous was not success or there was fail in other steps
            // skip this step
            skipped++;
            logger.debug("skipping: step " + step.name);
            finalSuccessStatus = false;
            await Job.printJobOutput(
              "skipping: [due to previous failure]",
              "stdout",
              jobid,
              ++counter
            );
            // fail this step
            continue;
          }
        }
      } catch (error) {
        // step failed - something was wrong
        failed++;
        logger.error("Failed step " + step.name + ": ", error);
        await Job.printJobOutput(
          "[ERROR]: Failed step " + step.name + ": " + error.message,
          "stderr",
          jobid,
          ++counter
        );
        // if continue, we mark partial and mark as success - unless the multistep was
        // aborted : then this step failed because the abort stopped it, and continuing
        // would end an aborted run as warning (the last step) instead of aborted
        const abortedRun = step.continue
          ? await Job.isAbortRequested(jobid).catch(() => false)
          : false;
        if (step.continue && !abortedRun) {
          await Job.printJobOutput(
            `CONTINUE on failure`,
            "stdout",
            jobid,
            ++counter
          );
          partialstatus = true;
          continue;
        } else {
          // no continue, we fail the multistep
          finalSuccessStatus = false;
          continue;
        }
      }
    }

    // create recap
    if (!approve) {
      // re-read the flag : an abort during the LAST step stopped that step (Job.abort
      // aborts the running step too) but never reached the check at the top of the loop,
      // so the multistep ended as failed - or, if the step finished anyway, as success
      // with the flag left set, which then refused every later abort of this job
      abort_requested = await Job.isAbortRequested(jobid);
      await Job.printJobOutput(
        `MULTISTEP RECAP ${"*".repeat(64)}`,
        "stdout",
        jobid,
        ++counter
      );
      await Job.printJobOutput(
        `localhost   : ok=${ok}    failed=${failed}    skipped=${skipped}`,
        "stdout",
        jobid,
        ++counter
      );
      if (finalSuccessStatus) {
        // if multistep was success
        // (an abort that came too late, after every step had finished, is cleared)
        if (abort_requested) await Job.resetAbortRequested(jobid);
        if (partialstatus || attentionSteps.length) {
          // but a step failed with continue, or a step needs attention => mark as warning
          const statusMessage = [partialstatus ? "Finished multistep with warnings" : "", ...attentionSteps].filter(Boolean).join(" ; ");
          await Job.endJobStatus(
            jobid,
            ++counter,
            "stdout",
            "warning",
            "[WARNING]: Finished multistep with warnings",
            {},
            { statusMessage }
          );
        } else {
          // mark as full success
          await Job.endJobStatus(
            jobid,
            ++counter,
            "stdout",
            "success",
            "ok: [Finished multistep successfully]"
          );
        }
      } else {
        // no multistep success
        if (abort_requested) {
          // if aborted mark as such
          await Job.resetAbortRequested(jobid);
          await Job.endJobStatus(
            jobid,
            ++counter,
            "stderr",
            "aborted",
            "multistep was aborted"
          );
        } else {
          // else, mark failed
          await Job.endJobStatus(
            jobid,
            ++counter,
            "stderr",
            "failed",
            "[ERROR]: Finished multistep with errors"
          );
        }
      }
    }
    return true
  } catch (err) {
    logger.error("Error in multistep, this should not happen: ", err);
  }
};
// ─── live events ──────────────────────────────────────────────────────────────
// Every change of a job - created, its status, its output, aborted, approved, deleted,
// abandoned, cleaned up - tells the browsers (lib/liveEvents.js) : the jobs list, a job's
// page, the approvals bell and the jobs menu's counts re-read. Here, in the one model every
// process writes jobs through (the app, the worker, the RTE), rather than at each caller :
// a write path added later is covered as long as it goes through these functions.
const CHANGES_A_JOB = [
  // createOutputOnce : a socket runner's or a builder's output line, shown live as any other
  "create", "update", "endJobStatus", "printJobOutput", "createOutput", "createOutputOnce", "replaceTrackedOutput",
  "deleteOutput", "delete", "abort", "requestAbort", "resetAbortRequested", "abandon",
  "abandonOwn", "abandonDeadNodes", "removeOlderThan", "approve", "reject", "continue", "expireApprovals",
  // the conditional writes : a status moved (an approval gate, a step's approval), a step begun
  "transitionStatus", "claimNextStep",
  // a pause asked, reached, taken back ; a resume
  "pause", "pauseWorkflow", "resume", "markPaused", "markResumed", "abortPausedTooLong",
];
for (const fn of CHANGES_A_JOB) {
  const original = Job[fn];
  if (typeof original !== "function") continue;
  Job[fn] = async function (...args) {
    try {
      return await original.apply(this, args);
    } finally {
      publish("jobs");
    }
  };
}

// Ansible stuff
export default Job;
// named export for the tests
export { Multistep, scopeOfUser, assertLaunchScope, declaredReservedFields, stripReservedExtravars, stripUndeclaredCredentials, filterRawFormDataOf, setUserExtravars, guardLaunch, launchValidationMode, pushForminfoToExtravars, relaunchOriginLines };
