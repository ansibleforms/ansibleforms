// A workflow run : a form of type workflow (workflow: <name>) runs one of the designer's
// workflows (Designer > Workflows : the AWX export syntax) the way AWX runs a workflow job.
//
//   - Its nodes run by AWX's rules (lib/workflowDefs.js) : the ones without a parent first, a
//     node once a link into it fires (all of them when its parents must converge), branches side
//     by side ; a node that can no longer run is marked do not run.
//   - A job template node runs one of the designer's playbooks as a job of its own on the RTE (a
//     child of the workflow job, as a multistep's steps), with the node's inventory, credentials,
//     limit, tags... ; one that names a runner (runner: <name>) runs that runner's template or
//     job instead - AWX, Semaphore, Rundeck, Jenkins - as a form of the runner's type ; a node
//     with a condition (if_extra_var) runs only when that extravar is true, else it is skipped ;
//     a node may get one key of the extravars only (extra_vars_key), as a multistep's step ;
//     a nested workflow is a child workflow job ; a project node pulls a
//     repository ; an approval node holds the workflow job for approval (the bell, the job's
//     page), approved or rejected the usual way.
//   - The workflow job stores its graph as an AWX workflow's (jobs.awx_workflow), so the jobs page
//     draws it, live ; a finished node's output is copied under a WORKFLOW NODE banner, which
//     the graph opens on a click.
//   - What a node's playbook gathered with set_stats (its job's artifacts : an RTE's plugin
//     writes them, an AWX job has its own) goes to the nodes after it as extra vars, with what
//     came to the node from before it - AWX's way : over the node's extra_data, under the
//     workflow's extra_vars and the form's values. The workflow job keeps them all, as its own.
//   - A conditional link (condition_nodes, Ascender's) is taken when its trigger is the parent's
//     outcome and the parent's artifacts meet its condition ; one that is not says why under its
//     parent's banner (skipping: [child] key ≠ value), and the graph draws it as the jobs page
//     draws Ascender's.
//   - It failed when a node failed and nothing handled it (AWX's rule) ; an abort stops it : the
//     running jobs are aborted, nothing more starts.
//   - Each node is kept as it ended (workflow_node_runs : its status, its job, what it passes
//     on), with the hash of the workflow (jobs.workflow_hash) : a relaunch from the failed node
//     (lib/workflowRelaunch.js) carries the nodes that succeeded over - they run nothing and pass on
//     what they passed on then - and starts at the failed one(s), while the workflow is the same.
//   - A pause (Job.pause) starts nothing more : once the nodes running then ended, the job is
//     paused, its run stops, and what it needs to go on is kept on the job. A resume (Job.resume),
//     on any node, runs it again from the nodes kept as they ended (resume), while the workflow is
//     the same. A pause asked while the last nodes run lets it end as usual.
import fs from "fs";
import path from "path";
import logger from "../lib/logger.js";
import mysql from "./db.model.js";
import Repository from "./repository.model.js";
import Errors from "../lib/errors.js";
import Runner from "./runner.model.js";
import ApprovalVote, { requiredOf, timeoutOf, onTimeoutOf } from "./approvalVote.model.js";
import { startApproval, currentOf, hasStages, stageLine, stageNotice } from "../lib/approvalStages.js";
import ApprovalMessage from "./approvalMessage.model.js";
import { workflowsOf, mentionsWorkflowsKey, workflowErrors, nextStep, workflowFailed, varsOf, ancestorArtifacts, unmetConditionLines } from "../lib/workflowDefs.js";
import { workflowSummaryLines } from "../lib/workflowSummary.js";
import { workflowHash, carriedNodes } from "../lib/workflowRelaunch.js";
import { selfRepository } from "../lib/selfRepository.js";
import { checkForChild } from "../lib/checkMode.js";

// how often the run looks at its jobs, its approval and an abort
const TICK_MS = 1000;
// a workflow running a workflow running ... : stopped here, a loop between files would never end
const MAX_DEPTH = 5;
// the files a search for a workflow reads : YAML, not too deep, never in .git
const MAX_DEPTH_DIRS = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ─── finding a workflow ───────────────────────────────────────────────────────

/**
 * The YAML files under a folder.
 *
 * Args:
 *   root (string): the folder.
 *   depth (number): how deep it may go still.
 *
 * Returns:
 *   string[]: the files' absolute paths.
 */
function yamlFilesIn(root, depth = MAX_DEPTH_DIRS) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(root, e.name);
    if (e.isDirectory() && depth > 0) files.push(...yamlFilesIn(full, depth - 1));
    else if (e.isFile() && /\.ya?ml$/i.test(e.name)) files.push(full);
  }
  return files;
}

/**
 * Every workflow of the designer's : in the workflows folder (WORKFLOWS_PATH) and the
 * repositories used for workflows, a file's workflows each.
 *
 * Returns:
 *   Promise<object[]>: { workflow (workflowsOf), file (its absolute path), rel, repository (the
 *     repository the file is in ; null : the workflows folder) }.
 */
async function allWorkflows() {
  const found = [];
  for (const { root, repository } of await Repository.getWorkflowsRoots()) {
    for (const file of yamlFilesIn(root)) {
      let text;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      // no workflows key named (controller_workflows, workflow_job_templates) : no workflow file
      if (!mentionsWorkflowsKey(text)) continue;
      let workflows;
      try {
        workflows = workflowsOf(text);
      } catch (e) {
        // not YAML, or giving both workflows keys (controller_workflows, workflow_job_templates)
        logger.warning(`Workflow file '${file}' is not read: ${e.message}`);
        continue;
      }
      // its path in its folder, as a form names it (workflows/deploy.yml), with forward slashes
      const rel = path.relative(root, file).split(path.sep).join("/");
      for (const wf of workflows) found.push({ workflow: wf, file, rel, repository: repository || null });
    }
  }
  return found;
}

// every workflow of the designer's, each with its file (allWorkflows) : what the designer's
// visibility of the workflows and the playbooks they run reads (lib/designerForms.js)
export const workflowFiles = allWorkflows;

/**
 * The workflows' names, sorted : what a workflow form may run.
 *
 * Args:
 *   shown (function): (file) => whether a workflow file (its absolute path) is shown to the user ;
 *     every one when not given.
 *
 * Returns:
 *   Promise<object[]>: { name, file (its name) }.
 */
export async function listWorkflows(shown = null) {
  return (await allWorkflows())
    .filter((f) => f.workflow.name && (!shown || shown(path.resolve(f.file))))
    .map((f) => ({ name: f.workflow.name, file: f.rel }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The credentials each of the designer's workflows names : its job template nodes' (the export's
 * related.credentials, or credentials), for a credential's Used by tab.
 *
 * Args:
 *   shown (function): (file) => whether a workflow file (its absolute path) is shown to the user ;
 *     every one when not given.
 *
 * Returns:
 *   Promise<object[]>: { name, description, file, credentials: [{ name, where }] } for the
 *     workflows that name at least one credential, sorted by name ; where says the file and the
 *     node, such as "deploy.yaml, node configure".
 */
export async function workflowCredentials(shown = null) {
  const out = [];
  for (const { workflow, rel, file } of await allWorkflows()) {
    // a workflow file hidden from the user (lib/designerForms.js) : not named
    if (shown && !shown(path.resolve(file))) continue;
    const credentials = [];
    for (const node of workflow.nodes || []) {
      const nodeName = node.identifier || node.name || "?";
      for (const c of node.credentials || []) {
        const name = String(c?.name || "").trim();
        const where = `${rel}, node ${nodeName}`;
        if (name && !credentials.some((x) => x.name === name && x.where === where)) credentials.push({ name, where });
      }
    }
    if (credentials.length) {
      out.push({ name: workflow.name || rel, description: workflow.description || "", file: rel, credentials });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The names of a saved workflows file that another file has too : two workflows of one name stop
 * a form that runs it by its name - said when the file is saved, rather than when a job starts.
 *
 * Args:
 *   content (string): the file's text.
 *
 * Returns:
 *   Promise<string[]>: its workflows' names that are in more than one file.
 */
export async function sharedWorkflowNames(content) {
  let names;
  try {
    names = new Set(workflowsOf(String(content || "")).map((w) => w.name).filter(Boolean));
  } catch {
    return [];
  }
  if (!names.size) return [];
  const files = new Map();
  for (const f of await allWorkflows()) {
    if (names.has(f.workflow.name)) files.set(f.workflow.name, new Set([...(files.get(f.workflow.name) || []), f.file]));
  }
  return [...names].filter((n) => (files.get(n)?.size || 0) > 1).sort();
}

/**
 * A form's `workflow:` read : its file, as a form names its playbook (deploy.yml, or
 * team/deploy.yml in a subfolder), else a workflow's name inside a file (as before).
 *
 * Args:
 *   ref (string): the form's workflow.
 *
 * Returns:
 *   object: { file (the path, its ./ and leading / left out), name } - one of them set.
 */
export function workflowRef(ref) {
  const text = String(ref ?? "").trim();
  if (/\.ya?ml$/i.test(text)) return { file: text.replace(/\\/g, "/").replace(/^(\.\/|\/)+/, ""), name: null };
  return { file: null, name: text };
}

/**
 * A workflow of the designer's, as a form names it : by its file (deploy.yml, team/deploy.yml -
 * its path in the workflows folder, WORKFLOWS_PATH, or a repository used for workflows ; a file
 * name alone matches in a subfolder too, when only one file has it), or by its name.
 *
 * Args:
 *   ref (string): the form's workflow : a file or a name.
 *
 * Returns:
 *   Promise<object>: { workflow (workflowsOf), file (where it is) }.
 *
 * Raises:
 *   NotFoundError: no such file, or no workflow has this name.
 *   ConflictError: two match, or the file holds several workflows - which one to run is not for
 *     the app to guess.
 */
export async function findWorkflow(ref) {
  return findWorkflowIn(await allWorkflows(), ref);
}

/**
 * Every workflow a form's reference may mean, among workflows already read : the file's (its path,
 * or a file name alone matching in a subfolder too), or each one of the name. findWorkflowIn runs
 * one of them only when they are one ; the designer's visibility counts each of them as used
 * (lib/designerForms.js), so a second workflow of the same name never shows the first.
 *
 * Args:
 *   all (object[]): the workflows (workflowFiles).
 *   ref (string): the form's workflow : a file or a name.
 *
 * Returns:
 *   object[]: the workflows ({ workflow, file, rel }) ; none when nothing matches.
 */
export function workflowCandidates(all, ref) {
  const { file, name } = workflowRef(ref);
  if (!file) return all.filter((f) => f.workflow.name === name);
  const inFile = all.filter((f) => f.rel === file);
  if (inFile.length || file.includes("/")) return inFile;
  return all.filter((f) => path.basename(f.rel) === file);
}

/**
 * A workflow as a form names it, among workflows already read (findWorkflow's rules).
 *
 * Args:
 *   all (object[]): the workflows (workflowFiles).
 *   ref (string): the form's workflow : a file or a name.
 *
 * Returns:
 *   object: { workflow, file, rel }.
 *
 * Raises:
 *   NotFoundError, ConflictError: as findWorkflow.
 */
export function findWorkflowIn(all, ref) {
  const { file, name } = workflowRef(ref);
  if (file) {
    let inFile = workflowCandidates(all, ref);
    // a file name alone : in a subfolder, when only one file has it
    if (inFile.length && inFile[0].rel !== file) {
      const files = [...new Set(inFile.map((f) => f.rel))].sort();
      if (files.length > 1) throw new Errors.ConflictError(`Workflow file '${file}' is in ${files.join(" and ")}: name it with its folder`);
    }
    if (!inFile.length) throw new Errors.NotFoundError(`No workflow file '${file}' in the designer's workflows`);
    // a file from two places (the workflows folder and a repository) : as two names would be
    if (new Set(inFile.map((f) => f.file)).size > 1) {
      throw new Errors.ConflictError(`Workflow file '${file}' is in ${[...new Set(inFile.map((f) => f.file))].join(" and ")}: rename one of them`);
    }
    if (inFile.length > 1) {
      throw new Errors.ConflictError(`Workflow file '${file}' holds ${inFile.length} workflows (${inFile.map((f) => f.workflow.name).join(", ")}): name the one to run`);
    }
    return inFile[0];
  }
  const found = all.filter((f) => f.workflow.name === name);
  if (!found.length) throw new Errors.NotFoundError(`No workflow '${name}' in the designer's workflows`);
  if (found.length > 1) {
    throw new Errors.ConflictError(`Workflow '${name}' is in ${found.map((f) => f.file).join(" and ")}: rename one of them, or name its file`);
  }
  return found[0];
}

// ─── a node's job ─────────────────────────────────────────────────────────────

/**
 * The extravars a node's job gets : the workflow job's own (the form's fields, the user), without
 * its reserved keys (__playbook__, __inventory__... : the node's job sets its own), over the
 * workflow's extra_vars, over the artifacts from the nodes before it (set_stats), over the
 * node's extra_data - AWX's order : the form's values win, as a survey's do.
 *
 * Args:
 *   parent (object): the workflow job's extravars.
 *   workflow (object): the workflow.
 *   node (object): the node.
 *   artifacts (object): what the nodes before it passed on (ancestorArtifacts).
 *
 * Returns:
 *   object: the extravars.
 */
export function nodeExtravars(parent, workflow, node, artifacts = {}) {
  let source = parent || {};
  // one key of the extravars only (extra_vars_key), as a multistep's step key : its value, with the
  // user copied in - when the key is there and is a map ; else all of them, as without one
  const slice = node.extra_vars_key ? source[node.extra_vars_key] : undefined;
  if (slice && typeof slice === "object" && !Array.isArray(slice)) {
    source = { ...slice };
    if (parent?.ansibleforms_user !== undefined) source.ansibleforms_user = parent.ansibleforms_user;
    else delete source.ansibleforms_user;
  }
  const own = Object.fromEntries(Object.entries(source).filter(([k]) => !/^__.*__$/.test(k)));
  // what AnsibleForms tells the playbook (__ansibleforms__) : the node's job builds its own from the
  // workflow job's - never from the workflow's extra_vars, a node's extra_data or an artifact
  const out = { ...varsOf(node.extra_data), ...(artifacts || {}), ...varsOf(workflow.extra_vars), ...own };
  if (parent?.__ansibleforms__ !== undefined) out.__ansibleforms__ = parent.__ansibleforms__;
  else delete out.__ansibleforms__;
  // a dry run (lib/checkMode.js) : every node of it is one ; the mark is the workflow job's, never
  // an artifact's or the node's
  delete out.__checkMode__;
  return Object.assign(out, checkForChild(parent));
}

/**
 * Whether a node runs : without a condition always ; with one (if_extra_var) when that extravar
 * of the workflow job is true, exactly - as a multistep's step ifExtraVar.
 *
 * Args:
 *   parent (object): the workflow job's extravars.
 *   node (object): the node.
 *
 * Returns:
 *   boolean: true when it runs.
 */
export function nodeRuns(parent, node) {
  return !node.if_extra_var || parent?.[node.if_extra_var] === true;
}

// the form type a runner's template or job is run with : an awx runner's an awx form (aap and
// ascender are the same) ; an RTE's a playbook form
const FORM_TYPE_OF_RUNNER = { rte: "ansible", awx: "awx", semaphore: "semaphore", rundeck: "rundeck", jenkins: "jenkins" };

/**
 * How a node's credentials reach its playbook. Each one reaches it under its own name, as a form's
 * credentials do ; the first ssh one is also the login ansible connects with, as AWX's machine
 * credential - a userpass one (a REST login...) is not. A vault one opens the vaults only : its
 * password is not handed to the playbook. A credential used to be the login only and never
 * reached the playbook - a node with one REST credential ran without it.
 *
 * Args:
 *   credentials (object[]): the node's credentials ({ name, kind }).
 *   types (Map): name -> the instance's credential_type.
 *
 * Returns:
 *   object: { ansibleCredentials, vaultCredentials, credentials : { name : name } }.
 */
export function credentialRoles(credentials, types) {
  const out = { ansibleCredentials: "", vaultCredentials: "", credentials: {} };
  for (const c of credentials || []) {
    if (c.kind.includes("vault")) {
      if (!out.vaultCredentials) out.vaultCredentials = c.name;
      continue;
    }
    if (types.get(c.name) === "ssh" && !out.ansibleCredentials) out.ansibleCredentials = c.name;
    out.credentials[c.name] = c.name;
  }
  return out;
}

/**
 * The form a job template node's job runs : the node's playbook and what its run uses.
 *
 * Args:
 *   workflow (object): the workflow.
 *   node (object): the node.
 *   types (Map): name -> the instance's credential_type.
 *   runnerType (string): the type of the node's runner.
 *   formCredentials (object): the workflow form's credentials.
 *   repository (string|null): the repository the workflow file is in (a node's __self__).
 *
 * Returns:
 *   object: the step's form (as a multistep's step).
 */
export function nodeForm(workflow, node, types, runnerType = "", formCredentials = {}, repository = null) {
  const formType = node.runner ? FORM_TYPE_OF_RUNNER[runnerType] : "ansible";
  if (!formType) throw new Error(`node '${node.identifier}' names runner '${node.runner}', which is no runner a node can run on`);
  if (formType !== "ansible") return templateNodeForm(workflow, node, formType);
  const roles = credentialRoles(node.credentials, types);
  const form = { type: "ansible", name: `${workflow.name} - ${node.identifier}`, playbook: node.name };
  if (node.runner) form.runner = node.runner;
  // the repository the playbook runs from (its root), as a form's playbookRepository
  // (__self__ : the repository the workflow file is in)
  if (node.playbook_repository) form.playbookRepository = selfRepository(node.playbook_repository, repository);
  if (node.inventory) form.inventory = node.inventory;
  if (node.limit) form.limit = node.limit;
  if (node.job_tags) form.tags = node.job_tags;
  if (node.skip_tags) form.skipTags = node.skip_tags;
  if (node.verbosity) form.verbosity = node.verbosity;
  if (node.job_type === "check") form.check = true;
  if (node.diff_mode) form.diff = true;
  if (roles.ansibleCredentials) form.ansibleCredentials = roles.ansibleCredentials;
  if (roles.vaultCredentials) form.vaultCredentials = roles.vaultCredentials;
  // the workflow form's credentials (credentials: { ontap: ontap_automation }) reach every node, as
  // a multistep's reach its steps ; the node's own win a name both use
  const credentials = { ...plainMap(formCredentials), ...roles.credentials };
  if (Object.keys(credentials).length) form.credentials = credentials;
  return form;
}

/** a form's credentials map, {} when it is none */
function plainMap(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * The form a job template node that names a template runner runs : the runner's template or job
 * by the node's name, with what of the node's run that runner takes (an awx runner AWX's
 * credentials, the others the node's credentials as a form's). The type check, the launch and
 * the output are a form's of that type, as a multistep's step.
 *
 * Args:
 *   workflow (object): the workflow.
 *   node (object): the node.
 *   formType (string): awx, semaphore, rundeck or jenkins.
 *
 * Returns:
 *   object: the step's form.
 */
function templateNodeForm(workflow, node, formType) {
  const form = { type: formType, name: `${workflow.name} - ${node.identifier}`, template: node.name, runner: node.runner };
  const names = (node.credentials || []).map((c) => c.name);
  if (formType === "awx") {
    if (node.inventory) form.inventory = node.inventory;
    if (names.length) form.awxCredentials = names;
  } else if (names.length) {
    form.credentials = Object.fromEntries(names.map((n) => [n, n]));
  }
  if (node.limit) form.limit = node.limit;
  if (node.job_tags) form.tags = node.job_tags;
  if (node.verbosity) form.verbose = true;
  if (node.job_type === "check") form.check = true;
  if (node.diff_mode) form.diff = true;
  return form;
}

/**
 * The instance's credential types, for the credentials the workflow names.
 *
 * Args:
 *   workflow (object): the workflow.
 *
 * Returns:
 *   Promise<Map>: name -> credential_type.
 */
async function credentialTypes(workflow) {
  const names = [...new Set(workflow.nodes.flatMap((n) => n.credentials.map((c) => c.name)))];
  if (!names.length) return new Map();
  const rows = await mysql.do("SELECT name, credential_type FROM AnsibleForms.`credentials` WHERE name IN (?)", [names]);
  return new Map((rows || []).map((r) => [r.name, r.credential_type || "userpass"]));
}

// ─── the run ──────────────────────────────────────────────────────────────────

/**
 * The nodes a relaunch from the failed node of a job carries over (lib/workflowRelaunch.js), once
 * the workflow is known to be the one that job ran.
 *
 * Args:
 *   jobId (number): the job relaunched.
 *   hash (string): the workflow's hash now (workflowHash).
 *
 * Returns:
 *   Promise<Map>: identifier -> { status, elapsed, artifacts, job } (carriedNodes).
 *
 * Raises:
 *   Error: the workflow changed since that job ran, or the job kept no nodes.
 */
export async function previousRun(jobId, hash) {
  const then = (await mysql.do("SELECT workflow_hash FROM AnsibleForms.`jobs` WHERE id=?", [jobId]))?.[0]?.workflow_hash;
  if (!then || then !== hash) {
    throw new Error(`the workflow changed since job ${jobId} ran: relaunch it from its first node`);
  }
  const rows = await mysql.do("SELECT node, status, elapsed, node_job_id, carried, artifacts FROM AnsibleForms.`workflow_node_runs` WHERE job_id=?", [jobId]);
  if (!rows?.length) throw new Error(`job ${jobId} kept no workflow nodes: relaunch it from its first node`);
  return carriedNodes(rows);
}

/**
 * Whether a workflow job is still its loop's to drive, from its status as stored : running,
 * waiting on an approval node, rejected on the node it waits on (the loop runs on : only the
 * node failed) or aborted (the loop ends it as such). Anything else - abandoned by a sweep,
 * ended by another writer, deleted - is no longer followed.
 *
 * Args:
 *   status (string|undefined): the job's status (undefined : the row is gone).
 *   waiting (boolean): the loop waits on an approval node.
 *
 * Returns:
 *   boolean: true when the loop goes on.
 */
export function stillUnderWay(status, waiting = false) {
  if (status === "running" || status === "approve" || status === "aborted") return true;
  return status === "rejected" && waiting;
}

// the statuses a node kept in workflow_node_runs ended with : a resume takes them as they are
const ENDED_NODE = new Set(["successful", "failed", "skipped", "canceled"]);

/**
 * The nodes of a paused workflow job, as they ended before it paused (workflow_node_runs), once
 * the workflow is known to be the one it ran : a resume starts from them.
 *
 * Args:
 *   jobId (number): the job resumed.
 *   hash (string): the workflow's hash now (workflowHash).
 *
 * Returns:
 *   Promise<Map>: identifier -> { status, elapsed, artifacts, job, carried }.
 *
 * Raises:
 *   Error: the workflow changed since the job paused.
 */
export async function pausedRun(jobId, hash) {
  const then = (await mysql.do("SELECT workflow_hash FROM AnsibleForms.`jobs` WHERE id=?", [jobId]))?.[0]?.workflow_hash;
  if (then && then !== hash) throw new Error(`the workflow changed since job ${jobId} paused: abort it and launch it again`);
  const rows = await mysql.do("SELECT node, status, elapsed, node_job_id, carried, artifacts FROM AnsibleForms.`workflow_node_runs` WHERE job_id=?", [jobId]);
  const out = new Map();
  for (const r of rows || []) {
    if (!r?.node || !ENDED_NODE.has(r.status)) continue;
    let artifacts = {};
    try {
      const parsed = typeof r.artifacts === "string" ? JSON.parse(r.artifacts) : r.artifacts;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) artifacts = parsed;
    } catch {
      // none
    }
    out.set(String(r.node), {
      status: r.status,
      elapsed: Number(r.elapsed) || 0,
      artifacts,
      job: r.node_job_id ? Number(r.node_job_id) : null,
      carried: !!Number(r.carried),
    });
  }
  return out;
}

/**
 * A paused workflow job's graph once it is aborted : the workflow canceled, and the nodes that
 * never ran will not.
 *
 * Args:
 *   graph (string|object): the job's graph (jobs.awx_workflow).
 *
 * Returns:
 *   string: the graph, as JSON ; the one given when it cannot be read.
 */
export function canceledGraph(graph) {
  try {
    const g = typeof graph === "string" ? JSON.parse(graph) : { ...graph };
    g.status = "canceled";
    g.nodes = (g.nodes || []).map((n) => (n.status === "pending" && !n.do_not_run ? { ...n, do_not_run: true } : n));
    return JSON.stringify(g);
  } catch {
    return typeof graph === "string" ? graph : JSON.stringify(graph);
  }
}

/**
 * What a paused workflow job keeps to run on later, on any node (jobs.pause_state) : who launched
 * it (its nodes' jobs run as them) and what of its form the run reads.
 *
 * Args:
 *   user (object): who launched it.
 *   formObj (object): the workflow form.
 *
 * Returns:
 *   object: { user, formObj }.
 */
export function pauseState(user, formObj) {
  const u = user || {};
  const keepUser = { username: u.username, type: u.type, roles: u.roles || [], groups: u.groups || [], options: u.options || {} };
  if (u.email) keepUser.email = u.email;
  const keepForm = { name: formObj?.name, type: formObj?.type || "workflow", workflow: formObj?.workflow };
  for (const k of ["approval", "credentials", "__workflowDepth"]) if (formObj?.[k] !== undefined) keepForm[k] = formObj[k];
  return { user: keepUser, formObj: keepForm };
}

/**
 * Runs a workflow job : its nodes by AWX's rules, until none is left to run.
 *
 * Args:
 *   params (object):
 *     Job (object): the job model (job.model.js : passed in, it imports this).
 *     form (string): the form's name.
 *     formObj (object): the workflow form (workflow : the workflow's name ; approval).
 *     user (object): who launched it.
 *     extravars (object): the job's extravars.
 *     credentials (object): the form's credential fields.
 *     jobid (number): the workflow job.
 *     resume (boolean): a paused job resumed : its nodes as they ended before it paused, the
 *       others run.
 *
 * Returns:
 *   Promise<void>: when the workflow job ended, or paused.
 */
export async function runWorkflow({ Job, form, formObj, user, extravars, credentials, jobid, resume = false }) {
  let counter = await Job.lastOrder(jobid);
  const print = (line, stream = "stdout") => Job.printJobOutput(line, stream, jobid, ++counter);
  // the workflow job's artifacts : all its nodes' (allArtifacts), as a nested workflow passes them on.
  // None before its nodes are read : a workflow that cannot start ends with none - it used to
  // reach for them before they existed, and the end itself threw
  let allArtifacts = () => ({});
  const end = (status, message) => Job.endJobStatus(jobid, ++counter, status === "success" ? "stdout" : "stderr", status, message, allArtifacts());

  let found;
  try {
    const depth = Number(formObj.__workflowDepth) || 0;
    if (depth >= MAX_DEPTH) throw new Error(`workflows nested ${MAX_DEPTH} deep: a workflow that runs itself, through another ?`);
    found = await findWorkflow(formObj.workflow);
    const errors = workflowErrors(found.workflow);
    if (errors.length) throw new Error(`workflow '${formObj.workflow}' cannot run: ${errors.join(" ; ")}`);
  } catch (e) {
    await end("failed", `[ERROR]: ${e.message}`);
    return;
  }
  const { workflow, file, repository } = found;
  const nodes = workflow.nodes;
  // the workflow it runs, as a hash : a relaunch from its failed node compares it (lib/workflowRelaunch.js)
  const hash = workflowHash(workflow);
  // resumed : its nodes as they ended before it paused, while the workflow is the one it ran
  let resumed = new Map();
  if (resume) {
    try {
      resumed = await pausedRun(jobid, hash);
    } catch (e) {
      await end("failed", `[ERROR]: ${e.message}`);
      return;
    }
  }
  await Job.update({ workflow_hash: hash }, jobid).catch((e) => logger.warning(`Workflow job ${jobid}: its workflow's hash was not kept (${e.message})`));
  // a relaunch from the failed node of another job : the nodes that succeeded there, carried over
  // (a resumed one has them among its own already)
  let carried = new Map();
  const origin = extravars?.__relaunchOf__;
  if (!resume && origin && typeof origin === "object" && origin.scope === "failedNode") {
    try {
      carried = await previousRun(Number(origin.id), hash);
    } catch (e) {
      await end("failed", `[ERROR]: ${e.message}`);
      return;
    }
  }
  const types = await credentialTypes(workflow).catch(() => new Map());
  if (resume) await print(`ok: [Resuming workflow ${workflow.name} from ${path.basename(file)}: ${resumed.size} node(s) done]`);
  else await print(`ok: [Running workflow ${workflow.name} from ${path.basename(file)}]`);
  if (carried.size) {
    await print(`ok: [Relaunch of job ${origin.id} from its failed node: ${carried.size} node(s) carried over]`);
  }

  // ─── its state, and its graph as an AWX workflow's ───
  // artifacts : what a node passes on to the nodes after it (what came to it, and its job's) ;
  // carried : a node carried over from the run relaunched (it runs nothing, its status, time and
  // artifacts are that run's)
  const state = new Map(
    nodes.map((n) => {
      // resumed : as it ended before the pause
      const r = resumed.get(n.identifier);
      if (r) return [n.identifier, { status: r.status, doNotRun: false, job: r.job, started: 0, elapsed: r.elapsed, artifacts: { ...r.artifacts }, carried: r.carried }];
      const c = carried.get(n.identifier);
      if (c) return [n.identifier, { status: "successful", doNotRun: false, job: null, started: 0, elapsed: c.elapsed, artifacts: { ...c.artifacts }, carried: true }];
      return [n.identifier, { status: "pending", doNotRun: false, job: null, started: 0, elapsed: 0, artifacts: {}, carried: false }];
    }),
  );
  allArtifacts = () => Object.assign({}, ...nodes.map((n) => state.get(n.identifier).artifacts));
  const ids = new Map(nodes.map((n, i) => [n.identifier, i + 1]));
  let wfStatus = "running";
  let lastGraph = "";
  const saveGraph = async () => {
    const graph = JSON.stringify({
      id: jobid,
      name: workflow.name,
      status: wfStatus,
      nodes: nodes.map((n) => {
        const s = state.get(n.identifier);
        return {
          id: ids.get(n.identifier),
          name: n.identifier,
          type: n.type,
          status: s.doNotRun ? "pending" : s.status,
          elapsed: s.elapsed,
          // while it runs : when it started (ISO), the graph counts its time up from it (#1530) ;
          // only then, so the graph's JSON stays the same once it ended (saved only on a change)
          ...(s.status === "running" && s.started ? { started: new Date(s.started).toISOString() } : {}),
          job: s.job,
          do_not_run: s.doNotRun,
          // carried over from the run relaunched : the graph shows it greyed, from the previous run
          ...(s.carried ? { carried: true } : {}),
          success_nodes: n.success.map((id) => ids.get(id)),
          failure_nodes: n.failure.map((id) => ids.get(id)),
          always_nodes: n.always.map((id) => ids.get(id)),
          // its conditional links, in the shape Ascender's are drawn from (runners/awx/api.js
          // conditionEdges) : the jobs page draws both alike. Only where there are some, so the
          // graph of a workflow without any stays as it was
          ...(n.conditions.length
            ? {
                condition_edges: n.conditions.map((c) => ({
                  id: ids.get(c.to),
                  trigger: c.trigger,
                  artifact_key: c.key,
                  operator: c.operator,
                  expected_value: c.value,
                })),
              }
            : {}),
        };
      }),
    });
    if (graph !== lastGraph) {
      lastGraph = graph;
      await Job.update({ awx_workflow: graph }, jobid);
    }
  };
  await saveGraph();

  // ─── each node as it ended, kept for a relaunch from the failed node ───
  /**
   * Keeps a node as it is now (workflow_node_runs) : its status, time, job and what it passes on.
   * A failure is logged, never a reason to stop the workflow.
   *
   * Args:
   *   identifier (string): the node.
   *
   * Returns:
   *   Promise<void>
   */
  const keepNode = async (identifier) => {
    const s = state.get(identifier);
    try {
      await mysql.do(
        "INSERT INTO AnsibleForms.`workflow_node_runs` (job_id, node, status, elapsed, node_job_id, carried, artifacts) VALUES (?, ?, ?, ?, ?, ?, ?) " +
          "ON DUPLICATE KEY UPDATE status=VALUES(status), elapsed=VALUES(elapsed), node_job_id=VALUES(node_job_id), carried=VALUES(carried), artifacts=VALUES(artifacts)",
        [jobid, identifier, s.status, s.elapsed || 0, s.job || null, s.carried ? 1 : 0, JSON.stringify(s.artifacts || {})],
      );
    } catch (e) {
      logger.warning(`Workflow job ${jobid}: node ${identifier} was not kept (${e.message})`);
    }
  };
  // the carried nodes : kept as such, and said once each under a banner of their own (the graph
  // opens nothing for them : they ran no job here)
  for (const n of nodes) {
    if (resume || !state.get(n.identifier).carried) continue;
    await keepNode(n.identifier);
    const head = `WORKFLOW NODE [${n.identifier}] (successful) #${ids.get(n.identifier)} carried over`;
    await print(`${head} ${"*".repeat(Math.max(5, 79 - head.length))}\nok: [carried over from job ${origin.id}]`);
  }

  // ─── the approval the workflow job waits on (one at a time ; others queue) ───
  const approvals = [];
  let waiting = null; // { identifier, since }
  /**
   * Holds the workflow job on an approval node : its APPROVE line, status 'approve' and the
   * notification.
   *
   * Args:
   *   node (object): the approval node.
   *
   * Returns:
   *   Promise<boolean>: true when the job waits on it now ; false when the job was no longer
   *     running (abandoned by a sweep, ended) : nothing waits, and the loop's next tick stops.
   */
  const askApproval = async (node) => {
    // the form's approval runs through its stages (lib/approvalStages.js) : the node's own quorum
    // and timeout apply to an approval of one stage only, said once in the output when it has some
    const staged = hasStages(formObj.approval);
    if (staged && (node.required_approvals || node.timeout || node.on_timeout)) {
      await print(`Approval node ${node.name}: its own required_approvals, timeout and on_timeout are not used, the form's approval stages decide`);
    }
    const approval = staged ? {
      title: node.name,
      message: node.description || `Workflow ${workflow.name}: ${node.name}`,
      notifications: formObj.approval?.notifications || [],
      channels: formObj.approval?.channels || [],
      allowSelf: !!formObj.approval?.allowSelf,
      allowSameApprover: !!formObj.approval?.allowSameApprover,
      stages: formObj.approval.stages,
    } : {
      title: node.name,
      message: node.description || `Workflow ${workflow.name}: ${node.name}`,
      roles: formObj.approval?.roles || [],
      // and its groups and users, beside its roles
      groups: formObj.approval?.groups || [],
      users: formObj.approval?.users || [],
      notifications: formObj.approval?.notifications || [],
      // and its channels (Connections > Notifications : Slack, Teams, Telegram, a webhook)
      channels: formObj.approval?.channels || [],
      // whether the one who launched it may approve it too (Job.approve ; an admin always may)
      allowSelf: !!formObj.approval?.allowSelf,
      // the distinct approvers it needs : the node's own (Ascender's required_approvals), else the
      // form's approval's, else one
      required: node.required_approvals || requiredOf(formObj.approval),
      // how long it waits, in seconds : the node's own (AWX's timeout), else the form's approval's ;
      // and what it becomes then (Ascender's on_timeout, else the form's onTimeout) - ended by the
      // approval timeouts system task (Job.expireApprovals)
      timeout: node.timeout || timeoutOf(formObj.approval),
      onTimeout: node.on_timeout || onTimeoutOf(formObj.approval),
    };
    await print(`APPROVE [${node.name}] ${"*".repeat(Math.max(5, 69 - node.name.length))}`);
    // only a running job waits : one that is not (abandoned, ended) would read as never
    // answered, and the loop polled its outcome for ever
    // a round of its own : a workflow's approval nodes never mix their votes (models/approvalVote.model.js)
    const kept = startApproval(approval, (a, now) => ApprovalVote.newRound(a, now));
    const stage = currentOf(kept);
    if (stage.staged) await print(stageLine(stage));
    const moved = await Job.transitionStatus(jobid, ["running"], { status: "approve", approval: JSON.stringify(kept) });
    if (!moved) {
      logger.warning(`Workflow job ${jobid} is no longer running: not waiting on approval node ${node.identifier}`);
      return false;
    }
    waiting = { identifier: node.identifier, since: Date.now() };
    try {
      await Job.sendApprovalNotification(stageNotice(kept), extravars, jobid);
    } catch (e) {
      logger.warning(`Workflow job ${jobid}: the approval notification failed: ${e.message}`);
    }
    return true;
  };
  /**
   * Where the approval waited on stands : approved (the job running again), rejected. A timeout
   * is one of them : the approval timeouts system task approves or rejects it (Job.expireApprovals).
   *
   * Returns:
   *   Promise<string|null>: 'successful', 'failed' or null (still waiting).
   */
  const approvalOutcome = async (jobStatus) => {
    if (jobStatus === "running") return "successful";
    if (jobStatus === "rejected") {
      // the workflow job goes on : only the node was rejected
      await Job.transitionStatus(jobid, ["rejected"], { status: "running", end: null });
      return "failed";
    }
    return null;
  };

  // ─── a node finished : its status, its output under its banner ───
  // the nodes that ended, in order : a pause says after which one(s) it stopped
  const endedNodes = [];
  const finish = async (node, status, lines = []) => {
    const s = state.get(node.identifier);
    s.status = status;
    endedNodes.push(node.identifier);
    s.elapsed = s.started ? (Date.now() - s.started) / 1000 : 0;
    const head = `WORKFLOW NODE [${node.identifier}] (${status}) #${ids.get(node.identifier)}`;
    await print(`${head} ${"*".repeat(Math.max(5, 79 - head.length))}`);
    for (const l of lines) await print(l.output, l.output_type || "stdout");
    // its conditional links its outcome would take but whose condition does not hold : why
    // their child does not run from it (skipping: [deploy-prod] target_env ≠ prod)
    for (const l of unmetConditionLines(node, s)) await print(l);
    await saveGraph();
    await keepNode(node.identifier);
  };

  // ─── a node runs ───
  // the nodes running : identifier -> the promise of its run (null : an approval, answered on
  // the ticks, so never one the loop waits on)
  const running = new Map();
  const jobStatusOf = async (id) => (await mysql.do("SELECT status FROM AnsibleForms.`jobs` WHERE id=?", [id]))?.[0]?.status;
  // a node job's output, without AnsibleForms' own lines (ok: [Running on RTE ...], ok: [Playbook
  // finished] ...) : under the node's banner they would split it, as a page reads them
  const outputOf = async (id) =>
    ((await mysql.do("SELECT output, output_type FROM AnsibleForms.`job_output` WHERE job_id=? ORDER BY `order`", [id])) || []).filter(
      (l) => !/^ok: \[[^\]]*\s[^\]]*\]/.test(String(l.output || "")),
    );
  // a node job's artifacts (what its set_stats gathered), {} when it has none
  const artifactsOf = async (id) => {
    const raw = (await mysql.do("SELECT awx_artifacts FROM AnsibleForms.`jobs` WHERE id=?", [id]))?.[0]?.awx_artifacts;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const statusOfJob = (status) => (status === "success" || status === "warning" ? "successful" : status === "aborted" ? "canceled" : "failed");

  const runChild = async (node, childForm, childExtravars) => {
    const s = state.get(node.identifier);
    const launched = await Job.launch({ form, formObj: childForm, user, credentials, extravars: childExtravars, parentId: jobid, waitForCompletion: true });
    s.job = launched.id;
    await saveGraph();
    // an abort that came in while it was being created : passed on
    if (await Job.isAbortRequested(jobid)) await Job.requestAbort(launched.id);
    await launched.completionPromise;
    const status = statusOfJob(await jobStatusOf(launched.id));
    // its set_stats data, passed on over what came to it ; said by name (the values may be secret)
    const own = await artifactsOf(launched.id);
    Object.assign(s.artifacts, own);
    const lines = await outputOf(launched.id);
    if (Object.keys(own).length) lines.push({ output: `ok: [set_stats passed on: ${Object.keys(own).join(", ")}]`, output_type: "stdout" });
    await finish(node, status, lines);
  };

  const run = async (node) => {
    const s = state.get(node.identifier);
    s.status = "running";
    s.started = Date.now();
    // what the nodes before it passed on : its job gets it, and it passes it on (an approval, a
    // skipped node, a project too)
    const inherited = ancestorArtifacts(nodes, state, node.identifier);
    s.artifacts = { ...inherited };
    await saveGraph();
    try {
      // a condition not met : skipped, what follows it runs as after a success
      if (node.type !== "workflow_approval_template" && !nodeRuns(extravars, node)) {
        await finish(node, "skipped", [{ output: `skipped: due to condition (${node.if_extra_var} is not true)`, output_type: "stdout" }]);
        return;
      }
      if (node.type === "job_template") {
        // a runner named : its template or job, as a form of its type
        let runnerType = "";
        if (node.runner) {
          const row = await Runner.findByName(node.runner);
          if (!row) throw new Error(`no runner named '${node.runner}' - add it under Connections > Runners`);
          runnerType = row.type;
        }
        await runChild(node, nodeForm(workflow, node, types, runnerType, formObj.credentials, repository), nodeExtravars(extravars, workflow, node, inherited));
      } else if (node.type === "workflow_job_template") {
        const child = { type: "workflow", name: `${workflow.name} - ${node.identifier}`, workflow: node.name, __workflowDepth: (Number(formObj.__workflowDepth) || 0) + 1 };
        // the form's credentials reach a nested workflow's nodes too
        if (Object.keys(plainMap(formObj.credentials)).length) child.credentials = formObj.credentials;
        await runChild(node, child, nodeExtravars(extravars, workflow, node, inherited));
      } else if (node.type === "project") {
        let lines = [];
        let status = "successful";
        try {
          await Repository.pull(node.name, { by: "workflow" });
        } catch (e) {
          status = "failed";
          lines = [{ output: e.message, output_type: "stderr" }];
        }
        const repo = await Repository.findByName(node.name).catch(() => null);
        if (repo?.pull_output && status === "successful") lines = [{ output: repo.pull_output, output_type: "stdout" }];
        await finish(node, status, lines);
      } else if (node.type === "workflow_approval_template") {
        // the approval queue : askApproval when it is this one's turn, its outcome on the ticks
        approvals.push(node);
        return;
      }
    } catch (e) {
      logger.error(`Workflow job ${jobid}, node ${node.identifier}: ${e.message}`);
      await finish(node, "failed", [{ output: `[ERROR]: ${e.message}`, output_type: "stderr" }]);
    }
  };

  // ─── a pause : nothing more starts ; once nothing runs, the job is paused and the run stops ───
  // pausing : a pause is asked (read on each tick : one taken back lets the run go on) ;
  // pausedFrom : how many nodes had ended when it was asked, so the line names the ones after
  let pausing = false;
  let pausedFrom = 0;
  /**
   * Pauses the job here : the approvals still queued go back to waiting for their turn (asked on
   * the resume), the graph says so, and the job keeps what its run needs to go on.
   *
   * Returns:
   *   Promise<boolean>: true when it paused ; false when the job no longer runs or the pause was
   *     taken back (the loop goes on, and reads which on its next tick).
   */
  const pauseHere = async () => {
    for (const node of approvals) state.get(node.identifier).status = "pending";
    const after = endedNodes.slice(pausedFrom);
    const paused = await Job.pauseWorkflow(jobid, { after: after.length ? after : endedNodes.slice(-1), state: pauseState(user, formObj) });
    if (!paused) {
      for (const node of approvals) state.get(node.identifier).status = "running";
      return false;
    }
    wfStatus = "paused";
    await saveGraph();
    logger.notice(`Workflow job ${jobid} paused`);
    return true;
  };

  // ─── the loop : what may start, what may never run, what finished ───
  let aborted = false;
  for (;;) {
    const jobStatus = await jobStatusOf(jobid);
    // no longer this loop's : a job that is neither running nor waiting on an approval (nor
    // rejected on the one it waits on, nor aborted, both handled below) was given up on - a
    // sweep abandoned it, another writer ended it, or it was deleted. Nothing more starts and
    // nothing more is written : the loop stops following it
    if (!stillUnderWay(jobStatus, !!waiting)) {
      logger.warning(`Workflow job ${jobid} is ${jobStatus || "gone"}: no longer following it`);
      return;
    }
    if (!aborted && (jobStatus === "aborted" || (await Job.isAbortRequested(jobid)))) {
      aborted = true;
      wfStatus = "canceled";
      // waiting on an approval : it runs again, to end as aborted. Rejected meanwhile (the abort
      // flag kept) too : left rejected, the loop would read it as given up on (no approval is
      // waited on any more) and the job would never end aborted
      const wasWaiting = await Job.transitionStatus(jobid, ["approve", "rejected"], { status: "running", end: null });
      // the channels that asked for its approval say it was aborted (models/approvalMessage.model.js)
      if (wasWaiting) ApprovalMessage.later(jobid);
      await print("changed: [aborting the workflow: nothing more starts]", "stderr");
      // the running jobs : Job.abort aborts a running child ; asked again for one created since
      for (const [identifier] of running) {
        const job = state.get(identifier).job;
        if (job) await Job.requestAbort(job).catch(() => {});
      }
      // an approval waited on, and those queued : canceled
      for (const node of [...approvals, ...(waiting ? [nodes.find((n) => n.identifier === waiting.identifier)] : [])]) {
        await finish(node, "canceled");
        running.delete(node.identifier);
      }
      approvals.length = 0;
      waiting = null;
    }
    // a pause asked (or taken back) : read before anything starts
    if (!aborted) {
      const asked = await Job.isPauseRequested(jobid);
      if (asked && !pausing) {
        pausedFrom = endedNodes.length;
        await print("changed: [pausing the workflow: nothing more starts]");
      } else if (!asked && pausing) {
        await print("changed: [pause taken back: the workflow runs on]");
      }
      pausing = asked;
    }
    // an approval : asked, then answered (a queued one waits while the workflow pauses)
    if (!aborted) {
      if (!waiting && approvals.length && !pausing) {
        // asked now : answered on a later tick, from the status as it is then (the one read
        // above is from before the asking, running - it would read as approved)
        await askApproval(approvals[0]);
      } else if (waiting) {
        const outcome = await approvalOutcome(await jobStatusOf(jobid));
        if (outcome) {
          const node = approvals.shift();
          waiting = null;
          await print(`changed: [${node.identifier} ${outcome === "successful" ? "approved" : "not approved"}]`, outcome === "successful" ? "stdout" : "stderr");
          await finish(node, outcome);
          running.delete(node.identifier);
        }
      }
    }
    // what will never run, then what starts (nothing while it pauses)
    let toStart = [];
    if (!aborted) {
      let step = nextStep(nodes, state);
      while (step.skip.length) {
        for (const id of step.skip) state.get(id).doNotRun = true;
        step = nextStep(nodes, state);
      }
      await saveGraph();
      toStart = pausing ? step.start : [];
      for (const id of pausing ? [] : step.start) {
        const node = nodes.find((n) => n.identifier === id);
        if (node.type === "workflow_approval_template") {
          running.set(id, null);
          await run(node);
        } else {
          running.set(id, run(node).finally(() => running.delete(id)));
        }
      }
    }
    // pausing, and nothing of it runs any more (no node's job, no approval waited on) : paused
    // when something is left to run ; with nothing left, it ends as it would have
    if (pausing && !waiting && ![...running.values()].some(Boolean)) {
      if (toStart.length || approvals.length) {
        if (await pauseHere()) return;
        await sleep(TICK_MS);
        continue;
      }
      if (!running.size) break;
    }
    if (!running.size) break;
    await Promise.race([...[...running.values()].filter(Boolean), sleep(TICK_MS)]);
  }

  // ─── its end ───
  if (aborted) {
    // what never started : it will not
    for (const n of nodes) if (state.get(n.identifier).status === "pending") state.get(n.identifier).doNotRun = true;
    wfStatus = "canceled";
    await saveGraph();
    await end("aborted", "[ERROR]: workflow aborted");
    return;
  }
  const failed = workflowFailed(nodes, state);
  wfStatus = failed ? "failed" : "successful";
  await saveGraph();
  // the summary, as an AWX workflow's (runners/awx/api.js) : the workflow's banner, then a line per
  // node, its status in one column (lib/workflowSummary.js) - the job page shows it as the
  // workflow's own section, each status in its colour
  const banner = `WORKFLOW [${workflow.name}] (${wfStatus})`;
  const summary = [`${banner} ${"*".repeat(Math.max(5, 79 - banner.length))}`];
  summary.push(
    ...workflowSummaryLines(
      nodes.map((n) => {
        const s = state.get(n.identifier);
        return { id: ids.get(n.identifier), name: n.identifier, status: s.doNotRun ? "skipped" : s.status };
      }),
    ),
  );
  await print(summary.join("\n"));
  if (failed) await end("failed", `[ERROR]: workflow ${workflow.name} failed: a node failed and nothing handled it`);
  else await end("success", `ok: [workflow ${workflow.name} successful]`);
}
