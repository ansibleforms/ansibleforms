/******************************************************************/
/*                                                                */
/*  `__ansibleforms__` : what AnsibleForms tells a playbook about */
/*  the job, in one object the server always builds itself :      */
/*                                                                */
/*    version          the running AnsibleForms                   */
/*    form.name        the form that started it                   */
/*    form.repository  the repository it is in (null : none)      */
/*    job.id           the job                                    */
/*    job.parent_id    the multistep or workflow job of a step    */
/*    job.step         the step (the node's form) ; null : none   */
/*    job.launch       form, stored, schedule, relaunch, mcp, step */
/*    user             the user, as userExtravars trims it ; left */
/*                     out under none                             */
/*                                                                */
/*  It replaces `__jobid__` and `ansibleforms_user`, still sent   */
/*  beside it and deprecated. A step gets its parent's, its job   */
/*  part its own. The job id is known once the job row is written */
/*  (and a runner reads the row) : withJobId fills it in.         */
/*                                                                */
/******************************************************************/

import { appVersion } from "./version.js";

export const KEY = "__ansibleforms__";

// how a job was started (job.launch)
export const LAUNCHES = ["form", "stored", "schedule", "relaunch", "mcp", "step"];

/**
 * Put `__ansibleforms__` into a job's extravars, built anew : whatever was there (a client's, a
 * schedule's extra_vars, a stored job's) is replaced. A step starts from its parent's object (its
 * form, its user), its job part its own.
 *
 * Args:
 *   extravars (object): the job's extravars ; `ansibleforms_user` already set (setUserExtravars).
 *   options (object):
 *     form (string): the form's name.
 *     formObj (object): the form (its repository) ; a step's : the step.
 *     launch (string): how it was started (LAUNCHES).
 *     parentId (number): the multistep or workflow job of a step.
 *
 * Returns:
 *   object: the extravars.
 */
export function setAnsibleformsExtravars(extravars, { form, formObj = {}, launch = "form", parentId = null } = {}) {
  const isStep = launch === "step";
  const inherited = isStep && isObject(extravars[KEY]) ? extravars[KEY] : {};
  const info = {
    version: appVersion,
    form: isStep && isObject(inherited.form) ? { ...inherited.form } : { name: form ?? formObj?.name ?? null, repository: formObj?.repository ?? null },
    job: {
      id: null,
      parent_id: parentId ?? null,
      step: isStep ? formObj?.name ?? null : null,
      launch: LAUNCHES.includes(launch) ? launch : "form",
    },
  };
  // the user : a step its parent's ; else the one setUserExtravars put (trimmed, or none)
  const user = isStep ? inherited.user ?? extravars.ansibleforms_user : extravars.ansibleforms_user;
  if (user !== undefined && user !== null) info.user = user;
  extravars[KEY] = info;
  return extravars;
}

/**
 * The job id, once known : `__ansibleforms__.job.id`, and `__jobid__` (deprecated).
 *
 * Args:
 *   extravars (object): the job's extravars.
 *   jobId (number): the job.
 *
 * Returns:
 *   object: the extravars.
 */
export function withJobId(extravars, jobId) {
  extravars.__jobid__ = jobId;
  if (isObject(extravars[KEY])) extravars[KEY] = { ...extravars[KEY], job: { ...(extravars[KEY].job || {}), id: jobId } };
  return extravars;
}

/**
 * The user a stored job was submitted by : `__ansibleforms__.user`, or `ansibleforms_user` of a
 * job stored before it.
 *
 * Args:
 *   extravars (object): the stored extravars.
 *
 * Returns:
 *   object|undefined: the user.
 */
export function storedUser(extravars) {
  const own = isObject(extravars?.[KEY]) ? extravars[KEY].user : undefined;
  return own ?? extravars?.ansibleforms_user;
}

function isObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export default { KEY, LAUNCHES, setAnsibleformsExtravars, withJobId, storedUser };
