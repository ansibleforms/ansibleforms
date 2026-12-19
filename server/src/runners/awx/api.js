// AWX / Ansible Automation Platform / Ascender : launching a job or workflow template and
// tracking its output back into the job. Every function takes the runner ROW (a runner of
// type awx, its secrets decrypted) - the connection the form named, or the default one.
import axios from "axios";
import yaml from "yaml";
import logger from "../../lib/logger.js";
import Errors from "../../lib/errors.js";
import appConfig from "../../../config/app.config.js";
import { safeParse } from "../../lib/safejson.js";
import { isCheckRun, awxCheckRefusal, noCheckMode } from "../../lib/checkMode.js";
import { delay, getHttpsAgent, contactTolerance, jobEnded, lostContact as endLost, REMOTE_TIMEOUT_MS } from "../common.js";
// a cycle (job.model imports the orchestrator, which reaches this module) ; Job is only
// used when a job runs, long after both modules have loaded
import Job from "../../models/job.model.js";
import { rememberRunnerJobUrl } from "../../lib/runnerJobLinks.js";
import { workflowSummaryLines } from "../../lib/workflowSummary.js";
import JobEvent from "../../models/jobEvent.model.js";
import { createAwxEventReader, waitForEventProcessing } from "./events.js";
import { followJob, followWorkflow, WEBSOCKET_TIMING } from "./websocket.js";

/**
 * The API path a runner's uri lacks : none when the uri carries it
 * (https://aap.example.com/api/controller/v2) ; a uri without an /api/ path - a runner made
 * before, a seed that declares one - gets AWX_API_PREFIX, as it always did.
 *
 * Args:
 *   runner (object): the runner (its `uri`).
 *
 * Returns:
 *   string: the prefix to add after the uri, '' when it has its own.
 */
export function apiPrefix(runner) {
  try {
    if (new URL(runner?.uri).pathname.includes("/api/")) return "";
  } catch (e) {
    // not a url : the prefix, and the request says what is wrong with it
  }
  return appConfig.awxApiPrefix;
}

/**
 * The server a runner's uri points at, without its API path : what the links AWX returns
 * (a template's related.launch, a job's url, all root-relative such as /api/v2/jobs/12/) are
 * added to. A uri carrying its API path (https://aap.example.com/api/controller/v2) would
 * otherwise double it.
 *
 * Args:
 *   runner (object): the runner (its `uri`).
 *
 * Returns:
 *   string: the uri's origin when it carries an API path, else the uri itself (as before).
 */
export function serverOf(runner) {
  const uri = String(runner?.uri || "");
  try {
    // AWX's links are root-relative, a path before /api/ included (/tower/api/v2/jobs/12/)
    const url = new URL(uri);
    if (url.pathname.includes("/api/")) return url.origin;
  } catch (e) {
    // not a url : as it is, and the request says what is wrong with it
  }
  return uri;
}

// the helpers every runner that follows a remote job shares (runners/common.js), re-exported
// where the tests and callers have always found them
export { contactTolerance, getHttpsAgent };

// basic auth with a user and password, or a bearer token
// every AWX call : a connection that hangs must fail and reach the retries, not wait for ever
const AWX_TIMEOUT_MS = REMOTE_TIMEOUT_MS;

// Above STDOUT_MAX_BYTES_DISPLAY (1 MB by default), AWX refuses the display formats of a
// job's stdout : it answers 200 with this placeholder instead of the log (issue #733). The
// stdout is read in a download format, which has no such limit ; the placeholder is still
// recognized, so it can never be taken for the log.
const AWX_STDOUT_TOO_LARGE = /^Standard Output too large to display \(\d+ bytes\)/;

/**
 * Tells whether a stdout answer is AWX's "too large to display" placeholder.
 *
 * Args:
 *   text (string): what AWX returned for the stdout.
 *
 * Returns:
 *   boolean: true for the placeholder.
 */
export function isStdoutTooLarge(text) {
  return typeof text === "string" && AWX_STDOUT_TOO_LARGE.test(text);
}

export function getAuthorization(awx) {
  const headers = awx.use_credentials
    ? { Authorization: `Basic ${Buffer.from(`${awx.username}:${awx.password}`).toString("base64")}` }
    : { Authorization: `Bearer ${awx.token}` };
  return { headers, httpsAgent: getHttpsAgent(awx), timeout: AWX_TIMEOUT_MS };
}

// AWX stopped answering while a job was followed : end ours, rather than leave it 'running'
// until the daily sweep. The job in AWX may well go on.
function lostContact(jobid, counter, job, message) {
  return endLost(jobid, counter, `[ERROR]: lost contact with AWX while following AWX job ${job?.id} (${message}): it may still be running, check it in AWX`);
}

/** proves the connection works : it lists the job templates the credentials can see */
export async function check(awx) {
  const uri = `${awx.uri}${apiPrefix(awx)}`;
  logger.info(`Checking AWX connection at ${uri}`);
  let data;
  try {
    ({ data } = await axios.get(`${uri}/job_templates/`, { ...getAuthorization(awx), timeout: 10000 }));
  } catch (err) {
    const status = err?.response?.status;
    if (status === 401 || status === 403) throw new Errors.BadRequestError(`AWX at ${awx.uri} refused the credentials (${status})`);
    // an Ansible Automation Platform 2.5 gateway serves the controller under /api/controller/v2 :
    // say so, rather than a bare 404
    if (status === 404 && apiPrefix(awx)) {
      const controller = await axios.get(`${awx.uri}/api/controller/v2/ping/`, { ...getAuthorization(awx), timeout: 10000 }).then(() => true, () => false);
      if (controller) throw new Errors.BadRequestError(`${awx.uri} is an Ansible Automation Platform 2.5+ gateway: set the uri to ${String(awx.uri).replace(/\/+$/, "")}/api/controller/v2`);
    }
    if (status) throw new Errors.BadRequestError(`AWX at ${awx.uri} answered ${status}: ${err.message}`);
    throw new Errors.BadRequestError(`AWX at ${awx.uri} is unreachable: ${err.code || err.message}`);
  }
  if (!data?.results) throw new Errors.BadRequestError(`AWX at ${awx.uri} did not answer like AWX (no job templates list)`);
  // the version it runs : its ping says it (AWX, AAP and Ascender alike) ; none when it does not
  // answer, the test passing all the same
  const version = await axios
    .get(`${uri}/ping/`, { ...getAuthorization(awx), timeout: 10000 })
    .then((res) => res?.data?.version, () => undefined);
  return { templates: data.count ?? data.results.length, ...(version ? { version: String(version) } : {}) };
}

const Awx = {};
Awx.abortJob = async function (awx, id, isWorkflow = false) {
  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  logger.info(`aborting awx ${isWorkflow ? "workflow " : ""}job ${id}`);
  const axiosConfig = getAuthorization(awxConfig);
  // workflow jobs have their own cancel endpoint
  const jobsPath = isWorkflow ? "/workflow_jobs/" : "/jobs/";
  const cancel = (path) => axios.post(awxConfig.uri + apiPrefix(awxConfig) + path + id + "/cancel/", {}, axiosConfig);
  try {
    let axiosResult;
    try {
      axiosResult = await cancel(jobsPath);
    } catch (err) {
      // a workflow cancelled before its first poll is not known as one yet (jobs.awx_workflow is
      // written by the tracker) : the jobs endpoint does not know its id, the workflow one does
      if (isWorkflow || err?.response?.status !== 404) throw err;
      axiosResult = await cancel("/workflow_jobs/");
    }
    const job = axiosResult.data;
    return job;
  } catch (error) {
    if (error.response && error.response.status === 405) {
      const message = `cannot cancel job id ${id}`;
      logger.error(message);
      throw new Errors.ConflictError(message);
    } else {
      logger.error("Failed to abort awx job: ", error);
      throw new Errors.ApiError(
        `Failed to abort awx job ${id}: ${error.message}`
      );
    }
  }
};
Awx.launch = async function (
  awx,
  ev,
  credentials,
  jobid,
  counter
) {
  var message;
  // the last output line written so far ; the next ones follow it
  counter = counter || 0;

  // we make a copy, we don't mutate the original
  var extravars = { ...ev };

  // get awx data from the extravars
  var invent = extravars?.__inventory__;
  var execenv = extravars?.__executionEnvironment__;
  var instanceGroups = [].concat(extravars?.__instanceGroups__ || []); // always array ! force to array
  var tags = extravars?.__tags__ || "";
  var scmBranch = extravars?.__scmBranch__ || "";
  var check = extravars?.__check__ || false;
  var verbose = extravars?.__verbose__ || false;
  var limit = extravars?.__limit__ || "";
  var diff = extravars?.__diff__ || false;
  var template = extravars?.__template__;

  var awxCredentials = extravars?.__awxCredentials__ || [];
  // a re-run of a job on its failed hosts (Job.relaunch with failedHostsOnly) : AWX's own
  // relaunch of that job, on the hosts it says failed, rather than the template again
  // an Ascender workflow job relaunched from its failed nodes : the same, with `nodes: failed`
  const rerun = extravars?.__relaunchOf__;
  if ((rerun?.scope === "failedHosts" || rerun?.scope === "failedNode") && rerun.awxId) {
    try {
      if (rerun.scope === "failedHosts") await Awx.relaunchFailedHosts(awx, rerun.awxId, jobid, ++counter);
      else await Awx.relaunchFromFailedNodes(awx, rerun.awxId, jobid, ++counter);
      return true;
    } catch (err) {
      message = `failed to relaunch job ${rerun.awxId} ${rerun.scope === "failedHosts" ? "on its failed hosts" : "from its failed nodes"}\n${err.message}`;
      if (!err.jobEnded) await Job.endJobStatus(jobid, counter + 1, "stderr", "failed", message);
      throw jobEnded(new Errors.ApiError(message));
    }
  }
  try {
    const jobTemplate = await Awx.findJobTemplateByName(awx, template);
    logger.debug("Found jobtemplate, id = " + jobTemplate.id);
    // a dry run AWX would not make one (lib/checkMode.js) : AWX ignores the job type and runs
    const refusal = isCheckRun(ev) && awxCheckRefusal(jobTemplate);
    if (refusal) throw noCheckMode(refusal, template);
    await Awx.launchTemplate(
      awx,
      jobTemplate,
      ev,
      invent,
      tags,
      limit,
      check,
      diff,
      verbose,
      credentials,
      awxCredentials,
      execenv,
      instanceGroups,
      scmBranch,
      jobid,
      ++counter
    );
    return true;
  } catch (err) {
    message = "failed to launch awx template " + template + "\n" + err.message;
    // ended once : launchTemplate ends the job itself before it throws, and a second end wrote
    // a second last line and sent a second "failed" mail
    if (!err.jobEnded) await Job.endJobStatus(jobid, counter + 1, "stdout", "failed", message);
    throw jobEnded(new Errors.ApiError(message));
  }
};
Awx.launchTemplate = async function (
  awx,
  template,
  ev,
  invent,
  tags,
  limit,
  check,
  diff,
  verbose,
  credentials,
  awxCredentials,
  execenv,
  instanceGroups,
  scmBranch,
  jobid,
  counter
) {
  var message;
  if (!counter) {
    counter = 0;
  }
  // the template's own credentials, then the form's added to them : the credentials of a launch
  // replace the template's, so they are read only when the form adds some, and only for a job
  // template (a workflow job template has no credentials of its own to keep)
  var awxCredentialList = [];
  if (awxCredentials.length && template.type !== "workflow_job_template") {
    try {
      awxCredentialList = await Awx.findCredentialsByTemplate(awx, template.id);
      logger.notice(`Found ${awxCredentialList.length} existing creds`);
    } catch (e) {
      logger.warning(`The credentials of template ${template.name} could not be read: ${e.message}`);
    }
  }
  // add external ones
  for (let i = 0; i < awxCredentials.length; i++) {
    var ac = awxCredentials[i];
    var credId = await Awx.findCredentialByName(awx, ac);
    logger.debug(`Found awx credential '${ac}'; id = ${credId}`);
    awxCredentialList.push(credId);
  }
  awxCredentialList = [...new Set(awxCredentialList)];

  // get inventory
  var inventory = await Awx.findInventoryByName(awx, invent);
  // get execution environment
  var executionEnvironment = await Awx.findExecutionEnvironmentByName(
    awx,
    execenv
  );

  // get instance groups
  var instanceGroupIds = [];
  for (let index = 0; index < instanceGroups.length; index++) {
    instanceGroupIds.push(
      await Awx.findInstanceGroupByName(awx, instanceGroups[index])
    );
  }

  // get config and go

  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");

  var extravars = { ...ev }; // we make a copy of the main extravars
  // merge credentials now
  extravars = { ...extravars, ...credentials };
  extravars = JSON.stringify(extravars);
  // prep the post data
  var postdata = {
    extra_vars: extravars,
  };
  if (awxCredentialList.length > 0) {
    postdata.credentials = awxCredentialList;
  }
  if (executionEnvironment) {
    postdata.execution_environment = executionEnvironment.id;
  }
  // only when the form names some : an empty list overrode the template's own instance groups
  // (prompt on launch) with none
  if (instanceGroupIds.length) {
    postdata.instance_groups = instanceGroupIds.map((x) => x.id);
  }
  if (inventory) {
    postdata.inventory = inventory.id;
  }
  if (check) {
    postdata.job_type = "check";
  } else {
    postdata.job_type = "run";
  }
  if (diff) {
    postdata.diff_mode = true;
  } else {
    postdata.diff_mode = false;
  }
  if (verbose) {
    postdata.verbosity = 3;
  }
  if (limit) {
    postdata.limit = limit;
  }
  if (scmBranch) {
    postdata.scm_branch = scmBranch;
  }
  if (tags) {
    postdata.job_tags = tags;
  }

  logger.notice("Running template: " + template.name);
  // the names only : the values hold the credentials mapped into the template
  logger.info("extravars: " + Object.keys(safeParse(extravars) || {}).join(", "));
  logger.info("inventory: " + inventory);
  logger.info("execution_environment: " + executionEnvironment);
  logger.info("instance_groups: " + instanceGroups);
  logger.info("credentials: " + awxCredentialList);
  logger.info("check: " + check);
  logger.info("diff: " + diff);
  logger.info("verbose: " + verbose);
  logger.info("tags: " + tags);
  logger.info("limit: " + limit);
  logger.info("scm_branch: " + scmBranch);
  // post
  if (template.related === undefined) {
    message = `Failed to launch, no launch attribute found for template ${template.name}`;
    logger.error(message);
    await Job.endJobStatus(jobid, counter + 1, "stderr", "failed", message);
    throw jobEnded(new Errors.ConflictError(message));
  } else {
    // prepare axiosConfig
    const axiosConfig = getAuthorization(awxConfig);
    // logger.debug("Lauching awx with data : " + JSON.stringify(postdata))
    logger.debug("Launching awx template");
    // launch awx job
    var axiosResult;
    try {
      axiosResult = await axios.post(
        serverOf(awxConfig) + template.related.launch,
        postdata,
        axiosConfig
      );
    } catch (error) {
      message = `failed to launch ${template.name}`;
      if (error.response) {
        logger.error("", error.response.data);
        message += "\r\n" + yaml.stringify(error.response.data);
        await Job.endJobStatus(
          jobid,
          counter + 1,
          "stderr",
          // "failed", not "success". endJobStatus writes the status AND sends the status
          // notification built from it, so a template AWX refused to launch (a missing
          // survey variable, a credential that is not prompt-on-launch) mailed everyone
          // "- success" and then a second mail "- failed" once Awx.launch's own catch
          // corrected the row.
          "failed",
          `Failed to launch template ${template.name}. ${message}`
        );
      } else {
        logger.error("Failed to launch: ", error);
        await Job.endJobStatus(
          jobid,
          counter + 1,
          "stderr",
          // "failed", not "success". endJobStatus writes the status AND sends the status
          // notification built from it, so a template AWX refused to launch (a missing
          // survey variable, a credential that is not prompt-on-launch) mailed everyone
          // "- success" and then a second mail "- failed" once Awx.launch's own catch
          // corrected the row.
          "failed",
          `Failed to launch template ${template.name}. ${error}`
        );
      }
      throw jobEnded(new Errors.ApiError(message));
    }

    // get awx job (= remote job !!)
    var job = axiosResult.data;
    if (job) {
      logger.info(`awx job id = ${job.id}`);
      // log launch ; a workflow is known as one from here (its empty graph, filled by the
      // tracker) : its link and its abort go to the workflow endpoints before the first poll
      const launched = { awx_id: job.id };
      if (job.type === "workflow_job" || job.related?.workflow_nodes) {
        launched.awx_workflow = JSON.stringify({ id: job.id, name: job.name || template.name, status: job.status, nodes: [] });
      }
      await Job.update(launched, jobid);
      // its address in the product's UI, kept on the job (lib/runnerJobLinks.js)
      await rememberRunnerJobUrl(jobid);
      await Job.printJobOutput(
        // as the RTE's own lines (ok: [Running on RTE ...]) : AnsibleForms' word, not AWX's
        `ok: [Launched template ${template.name} with jobid ${job.id}]`,
        "stdout",
        jobid,
        ++counter
      );
      // track the job in the background
      return Awx.trackJob(awx, job, jobid, counter + 1);
    } else {
      // no awx job, end failed
      message = `could not launch job template ${template.name}`;
      await Job.endJobStatus(
        jobid,
        counter,
        "stderr",
        "failed",
        `Failed to launch template ${template.name}`
      );
      logger.error(message);
      throw new Errors.ApiError(message);
    }
  }
};

/**
 * The relaunch body that re-runs an AWX, AAP or Ascender job on the hosts it failed on : its
 * relaunch endpoint (POST /jobs/<id>/relaunch/) with `hosts: failed`, which takes the hosts its
 * job host summaries mark failed (a failed task, or unreachable).
 *
 * Returns:
 *   object: the body.
 */
export function failedHostsRelaunchBody() {
  return { hosts: "failed" };
}

/**
 * The relaunch body that re-runs an Ascender workflow job from its failed nodes : its workflow
 * job relaunch endpoint (POST /workflow_jobs/<id>/relaunch/) with `nodes: failed`, which carries
 * the nodes that succeeded over (prior_run_succeeded) and runs the others again. Read from
 * Ascender's own source (ascender/api/views/workflow.py WorkflowJobRelaunch.post) ; AWX and AAP
 * have no such field.
 *
 * Returns:
 *   object: the body.
 */
export function failedNodesRelaunchBody() {
  return { nodes: "failed" };
}

/**
 * Relaunches a job on AWX, AAP or Ascender through its own relaunch endpoint, and follows the
 * new one as a launched template's job : on its failed hosts (a job, `hosts: failed`), or an
 * Ascender workflow job from its failed nodes (`nodes: failed`).
 *
 * Args:
 *   awx (object): the runner the job ran on.
 *   relaunch (object): { awxId (the AWX job relaunched), workflow (a workflow job), body (the
 *     relaunch body), what (how the output says it : "on its failed hosts") }.
 *   jobid (number): our job.
 *   counter (number): the next output order.
 *
 * Returns:
 *   Promise<any>: the tracker's end (Awx.trackJob, a workflow's included).
 *
 * Raises:
 *   ApiError: the product refused the relaunch (the job ended as failed, saying why).
 */
Awx.relaunchJob = async function (awx, { awxId, workflow = false, body, what }, jobid, counter) {
  const path = workflow ? "workflow_jobs" : "jobs";
  const url = `${awx.uri}${apiPrefix(awx)}/${path}/${encodeURIComponent(awxId)}/relaunch/`;
  logger.notice(`Relaunching AWX ${workflow ? "workflow job" : "job"} ${awxId} ${what}`);
  let job;
  try {
    ({ data: job } = await axios.post(url, body, getAuthorization(awx)));
  } catch (error) {
    const why = error.response ? yaml.stringify(error.response.data) : String(error.message || error);
    await Job.endJobStatus(jobid, counter + 1, "stderr", "failed", `Failed to relaunch job ${awxId} ${what}. ${why}`);
    throw jobEnded(new Errors.ApiError(`The relaunch of job ${awxId} was refused: ${why}`));
  }
  if (!job?.id) {
    await Job.endJobStatus(jobid, counter + 1, "stderr", "failed", `Job ${awxId} was not relaunched`);
    throw jobEnded(new Errors.ApiError(`Job ${awxId} was not relaunched`));
  }
  // step 2 : known on the job as a launched template is (a workflow with its empty graph, filled
  // by the tracker), its link kept, then followed
  const launched = { awx_id: job.id };
  if (workflow || job.type === "workflow_job" || job.related?.workflow_nodes) {
    launched.awx_workflow = JSON.stringify({ id: job.id, name: job.name || "", status: job.status, nodes: [] });
  }
  await Job.update(launched, jobid);
  await rememberRunnerJobUrl(jobid);
  await Job.printJobOutput(`ok: [Relaunched job ${awxId} ${what} with jobid ${job.id}]`, "stdout", jobid, ++counter);
  return Awx.trackJob(awx, job, jobid, counter + 1);
};

/**
 * Re-runs an AWX job on its failed hosts (Job.relaunch with failedHostsOnly) : AWX's relaunch of
 * that job with `hosts: failed`, its extra vars, inventory and credentials as they were.
 *
 * Args:
 *   awx (object): the runner the job ran on.
 *   awxId (number): the AWX job re-run.
 *   jobid (number): our job.
 *   counter (number): the next output order.
 *
 * Returns:
 *   Promise<boolean>: the tracker's end (Awx.trackJob).
 *
 * Raises:
 *   ApiError: AWX refused the relaunch (the job ended as failed, saying why).
 */
Awx.relaunchFailedHosts = function (awx, awxId, jobid, counter) {
  return Awx.relaunchJob(awx, { awxId, body: failedHostsRelaunchBody(), what: "on its failed hosts" }, jobid, counter);
};

/**
 * Relaunches an Ascender workflow job from its failed nodes (Job.relaunch with fromFailedNode) :
 * the nodes that succeeded are carried over, the failed ones and what follows them run again.
 *
 * Args:
 *   awx (object): the runner the workflow job ran on (an Ascender).
 *   awxId (number): the workflow job relaunched.
 *   jobid (number): our job.
 *   counter (number): the next output order.
 *
 * Returns:
 *   Promise<any>: the tracker's end (Awx.trackWorkflowJob).
 *
 * Raises:
 *   ApiError: Ascender refused the relaunch (the job ended as failed, saying why).
 */
Awx.relaunchFromFailedNodes = function (awx, awxId, jobid, counter) {
  return Awx.relaunchJob(awx, { awxId, workflow: true, body: failedNodesRelaunchBody(), what: "from its failed nodes" }, jobid, counter);
};

/**
 * The hosts an AWX, AAP or Ascender job failed on : its job host summaries with `failed`
 * (AWX sets it for a host with failures or unreachable, its `dark` count), page after page.
 *
 * Args:
 *   awx (object): the runner the job ran on.
 *   awxId (number): the AWX job.
 *
 * Returns:
 *   Promise<string[]>: the host names, sorted, each once.
 *
 * Raises:
 *   Error: AWX did not answer (the caller falls back on the stored events).
 */
Awx.failedHosts = async function (awx, awxId) {
  const hosts = new Set();
  let next = `${apiPrefix(awx)}/jobs/${encodeURIComponent(awxId)}/job_host_summaries/?failed=true&page_size=200`;
  // a page at a time : at most 50 (10000 hosts)
  for (let page = 0; next && page < 50; page++) {
    // the first link is ours, the next ones AWX's own (root relative, its API path included)
    const url = page === 0 ? `${awx.uri}${next}` : `${serverOf(awx)}${next}`;
    const { data } = await axios.get(url, getAuthorization(awx));
    for (const r of data?.results || []) {
      if (Number(r.failures) > 0 || Number(r.dark) > 0 || r.failed) {
        const name = r.host_name || r.summary_fields?.host?.name;
        if (name) hosts.add(String(name));
      }
    }
    next = data?.next || null;
  }
  return [...hosts].sort();
};

/**
 * The hosts an AWX, AAP or Ascender job changed something on : its job host summaries with a
 * changed count, as Ascender's has_changes reads them, page after page.
 *
 * Args:
 *   awx (object): the runner the job ran on.
 *   awxId (number): the AWX job.
 *
 * Returns:
 *   Promise<string[]>: the host names, sorted, each once.
 *
 * Raises:
 *   Error: AWX did not answer.
 */
Awx.changedHosts = async function (awx, awxId) {
  const hosts = new Set();
  let next = `${apiPrefix(awx)}/jobs/${encodeURIComponent(awxId)}/job_host_summaries/?changed__gt=0&page_size=200`;
  // a page at a time : at most 50 (10000 hosts)
  for (let page = 0; next && page < 50; page++) {
    const url = page === 0 ? `${awx.uri}${next}` : `${serverOf(awx)}${next}`;
    const { data } = await axios.get(url, getAuthorization(awx));
    for (const r of data?.results || []) {
      if (Number(r.changed) > 0) {
        const name = r.host_name || r.summary_fields?.host?.name;
        if (name) hosts.add(String(name));
      }
    }
    next = data?.next || null;
  }
  return [...hosts].sort();
};

/**
 * How many hosts an AWX, AAP or Ascender job ran on : the count of its job host summaries.
 *
 * Args:
 *   awx (object): the runner the job ran on.
 *   awxId (number): the AWX job.
 *
 * Returns:
 *   Promise<number|null>: the count, null when AWX does not say.
 *
 * Raises:
 *   Error: AWX did not answer.
 */
Awx.hostCount = async function (awx, awxId) {
  const url = `${awx.uri}${apiPrefix(awx)}/jobs/${encodeURIComponent(awxId)}/job_host_summaries/?page_size=1`;
  const { data } = await axios.get(url, getAuthorization(awx));
  return Number.isFinite(Number(data?.count)) ? Number(data.count) : null;
};

// what a tracker returns when it stopped because another node follows the job now
export const TAKEN_OVER = "Followed by another node";

/**
 * Whether the job a tracker follows was taken over by another node (lib/jobResume.js) while
 * this node's heartbeat had lapsed : this tracker then stops, writing nothing more, so the job
 * gets one set of output lines and one end. A database that does not answer is not a take-over :
 * the poll goes on and finds out on its next turn.
 *
 * Args:
 *   jobid (number): the job.
 *
 * Returns:
 *   Promise<boolean>: true when this tracker must stop.
 */
async function takenOver(jobid) {
  const elsewhere = await Promise.resolve().then(() => Job.followedElsewhere(jobid)).catch(() => false);
  if (elsewhere) logger.warning(`Job ${jobid} is followed by another node now: this node stops following it`);
  return elsewhere;
}

/**
 * Poll an AWX job to completion.
 *
 * This is a LOOP, and must stay one. It used to call itself for the next poll, once a
 * second, for as long as the job ran - so an hour-long template built up ~3600 nested
 * async frames, and every one of them held its own `o` / `previousoutput` alive: AWX has
 * no incremental output, so those are each a full copy of the job's stdout so far. A job
 * with a few MB of output therefore retained hundreds of MB until it finished and the
 * whole chain finally unwound, on top of a real risk of exhausting the stack.
 *
 * Each place that used to recurse now assigns the next iteration's parameters and
 * `continue`s, so only the current poll's output is reachable.
 */
Awx.trackJob = async function (awx, job, jobid, counter, previousoutput, previousoutput2 = undefined, lastrun = false, _retryCount = 0) {
  // workflow jobs have no stdout of their own, we track them node by node
  if (job.type === "workflow_job" || job.related?.workflow_nodes) {
    return Awx.trackWorkflowJob(awx, job, jobid, counter);
  }
  // AWX_WEBSOCKET on : the job followed on its runner's websocket (#1612), read when AWX pushes
  // a line of its output or its end, not polled ; null when off, or no runner
  const stream = awx ? followJob(awx, `${awx.uri}${apiPrefix(awx)}`, job?.id) : null;
  try {
    return await trackSingleJob(stream, awx, job, jobid, counter, previousoutput, previousoutput2, lastrun);
  } finally {
    stream?.release();
  }
};

/**
 * Follows a single AWX job until it ends : its output and events stored as they come, its
 * final output and status once it has ended (Awx.trackJob's loop).
 *
 * Args:
 *   stream (Follower|null): the job on the runner's websocket (followJob) ; null : polled.
 *   awx (object): the runner.
 *   job (object): the AWX job, as launched.
 *   jobid (number): the job in AnsibleForms.
 *   counter (number): the last output row written.
 *   previousoutput (string|undefined): the output read last.
 *   previousoutput2 (string|undefined): the output read before it.
 *   lastrun (boolean): the job had ended at the last read.
 *
 * Returns:
 *   Promise<boolean|string>: true when it succeeded, else the message it ended with.
 */
const trackSingleJob = async function (stream, awx, job, jobid, counter, previousoutput, previousoutput2 = undefined, lastrun = false) {
  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  var message;
  // the order of the first row this tracking can write : the rows from here on are the
  // stdout chunks that the final stdout replaces when the job has ended
  const firstOrder = counter;
  // prepare axiosConfig
  const axiosConfig = getAuthorization(awxConfig);
  // the stdout of this job was too large to display : told the user once already
  var toldTooLarge = false;
  // AWX failing to answer, in a row (contactTolerance)
  const contact = contactTolerance();
  // the job's events (AWX's job events, as an RTE's af_events plugin writes them) : read in the
  // background while the job runs, the rest once it has ended ; never a reason to fail the job
  let followed = job;
  const events = createAwxEventReader({
    jobid,
    fetchPage: (after, size) => Awx.getJobEvents(awx, followed, after, size),
  });
  for (;;) {
  // taken over by another node (this one's heartbeat lapsed) : that node follows it now
  if (await takenOver(jobid)) {
    events.stop();
    return TAKEN_OVER;
  }
  logger.info(`searching for job with id ${job.id}`);
  try {
    // get job info
    const axiosResult = await axios.get(serverOf(awxConfig) + job.url, axiosConfig);
    var j = axiosResult.data;
    if (j) {
      // its new events, in the background
      followed = j;
      events.poll();
      // logger.debug(inspect(j))
      logger.debug(`awx job status: ` + j.status);
      try {
        // get text output
        const o = await Awx.getJobTextOutput(awx, job);

        var incrementIssue = false;
        var output = o;
        // AWX's "too large to display" placeholder (issue #733). The download format that
        // getJobTextOutput reads is not limited, so AWX should never send it ; should one
        // still do, it is no log and is never diffed - as the display format's answer it took
        // the increment-issue path, deleted the last stored chunk and wrote nothing from then
        // on. Say once why the log stops, keep what is stored, and keep polling.
        const tooLarge = isStdoutTooLarge(o);
        if (tooLarge) {
          output = "";
          if (!toldTooLarge) {
            await Job.printJobOutput(o, "stderr", jobid, ++counter);
            toldTooLarge = true;
          }
        } else if (output && previousoutput) {
          // does the previous output fit in the new
          if (output.includes(previousoutput)) {
            output = output.substring(previousoutput.length);
          } else {
            if (output && previousoutput2) {
              // here we have an output problem, the incremental of AWX can sometimes deviate
              // and the last output was wrong, in this case we remove the last output from the db and take the second last output
              // as last reference.
              incrementIssue = true;
              // logger.error("Incremental problem")
              output = output.substring(previousoutput2.length);
            }
          }
        }
        // the increment issue (if true) will remove the last entry before add the new (corrected) one.
        const abort_requested = await Job.printJobOutput(
          output,
          "stdout",
          jobid,
          ++counter,
          incrementIssue
        );
        if (abort_requested) {
          await Job.printJobOutput(
            "Abort requested",
            "stderr",
            jobid,
            ++counter
          );
          try {
            // we try to abort the job
            await Awx.abortJob(awx, j.id);
            await Job.resetAbortRequested(jobid);
            await events.finish();
            await Job.endJobStatus(
              jobid,
              ++counter,
              "stderr",
              "aborted",
              "Aborted job",
              j.artifacts
            );
            return "Aborted job";
          } catch (error) {
            // 405 : AWX is cancelling already (the abort sent the cancel straight away)
            if (error instanceof Errors.ConflictError) {
              await Job.resetAbortRequested(jobid);
              await events.finish();
              await Job.endJobStatus(jobid, ++counter, "stderr", "aborted", "Aborted job", j.artifacts);
              return "Aborted job";
            }
            // abort failed... , revert abort request
            await Job.printJobOutput(
              "Abort request denied, reverting abort request",
              "stderr",
              jobid,
              ++counter
            );
            await Job.resetAbortRequested(jobid);
            // next poll (was: recurse) - previousoutput becomes the second last
            job = j;
            ++counter;
            if (!tooLarge) {
              previousoutput2 = previousoutput;
              previousoutput = o;
            }
            lastrun = j.finished;
            contact.ok();
            continue;
          }
        } else {
          if (j.finished && lastrun) {
            // the job has ended : once AWX has saved all its events, its stdout and its events
            // are final (AWX reports the end a moment before it has saved the last ones)
            const final = await Awx.finalJobRead(awx, jobid, j, o);
            j = final.job;
            // AWX assembles a running job's stdout from its events, which land slightly out of
            // order, so the chunks cut from it while it ran can miss or repeat a line (issue
            // #735) : store the final stdout once, in their place - never the too-large placeholder
            if (final.output && !isStdoutTooLarge(final.output)) {
              await Job.replaceTrackedOutput(jobid, firstOrder, final.output);
            }
            // and its last events, before it ends : the job page has them all once it has ended
            await events.finish();
            if (j.status === "successful") {
              await Job.endJobStatus(
                jobid,
                ++counter,
                "stdout",
                "success",
                `ok: [Successfully completed template ${j.name}]`,
                j.artifacts
              );
              return true;
            } else {
              // if error, end with status (aborted or failed)
              var status = "failed";
              message = `Template ${j.name} completed with status ${j.status}`;
              if (j.status == "canceled") {
                status = "aborted";
                message = `Template ${j.name} was aborted`;
                await Job.resetAbortRequested(jobid);
              }
              // the line written : a failure as the RTE's ([ERROR]: ...), an abort as it is
              await Job.endJobStatus(
                jobid,
                ++counter,
                "stderr",
                status,
                status == "failed" ? `[ERROR]: ${message}` : message,
                j.artifacts
              );
              return message;
            }
          } else {
            // not finished, try again : a second later ; followed by the websocket, once AWX
            // pushes a line of its output or its end (the lines pushed together, one read), or
            // the safety wait - an abort asked meanwhile still seen within a second
            if (stream?.live() && !j.finished) {
              for (let waited = 0; waited < WEBSOCKET_TIMING.safetySeconds; waited++) {
                if (await stream.wait(1000)) {
                  await stream.settle(WEBSOCKET_TIMING.jobSettleMs);
                  break;
                }
                if (!stream.live() || (await Job.isAbortRequested(jobid))) break;
              }
            } else {
              await delay(1000);
            }
            if (j.finished) {
              logger.debug("Getting final stdout");
            }
            // next poll (was: recurse). After an increment issue the SECOND last output
            // is the reliable reference, so it is the one carried forward.
            job = j;
            ++counter;
            // a placeholder poll changes nothing : the next real output is diffed against
            // the last real one
            if (!tooLarge) {
              previousoutput2 = incrementIssue ? previousoutput2 : previousoutput;
              previousoutput = o;
            }
            lastrun = j.finished;
            contact.ok();
            continue;
          }
        }
      } catch (err) {
        message = err.toString();
        logger.error(message);
        const r = contact.failed();
        if (r.giveUp) {
          events.stop();
          return lostContact(jobid, counter + 1, job, message);
        }
        logger.warning(`Retrying jobid ${jobid} [${r.failures}] in ${r.waitMs / 1000}s`);
        await delay(r.waitMs);
        // retry the SAME poll : job, counter and both outputs stay as they were
        continue;
      }
    } else {
      message = `could not find job with id ${job.id}`;
      logger.error(message);
      const r = contact.failed();
      if (r.giveUp) {
        events.stop();
        return lostContact(jobid, counter + 1, job, message);
      }
      logger.warning(`Retrying jobid ${jobid} [${r.failures}] in ${r.waitMs / 1000}s`);
      await delay(r.waitMs);
      // retry the SAME poll, as above
      continue;
    }
  } catch (e) {
    // the status itself did not come : the same tolerance - one failed request used to end a
    // job that was running fine in AWX
    logger.error("Failed to track job: ", e);
    const r = contact.failed();
    if (r.giveUp) {
      events.stop();
      return lostContact(jobid, counter + 1, job, e.message);
    }
    logger.warning(`AWX did not answer for jobid ${jobid} [${r.failures}], retrying in ${r.waitMs / 1000}s`);
    await delay(r.waitMs);
    continue;
  }
  }
};
// format a workflow (node) status line ; Helpers.formatOutput() colors these by status
// a node's line carries its id (#42) : two nodes of one name (one template run twice) stay apart
// and, after it, what else the banner says of it : which attempt it is (attempt 2 of 3, an
// Ascender node with retries), or that it was carried over from the run this one relaunched
function workflowStatusLine(prefix, name, status, banner = false, id = null, suffix = "") {
  var line = `${prefix} [${name}] (${status})${id ? ` #${id}` : ""}${suffix ? ` ${suffix}` : ""}`;
  if (banner) line += " " + "*".repeat(Math.max(5, 79 - line.length));
  return line;
}
/**
 * A node of an AWX, AAP or Ascender workflow job, simplified to what the output and the graph
 * need. Ascender's own fields (#1082) : a node with automatic retries (max_retries) says how many
 * it made (retry_attempts) and the jobs of its earlier attempts (retried_jobs) ; its failed job
 * while a retry is still to come is `retrying`, not failed. A node carried over by a relaunch from
 * the failed nodes (prior_run_succeeded) has no job : it is successful, in the time it took in the
 * run it comes from (prior_run_elapsed), and marked carried ; one forced as successful says so,
 * and why (forced_success_reason).
 *
 * A node whose job runs has the time its job started (started), which the graph counts its time
 * up from (#1530) : AWX only fills in a job's elapsed once it ended, and a workflow node's
 * summary of its job has no start, so it comes from the unified jobs (runningJobStarts).
 *
 * Args:
 *   n (object): the node, as the api returned it.
 *   running (boolean): the workflow job has not ended (a failed attempt may still be retried).
 *   started (string|null): when the node's job started (ISO), null when not known.
 *
 * Returns:
 *   object: the node as the graph stores it.
 */
export function workflowNodeOf(n, running = true, started = null) {
  const jobStatus = n.summary_fields?.job?.status;
  const carried = !!n.prior_run_succeeded;
  let status = jobStatus || (carried ? "successful" : n.do_not_run ? "skipped" : "pending");
  const maxRetries = Number(n.max_retries) || 0;
  const attempts = Number(n.retry_attempts) || 0;
  const type = n.summary_fields?.job?.type || n.summary_fields?.unified_job_template?.unified_job_type || "job";
  // a failed attempt with a retry still to come (Ascender's retry_pending) : not failed yet
  if (running && maxRetries > attempts && (status === "failed" || status === "error") && type !== "workflow_approval") status = "retrying";
  const node = {
    id: n.id,
    name: n.summary_fields?.job?.name || n.summary_fields?.unified_job_template?.name || `node ${n.id}`,
    type,
    status,
    // the job's own status, whatever the graph shows (an attempt waiting for its retry failed)
    job_status: jobStatus || null,
    elapsed: (carried && !n.job ? Number(n.prior_run_elapsed) : n.summary_fields?.job?.elapsed) || 0,
    job: n.job,
    job_url: n.related?.job,
    success_nodes: n.success_nodes || [],
    failure_nodes: n.failure_nodes || [],
    always_nodes: n.always_nodes || [],
    // Ascender's conditional links : taken on the parent's outcome (trigger) when an artifact of
    // it matches ; AWX and AAP have none
    condition_edges: conditionEdges(n),
    do_not_run: n.do_not_run || false,
  };
  // Ascender's retries, carried over and forced nodes : only where there are some
  if (maxRetries > 0) {
    node.max_retries = maxRetries;
    node.retry_attempts = attempts;
    node.retried_jobs = (Array.isArray(n.retried_jobs) ? n.retried_jobs : []).map(Number).filter(Boolean).sort((a, b) => a - b);
  }
  // its job runs : when it started, the graph counts its time up from it (only then, so the
  // graph's JSON stays the same once it ended, and the polls slow down)
  if (started && (status === "running" || status === "retrying")) node.started = started;
  if (carried) node.carried = true;
  if (n.forced_success) {
    node.forced_success = true;
    node.forced_success_reason = String(n.forced_success_reason || "");
  }
  return node;
}

/**
 * The attempts of a workflow node whose output a job prints : one per job it ran (its earlier
 * attempts' jobs, then its job), each with its number among the attempts it may make. A node
 * without retries has one, its job.
 *
 * Args:
 *   node (object): the node (workflowNodeOf).
 *
 * Returns:
 *   object[]: [{ job (its id), attempt (from 1), of (how many it may make, 0 : no retries),
 *     current (its job now), key (what the printed output is tracked by), total (how many
 *     attempts it made so far) }].
 */
export function nodeAttempts(node) {
  const retried = Array.isArray(node?.retried_jobs) ? node.retried_jobs : [];
  const jobs = [...retried.filter((id) => id !== node.job), ...(node?.job ? [node.job] : [])];
  const of = Number(node?.max_retries) > 0 ? Number(node.max_retries) + 1 : 0;
  return jobs.map((job, i) => ({
    job,
    attempt: i + 1,
    of,
    current: job === node.job,
    key: of ? `${node.id}:${i + 1}` : String(node.id),
    // how many attempts it made so far : one only, its banner names no attempt
    total: jobs.length,
  }));
}

/**
 * What a node's banner says of its attempt : "attempt 2 of 3" once the node was retried (the
 * attempt after the first, or the first when a retry followed it) ; nothing for a node without
 * retries, or one whose first attempt is its only one (it succeeded, or none followed yet).
 *
 * Args:
 *   a (object): the attempt (nodeAttempts).
 *
 * Returns:
 *   string: the words, '' for none.
 */
export function attemptLabel(a) {
  if (!a?.of) return "";
  if (a.attempt > 1 || Number(a.total) > 1) return `attempt ${a.attempt} of ${a.of}`;
  return "";
}

/**
 * A list url with its page size : AWX returns 25 items a page unless asked for more.
 *
 * Args:
 *   url (string): the list's url, with or without a query.
 *   size (number): the items a page.
 *
 * Returns:
 *   string: the url with page_size set (a page_size it had replaced).
 */
export function withPageSize(url, size) {
  const [path, query = ""] = String(url).split("?");
  const params = query.split("&").filter((p) => p && !p.startsWith("page_size="));
  params.push(`page_size=${size}`);
  return `${path}?${params.join("&")}`;
}

/**
 * The wait before the next poll of a running workflow (#1611) : one second while its nodes
 * change, longer and longer (half as long again each time, rounded up) while none does, up to
 * AWX_WORKFLOW_POLL_MAX_SECONDS.
 *
 * Args:
 *   previous (number): the last wait, in seconds.
 *   changed (boolean): the workflow (its status or a node's) changed since the last poll.
 *   max (number): the longest wait, in seconds.
 *
 * Returns:
 *   number: the next wait, in seconds.
 */
export function nextWorkflowPoll(previous, changed, max) {
  const top = Math.max(1, Number(max) || 1);
  if (changed) return 1;
  return Math.min(top, Math.max(1, Math.ceil((Number(previous) || 1) * 1.5)));
}

/**
 * The longest wait between two polls of a running workflow : AWX_WORKFLOW_POLL_MAX_SECONDS ; at
 * least the websocket's safety wait while the AWX websocket follows the workflow (#1612), whose
 * events end a wait as soon as the workflow changes : the wait is then only the safety net.
 *
 * Args:
 *   followed (boolean): the AWX websocket follows the workflow now.
 *   pollMax (number): AWX_WORKFLOW_POLL_MAX_SECONDS.
 *   safetySeconds (number): the longest wait while the socket follows it.
 *
 * Returns:
 *   number: the longest wait, in seconds.
 */
export function workflowPollMax(followed, pollMax, safetySeconds) {
  return followed ? Math.max(Number(pollMax) || 1, Number(safetySeconds) || 1) : Number(pollMax) || 1;
}

/**
 * The jobs of a workflow's nodes that run now : the ones whose start the graph needs (#1530).
 *
 * Args:
 *   nodes (object[]): the nodes, as the api returned them.
 *
 * Returns:
 *   number[]: their jobs' ids, each once ; none when no node's job runs.
 */
export function runningNodeJobs(nodes) {
  const ids = (nodes || []).filter((n) => n?.job && n.summary_fields?.job?.status === "running").map((n) => Number(n.job));
  return [...new Set(ids)].filter(Boolean);
}

/**
 * When the jobs of a workflow's running nodes started : one request to the unified jobs, by
 * their ids (id__in), whatever their type (a job, a project update, an inner workflow), and
 * none when no node runs. AWX's workflow nodes say nothing of their job's start, and its
 * elapsed stays 0 until it ended. A failure costs the graph its live times only, never the poll.
 * A job's start never changes once it has one : the ones in `known` (the tracker's, kept from
 * read to read) are not asked again, so a node that runs long costs one request, not one a read.
 *
 * Args:
 *   awx (object): the runner.
 *   nodes (object[]): the nodes, as the api returned them.
 *   axiosConfig (object): the request's authorization (getAuthorization).
 *   known (Map): job id -> its start, as read before ; the starts read now are added to it.
 *
 * Returns:
 *   Promise<object>: job id -> when it started (ISO), for the running nodes' jobs that have
 *     one ; {} when none runs. On a failure, only the ones already known.
 */
export async function runningJobStarts(awx, nodes, axiosConfig, known = new Map()) {
  const ids = runningNodeJobs(nodes);
  if (!ids.length) return {};
  // step 1 : the starts not known yet, in one request
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) {
    try {
      // one page for them all : as many as there are ids
      const url = `${awx.uri}${apiPrefix(awx)}/unified_jobs/?id__in=${unknown.join(",")}&page_size=${unknown.length}`;
      const res = await axios.get(url, axiosConfig);
      // each job's start, the ones that have one (a job still waiting has none : asked again)
      for (const j of res.data?.results || []) if (j?.started) known.set(Number(j.id), j.started);
    } catch (e) {
      logger.debug(`awx workflow : the running nodes' starts could not be read: ${e.message}`);
    }
  }
  // step 2 : the running jobs' starts
  return Object.fromEntries(ids.filter((id) => known.has(id)).map((id) => [id, known.get(id)]));
}

// get the nodes of an awx workflow job, simplified to what we need for output and visualization ;
// `starts` : the running jobs' starts read before (runningJobStarts), kept by the tracker
Awx.getWorkflowNodes = async function (awx, job, starts = new Map()) {
  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  if (!job.related?.workflow_nodes) return [];
  const axiosConfig = getAuthorization(awxConfig);
  var results = [];
  // up to 200 nodes a page : a workflow of more than AWX's default 25 costs one call, not two or
  // more, on every poll (#1611)
  var url = withPageSize(job.related.workflow_nodes, 200);
  // the node list is paginated, follow the next links
  while (url) {
    const axiosResult = await axios.get(serverOf(awxConfig) + url, axiosConfig);
    results = results.concat(axiosResult.data?.results || []);
    url = axiosResult.data?.next;
  }
  // a workflow that ended retries nothing more : a failed attempt is then failed
  const running = !job.finished && !["successful", "failed", "error", "canceled"].includes(job.status);
  // when the running nodes' jobs started : the graph counts their time up (#1530)
  const started = await runningJobStarts(awx, results, axiosConfig, starts);
  return results.map((n) => workflowNodeOf(n, running, started[Number(n.job)] || null));
};
/**
 * The conditional links of an Ascender workflow node : one per child, with what takes it. A
 * child listed in condition_nodes but not in condition_edges (an older Ascender) is taken on
 * success, its condition unknown.
 *
 * Args:
 *   n (object): the node, as the api returned it.
 *
 * Returns:
 *   object[]: [{ id, trigger, artifact_key, operator, expected_value }], [] on AWX and AAP.
 */
function conditionEdges(n) {
  const edges = (Array.isArray(n.condition_edges) ? n.condition_edges : [])
    .filter((e) => e && e.id != null)
    .map((e) => ({
      id: e.id,
      trigger: ["success", "failure", "always"].includes(e.trigger) ? e.trigger : "success",
      artifact_key: e.artifact_key || "",
      operator: e.operator === "ne" ? "ne" : "eq",
      expected_value: e.expected_value ?? "",
    }));
  const known = new Set(edges.map((e) => e.id));
  (Array.isArray(n.condition_nodes) ? n.condition_nodes : [])
    .filter((id) => !known.has(id))
    .forEach((id) => edges.push({ id, trigger: "success", artifact_key: "", operator: "eq", expected_value: "" }));
  return edges;
}
/**
 * The extra vars and the artifacts of one node's job of an AWX workflow : what the job page's
 * node shows (Show variables, Show artifacts). An approval or a project update has neither : {}.
 *
 * Args:
 *   awx (object): the runner.
 *   node (object): the node, as getWorkflowNodes stored it ({ job, job_url, type }).
 *
 * Returns:
 *   Promise<object>: { extravars, artifacts } - both objects, {} when there are none.
 */
Awx.getNodeJobData = async function (awx, node) {
  if (!awx) throw new Errors.ApiError("No AWX runner given");
  if (!node?.job) return { extravars: {}, artifacts: {} };
  // its own link, else the job's (a graph stored before the link was kept)
  const url = node.job_url ? serverOf(awx) + node.job_url : awx.uri + apiPrefix(awx) + "/jobs/" + node.job + "/";
  const { data } = await axios.get(url, getAuthorization(awx));
  const asObject = (value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    if (typeof value !== "string" || !value.trim()) return {};
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      // AWX keeps a job's extra_vars as JSON ; anything else is not shown
      return {};
    }
  };
  return { extravars: asObject(data?.extra_vars), artifacts: asObject(data?.artifacts) };
};
// track an awx workflow job ; poll the workflow nodes, dump the output of every
// finished node and store the workflow graph as json for visualization
Awx.trackWorkflowJob = async function (
  awx,
  job,
  jobid,
  counter,
  printedNodeIds = [],
  previousWorkflowJson = "",
  _retryCount = 0
) {
  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  const axiosConfig = getAuthorization(awxConfig);
  // what the output holds already, by attempt (nodeAttempts' key : a node's id, or its id and the
  // attempt when it has retries ; a carried node's id and "carried") - each attempt of a node is
  // a job of its own, printed once in a block of its own (#1082)
  const printed = new Set((printedNodeIds || []).map(String));
  // AWX failing to answer, in a row (contactTolerance)
  const contact = contactTolerance();
  // the wait before the next poll, in seconds (nextWorkflowPoll) : one, longer while nothing changes
  let pollSeconds = 1;
  // the running nodes' jobs' starts, read once each (runningJobStarts)
  const starts = new Map();
  // AWX_WEBSOCKET on : the workflow followed on its runner's websocket (#1612), whose events end
  // a wait early ; null when off. Polling stays the fallback : while the socket does not follow
  // it, the waits are the ones without the setting
  const stream = followWorkflow(awxConfig, `${awxConfig.uri}${apiPrefix(awxConfig)}`, job?.id);
  try {
    for (;;) {
      // taken over by another node (this one's heartbeat lapsed) : that node follows it now
      if (await takenOver(jobid)) return TAKEN_OVER;
      try {
        // get workflow job info
        const axiosResult = await axios.get(serverOf(awxConfig) + job.url, axiosConfig);
        var j = axiosResult.data;
        if (!j) throw new Error(`could not find workflow job with id ${job.id}`);
        logger.debug(`awx workflow job status: ` + j.status);
        // get the workflow nodes
        const nodes = await Awx.getWorkflowNodes(awx, j, starts);
        // store the workflow graph json, the client uses this to visualize the workflow
        const workflowJson = JSON.stringify({
          id: j.id,
          name: j.name,
          status: j.status,
          nodes,
        });
        if (workflowJson != previousWorkflowJson) {
          await Job.update({ awx_workflow: workflowJson }, jobid);
        }
        // a node carried over from the run this one relaunched (Ascender's relaunch from the
        // failed nodes) : said once, under a banner of its own - it ran no job here
        for (const node of nodes.filter((n) => n.carried && !n.job && !printed.has(`${n.id}:carried`))) {
          const banner = workflowStatusLine("WORKFLOW NODE", node.name, node.status, true, node.id, "carried over");
          const why = node.forced_success ? `, forced as successful: ${node.forced_success_reason || "no reason given"}` : "";
          await Job.printJobOutput(`${banner}\nok: [carried over from the previous run${why}]`, "stdout", jobid, ++counter);
          printed.add(`${node.id}:carried`);
        }
        // dump the output of the attempts that just finished (in completion order) : every job a
        // node ran, an earlier attempt superseded by a retry included
        const finishedStatuses = ["successful", "failed", "error", "canceled"];
        for (const node of nodes) {
          for (const a of nodeAttempts(node)) {
            if (printed.has(a.key)) continue;
            // its job now : printed once it has ended (a failed one waiting for its retry too) ;
            // an earlier attempt has ended by definition
            if (a.current && !finishedStatuses.includes(node.job_status || node.status)) continue;
            var nodeOutput = "";
            // the attempt's job, once read : its events are stored after its output
            var child = null;
            // its status as its job says it (an earlier attempt failed, whatever the node is now)
            var attemptStatus = a.current ? node.job_status || node.status : "failed";
            try {
              // get the child job (job, project_update, workflow_approval, ...) and grab its output ;
              // an earlier attempt's job is of the same kind, at the same place but its id
              const url = a.current
                ? serverOf(awxConfig) + node.job_url
                : node.job_url
                  ? serverOf(awxConfig) + String(node.job_url).replace(/\/\d+\/?$/, `/${a.job}/`)
                  : `${awxConfig.uri}${apiPrefix(awxConfig)}/jobs/${a.job}/`;
              const childResult = await axios.get(url, axiosConfig);
              // its output and (below) its events : once AWX has saved all of them (it reports
              // the node as ended a moment before it has saved its last events)
              const final = await Awx.finalJobRead(awx, jobid, childResult.data);
              child = final.job;
              nodeOutput = final.output || "";
              if (child?.status && finishedStatuses.includes(child.status)) attemptStatus = child.status;
            } catch (e) {
              logger.warning(
                `Failed to get output of workflow node ${node.name} (job ${a.job}): ${e.message}`
              );
            }
            const banner = workflowStatusLine(
              "WORKFLOW NODE",
              node.name,
              attemptStatus,
              true,
              node.id,
              // which attempt, only once it was retried : a node that succeeded at its first attempt
              // reads as one without retries
              attemptLabel(a)
            );
            await Job.printJobOutput(
              `${banner}\n${nodeOutput}`.trim(),
              "stdout",
              jobid,
              ++counter
            );
            printed.add(a.key);
            // its events, after the nodes' before it : in the order of the output, so its lines
            // pair with them
            await Awx.storeNodeEvents(awx, jobid, child);
          }
        }
        // check for abort request
        const abort_requested = await Job.isAbortRequested(jobid);
        if (abort_requested) {
          await Job.printJobOutput("Abort requested", "stderr", jobid, ++counter);
          try {
            // we try to abort the workflow job
            await Awx.abortJob(awx, j.id, true);
            await Job.resetAbortRequested(jobid);
            await Job.endJobStatus(
              jobid,
              ++counter,
              "stderr",
              "aborted",
              "Aborted workflow job"
            );
            return "Aborted workflow job";
          } catch (error) {
            // 405 : AWX is cancelling already (the abort sent the cancel straight away)
            if (error instanceof Errors.ConflictError) {
              await Job.resetAbortRequested(jobid);
              await Job.endJobStatus(jobid, ++counter, "stderr", "aborted", "Aborted workflow job");
              return "Aborted workflow job";
            }
            // abort failed... , revert abort request
            await Job.printJobOutput(
              "Abort request denied, reverting abort request",
              "stderr",
              jobid,
              ++counter
            );
            await Job.resetAbortRequested(jobid);
          }
        }
        if (j.finished) {
          // print a summary of all the nodes with their status
          // the workflow's banner, then a line per node, its status in one column
          // (lib/workflowSummary.js : the same as a workflow on the RTE)
          var summary = [workflowStatusLine("WORKFLOW", j.name, j.status, true)];
          summary.push(...workflowSummaryLines(nodes.map((node) => ({ id: node.id, name: node.name, status: node.status }))));
          await Job.printJobOutput(summary.join("\n"), "stdout", jobid, ++counter);
          if (j.status === "successful") {
            await Job.endJobStatus(
              jobid,
              ++counter,
              "stdout",
              "success",
              `ok: [Successfully completed workflow ${j.name}]`
            );
            return true;
          } else {
            // if error, end with status (aborted or failed)
            var status = "failed";
            var message = `Workflow ${j.name} completed with status ${j.status}`;
            if (j.status == "canceled") {
              status = "aborted";
              message = `Workflow ${j.name} was aborted`;
              await Job.resetAbortRequested(jobid);
            }
            // the line written : a failure as the RTE's ([ERROR]: ...), an abort as it is
            await Job.endJobStatus(
              jobid,
              ++counter,
              "stderr",
              status,
              status == "failed" ? `[ERROR]: ${message}` : message
            );
            return message;
          }
        }
        // not finished, try again : a loop, not a call per second, so a workflow that runs for
        // hours does not hold one stack frame (and its node list) for every poll. The wait grows
        // while nothing changes (#1611), a second at a time, so an abort asked meanwhile is still
        // seen within a second : the next poll sends it. While the AWX websocket follows the
        // workflow (#1612) it is not polled : the next read waits for AWX's next event of it,
        // or the socket's safety wait
        const pollMax = appConfig.awxWorkflowPollMaxSeconds;
        const live = stream?.live() === true;
        const most = workflowPollMax(live, pollMax, WEBSOCKET_TIMING.safetySeconds);
        pollSeconds = live ? most : nextWorkflowPoll(pollSeconds, workflowJson != previousWorkflowJson, most);
        for (let waited = 0; waited < pollSeconds; waited++) {
          // a second, or less : an event of the workflow pushed on the socket ends the wait,
          // the ones pushed with it taken by the same read
          if (stream ? await stream.wait(1000) : await delay(1000, false)) {
            if (live) await stream.settle(WEBSOCKET_TIMING.settleMs);
            break;
          }
          // the socket fell back to polling meanwhile : no longer than polling waits
          if (stream && !stream.live() && waited + 1 >= pollMax) break;
          if (waited + 1 < pollSeconds && (await Job.isAbortRequested(jobid))) break;
        }
        job = j;
        counter++;
        previousWorkflowJson = workflowJson;
        contact.ok();
      } catch (err) {
        const message = err.toString();
        logger.error(message);
        const r = contact.failed();
        if (r.giveUp) return lostContact(jobid, counter + 1, job, message);
        logger.warning(`Retrying jobid ${jobid} [${r.failures}] in ${r.waitMs / 1000}s`);
        await delay(r.waitMs);
      }
    }
  } finally {
    // done (ended, aborted, lost, taken over) : the socket no longer subscribes to it
    stream?.release();
  }
};
/**
 * The AWX job (or workflow job) a job launched, as AWX knows it now : for following it again
 * after the node that followed it stopped (Awx.resume).
 *
 * Args:
 *   awx (object): the runner.
 *   awxId (number): the AWX job id (jobs.awx_id).
 *   isWorkflow (boolean): a workflow job (jobs.awx_workflow is set).
 *
 * Returns:
 *   Promise<object|null>: the AWX job, or null when AWX no longer knows it (404).
 *
 * Raises:
 *   Error: AWX did not answer, or answered another error.
 */
Awx.findRemoteJob = async function (awx, awxId, isWorkflow = false) {
  if (!awx) throw new Errors.ApiError("No AWX runner given");
  const get = (path) => axios.get(awx.uri + apiPrefix(awx) + path + awxId + "/", getAuthorization(awx));
  try {
    return (await get(isWorkflow ? "/workflow_jobs/" : "/jobs/")).data || null;
  } catch (err) {
    if (err?.response?.status !== 404) throw err;
    // a workflow stopped before its first poll is not known as one yet (jobs.awx_workflow is
    // written by the tracker) : the workflow endpoint may still know its id
    if (isWorkflow) return null;
    try {
      return (await get("/workflow_jobs/")).data || null;
    } catch (err2) {
      if (err2?.response?.status === 404) return null;
      throw err2;
    }
  }
};

/**
 * What a job's output holds already of its workflow's nodes : their banners, written once per
 * attempt by trackWorkflowJob (WORKFLOW NODE [name] (status) #id ****, with `attempt 2 of 3` for
 * a node with retries, `carried over` for a node carried over from the run relaunched), as
 * nodeAttempts keys them : so a workflow followed again prints only what it did not.
 *
 * Args:
 *   rows (object[]): the job's output rows ({ output }).
 *
 * Returns:
 *   string[]: the keys (a node's id ; its id and attempt, "12:2" ; its id and "carried").
 */
export function printedWorkflowKeys(rows) {
  const keys = new Set();
  for (const row of rows || []) {
    const re = /^WORKFLOW NODE \[.*\] \(\w+\) #(\d+)(?: attempt (\d+) of \d+| (carried over))? \*{5,}$/gm;
    let m;
    while ((m = re.exec(String(row?.output || ""))) !== null) {
      keys.add(m[2] ? `${m[1]}:${m[2]}` : m[3] ? `${m[1]}:carried` : m[1]);
    }
  }
  return [...keys];
}

/**
 * The ids of the workflow nodes whose output a job holds (a banner of theirs, whatever attempt).
 *
 * Args:
 *   rows (object[]): the job's output rows ({ output }).
 *
 * Returns:
 *   number[]: the node ids.
 */
export function printedWorkflowNodeIds(rows) {
  const ids = new Set();
  for (const row of rows || []) {
    const re = /^WORKFLOW NODE \[.*\] \(\w+\) #(\d+)(?: attempt \d+ of \d+| carried over)? \*{5,}$/gm;
    let m;
    while ((m = re.exec(String(row?.output || ""))) !== null) ids.add(Number(m[1]));
  }
  return [...ids];
}

/**
 * Follows again an AWX job its node stopped following (a restart, a replaced pod) : the job
 * ends with what AWX reports, its notifications sent as usual. A job's stdout tracked so far is
 * dropped and read again in full (AWX keeps all of it), so the output has no gap ; a workflow
 * goes on from the nodes whose output it holds.
 *
 * Args:
 *   awx (object): the runner.
 *   row (object): the job ({ id, awx_id, awx_workflow }).
 *
 * Returns:
 *   Promise<any>: what the tracker returns, once the job has ended ; null when AWX no longer
 *     knows the job (it was not resumed).
 */
Awx.resume = async function (awx, row) {
  const jobid = row.id;
  const isWorkflow = !!row.awx_workflow;
  const remote = await Awx.findRemoteJob(awx, row.awx_id, isWorkflow);
  if (!remote) return null;
  const rows = await Job.outputRows(jobid);
  const workflow = isWorkflow || remote.type === "workflow_job" || !!remote.related?.workflow_nodes;
  // the stdout tracked before the restart : replaced by AWX's full stdout, read again below
  if (!workflow) await Job.dropTrackedStdout(jobid, rows);
  // and its events, read again in full with it (a workflow's nodes keep theirs)
  if (!workflow) {
    await JobEvent.removeByJob(jobid).catch((e) => logger.warning(`Job ${jobid}: its events could not be cleared (${e.message})`));
  }
  let counter = await Job.lastOrder(jobid);
  await Job.printJobOutput(
    `ok: [Following ${workflow ? "workflow job" : "job"} ${remote.id} again, after the server restarted]`,
    "stdout",
    jobid,
    ++counter
  );
  if (workflow) {
    return Awx.trackWorkflowJob(awx, remote, jobid, counter + 1, printedWorkflowKeys(rows), row.awx_workflow || "");
  }
  return Awx.trackJob(awx, remote, jobid, counter + 1);
};
/**
 * A page of an AWX job's events, in order : those after a counter. The request is built as
 * every other one to AWX : the job's own link (related.job_events) on the runner's server, else
 * the runner's uri and API prefix (AWX_API_PREFIX, or the path the uri carries : AAP 2.5's
 * /api/controller/v2), its credentials, its certificate settings and its timeout.
 *
 * Args:
 *   awx (object): the runner.
 *   job (object): the AWX job ({ id, related }).
 *   afterCounter (number): the last counter read (0 for the first page).
 *   pageSize (number): the events asked for at once.
 *
 * Returns:
 *   Promise<object>: AWX's answer, { count, next, results }.
 *
 * Raises:
 *   Error: AWX did not answer, or answered an error.
 */
Awx.getJobEvents = async function (awx, job, afterCounter = 0, pageSize = 200) {
  if (!awx) throw new Errors.ApiError("No AWX runner given");
  const url = job?.related?.job_events
    ? serverOf(awx) + job.related.job_events
    : awx.uri + apiPrefix(awx) + "/jobs/" + job?.id + "/job_events/";
  const { data } = await axios.get(url, {
    ...getAuthorization(awx),
    params: { counter__gt: afterCounter, order_by: "counter", page_size: pageSize },
  });
  return data;
};

/**
 * Stores the events of a workflow node's job, once it has ended : after the events stored
 * already (the nodes before it). A node that is no playbook job (an approval, a project update,
 * a nested workflow) has none. Never throws : the workflow goes on without them.
 *
 * Args:
 *   awx (object): the runner.
 *   jobid (number): the workflow's job in AnsibleForms.
 *   child (object|null): the node's AWX job, as AWX returned it.
 *
 * Returns:
 *   Promise<void>
 */
Awx.storeNodeEvents = async function (awx, jobid, child) {
  if (!child?.related?.job_events) return;
  try {
    const reader = createAwxEventReader({
      jobid,
      fetchPage: (after, size) => Awx.getJobEvents(awx, child, after, size),
      startOrder: await JobEvent.lastOrder(jobid),
    });
    await reader.finish();
  } catch (e) {
    logger.warning(`Job ${jobid}: the events of AWX job ${child.id} could not be stored (${e.message})`);
  }
};
/**
 * An ended job as AWX has it once it has saved all its events : waits for that
 * (waitForEventProcessing), then gives its output. AWX reports a job as ended a moment before
 * it has saved its last events, and assembles the output from them : read at once, both can
 * lack their end. The one place a single job's and a workflow node's final read go through.
 *
 * Args:
 *   awx (object): the runner.
 *   jobid (number): the job in AnsibleForms.
 *   job (object): the AWX job, as last read (it has ended).
 *   output (string|undefined): its output, read right after the job was : kept when AWX had
 *     saved all its events already ; else (or when not given) read again.
 *
 * Returns:
 *   Promise<{job: object, output: string|undefined}>: the job as last read, and its output.
 *
 * Raises:
 *   Error: the output could not be read from AWX.
 */
Awx.finalJobRead = async function (awx, jobid, job, output = undefined) {
  if (!awx) throw new Errors.ApiError("No AWX runner given");
  // step 1 : wait until AWX has saved all its events (at once when it has, or does not say)
  const url = job?.url ? serverOf(awx) + job.url : awx.uri + apiPrefix(awx) + "/jobs/" + job?.id + "/";
  const settled = await waitForEventProcessing({
    jobid,
    job,
    fetchJob: async () => (await axios.get(url, getAuthorization(awx))).data,
  });
  // step 2 : its output, as AWX has it now
  if (!settled.waited && output !== undefined) return { job: settled.job, output };
  return { job: settled.job, output: await Awx.getJobTextOutput(awx, settled.job) };
};
Awx.getJobTextOutput = async function (awx, job) {
  if (!job) return undefined;

  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  if (job.related === undefined) {
    throw new Errors.ConflictError(
      "No related attribute found for job " + job.id
    );
  } else {
    if (!job.related.stdout) {
      // workflow job... just return status
      return job.status;
    }
    // prepare axiosConfig
    const axiosConfig = getAuthorization(awxConfig);
    // txt_download, not txt : the display formats are refused above AWX's
    // STDOUT_MAX_BYTES_DISPLAY (1 MB by default) with a placeholder instead of the log
    // (issue #733), the download formats are not limited. Below the limit both return the
    // same plain text, in the same time.
    const axiosResult = await axios.get(
      serverOf(awxConfig) + job.related.stdout + "?format=txt_download",
      { ...axiosConfig, responseType: "text" }
    );
    return axiosResult.data;
  }
};
/**
 * A template by its name, a job template or a workflow job template : one request to AWX's
 * unified job templates, which hold both kinds (and projects and inventory sources, left out),
 * rather than one to each kind. A job template wins over a workflow template of the same name,
 * as when they were looked up one after the other.
 *
 * Args:
 *   awx (object): the runner.
 *   name (string): the template's name.
 *
 * Returns:
 *   Promise<object|undefined>: the template, as AWX lists it (id, type, related.launch, ...) ;
 *     undefined without a name.
 *
 * Raises:
 *   ApiError: no runner given.
 *   NotFoundError: no job template nor workflow job template has that name.
 */
Awx.findJobTemplateByName = async function (awx, name) {
  if (!name) return undefined;
  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  logger.info(`searching job template ${name}`);
  const axiosConfig = getAuthorization(awxConfig);
  // step 1 : every unified job template of that name (AWX's filter on the kind, type__in, does
  // not work on this list : the kinds are picked here)
  const axiosResult = await axios.get(
    `${awxConfig.uri}${apiPrefix(awxConfig)}/unified_job_templates/?name=${encodeURIComponent(name)}`,
    axiosConfig
  );
  const found = (axiosResult.data?.results || []).filter((x) => x?.name == name);
  // step 2 : a job template first, then a workflow job template
  const template = found.find((x) => x.type === "job_template") || found.find((x) => x.type === "workflow_job_template");
  if (template) return template;
  const message = `could not find job template ${name}`;
  logger.error(message);
  throw new Errors.NotFoundError(message);
};
Awx.findCredentialByName = async function (awx, name) {
  if (!name) return undefined;

  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  var message;
  logger.info(`searching credential ${name}`);
  // prepare axiosConfig
  const axiosConfig = getAuthorization(awxConfig);
  const axiosResult = await axios.get(
    awxConfig.uri +
      apiPrefix(awxConfig) +
      "/credentials/?name=" +
      encodeURIComponent(name),
    axiosConfig
  );
  var credential = axiosResult.data.results.find(function (x) {
    return x.name == name;
  });
  if (credential) {
    return credential.id;
  } else {
    message = `could not find credential ${name}`;
    logger.error(message);
    throw new Errors.NotFoundError(message);
  }
};
Awx.findExecutionEnvironmentByName = async function (awx, name) {
  if (!name) return undefined;

  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  var message;
  logger.info(`searching execution environment ${name}`);
  // prepare axiosConfig
  const axiosConfig = getAuthorization(awxConfig);
  message = `could not find execution environment ${name}`;
  var axiosResult;
  try {
    axiosResult = await axios.get(
      awxConfig.uri +
        apiPrefix(awxConfig) +
        "/execution_environments/?name=" +
        encodeURIComponent(name),
      axiosConfig
    );
  } catch (error) {
    throw new Errors.ApiError(`${message}, ${error.message}`);
  }
  var execution_environment = axiosResult.data.results.find(function (x) {
    return x.name == name;
  });
  if (execution_environment) {
    return execution_environment;
  } else {
    logger.error(message);
    throw new Errors.NotFoundError(message);
  }
};
Awx.findInstanceGroupByName = async function (awx, name) {
  if (!name) return undefined;

  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  var message;
  logger.info(`searching instance group ${name}`);
  // prepare axiosConfig
  const axiosConfig = getAuthorization(awxConfig);
  message = `could not find instance group ${name}`;
  var axiosResult;
  try {
    axiosResult = await axios.get(
      awxConfig.uri +
        apiPrefix(awxConfig) +
        "/instance_groups/?name=" +
        encodeURIComponent(name),
      axiosConfig
    );
  } catch (error) {
    throw new Errors.ApiError(`${message}, ${error.message}`);
  }
  var instance_group = axiosResult.data.results.find(function (x) {
    return x.name == name;
  });
  if (instance_group) {
    return instance_group;
  } else {
    logger.error(message);
    throw new Errors.NotFoundError(message);
  }
};
Awx.findCredentialsByTemplate = async function (awx, id) {
  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  logger.info(`searching credentials for template id ${id}`);
  // prepare axiosConfig
  const axiosConfig = getAuthorization(awxConfig);
  const axiosResult = await axios.get(
    awxConfig.uri +
      apiPrefix(awxConfig) +
      "/job_templates/" +
      id +
      "/credentials/",
    axiosConfig
  );
  if (axiosResult.data?.results?.length) {
    return axiosResult.data.results.map((x) => x.id);
  }
  return [];
};
Awx.findInventoryByName = async function (awx, name) {
  if (!name) return undefined;

  const awxConfig = awx;
  if (!awxConfig) throw new Errors.ApiError("No AWX runner given");
  var message;
  logger.info(`searching inventory ${name}`);
  // prepare axiosConfig
  const axiosConfig = getAuthorization(awxConfig);
  message = `could not find inventory ${name}`;
  var axiosResult;
  try {
    axiosResult = await axios.get(
      awxConfig.uri +
        apiPrefix(awxConfig) +
        "/inventories/?name=" +
        encodeURIComponent(name),
      axiosConfig
    );
  } catch (error) {
    throw new Errors.ApiError(`${message}, ${error.message}`);
  }
  var inventory = axiosResult.data.results.find(function (x) {
    return x.name == name;
  });
  if (inventory) {
    return inventory;
  } else {
    logger.error(message);
    throw new Errors.NotFoundError(message);
  }
};

export { Awx };
export default Awx;
