// Check mode asked at launch : the `check` toggle of the form toolbar, beside `verbose` (#1728).
//
// A form can always run in check mode by itself (`check: true`, or a field called __check__) : that
// is the form's own, and nothing here touches it. The toggle is the user's : the browser sends
// `__check__: true` for a form that declares no such field, the server checks the role option
// (allowCheckMode) and marks the job with __checkMode__. An AI agent (MCP, the chat assistant) asks
// with the mark itself : its user sees no field, so a form's __check__ field does not win there.
//
// The mark is what makes the toggle safe. A dry run that loses its flag on the way is a real run,
// so wherever check mode cannot apply - a Rundeck or a Jenkins job has none, an AWX template may not
// prompt for its job type, an AWX workflow has none of its own - a marked job is refused instead of
// run. A step of a multistep, a node of a workflow and a relaunch get the mark from their parent.

import Errors from "./errors.js";

/** the role option that lets a user tick the toggle */
const CHECK_OPTION = "allowCheckMode";

// the keys a dry run carries : to a step, a node and a relaunch
const CARRIED = ["__check__", "__diff__", "__checkMode__"];

// the runner types with no check mode at all, as their products are called
const WITHOUT_CHECK = { rundeck: "Rundeck", jenkins: "Jenkins" };

/**
 * Whether a job was asked to run in check mode with the toggle.
 *
 * Args:
 *   extravars (object): the job's extravars.
 *
 * Returns:
 *   boolean: true for a marked job.
 */
export function isCheckRun(extravars) {
  return extravars?.__checkMode__ === true;
}

/**
 * Whether a value asks for check mode : true, or how YAML, JSON and a query write it. Anything
 * else that was dropped instead would be a real run.
 *
 * Args:
 *   value (any): the __check__ given.
 *
 * Returns:
 *   boolean: true when it asks for it.
 */
const asksCheck = (value) => value === true || value === 1 || /^(true|yes|on|1)$/i.test(String(value ?? "").trim());

/**
 * Takes the toggle out of a client's extravars : the keys are the server's to write (markCheckRun),
 * after the launch validation, so they are never compared with the form's own output.
 *
 * Args:
 *   extravars (object): the extravars the client sent ; its __check__ and __diff__ are removed,
 *     unless the form declares them.
 *   declared (Set<string>): the reserved keys the form declares as fields of its own.
 *
 * Returns:
 *   boolean: true when check mode was asked ; false for a form with a __check__ field, whose
 *     value wins over the toggle - not over the mark, which asks for a dry run whatever it says.
 */
export function takeCheckToggle(extravars, declared) {
  if (!extravars || typeof extravars !== "object") return false;
  const marked = isCheckRun(extravars);
  delete extravars.__checkMode__;
  if (declared.has("__check__")) return marked;
  const asked = marked || asksCheck(extravars.__check__);
  delete extravars.__check__;
  if (!declared.has("__diff__")) delete extravars.__diff__;
  return asked;
}

/**
 * Refuses the toggle to a user whose roles do not allow it, and for a form that has no check mode.
 *
 * Args:
 *   user (object): who launches (its options).
 *   formObj (object): the form.
 *
 * Raises:
 *   AccessDeniedError: without allowCheckMode, with the code CHECK_FORBIDDEN.
 *   BadRequestError: a Rundeck or Jenkins form, or a multistep with such a step (NO_CHECK_MODE).
 */
export function assertCheckAllowed(user, formObj) {
  if (!user?.options?.[CHECK_OPTION]) {
    throw Object.assign(new Errors.AccessDeniedError("You do not have permission to run jobs in check mode."), { code: "CHECK_FORBIDDEN" });
  }
  const product = productWithoutCheck(formObj);
  if (product) throw noCheckMode("runner", product);
}

/**
 * Marks a job as a dry run : in check mode, with the diff of what it would change - unless the form
 * says its own about the diff.
 *
 * Args:
 *   extravars (object): the job's extravars, changed in place.
 *   formObj (object): the form.
 */
export function markCheckRun(extravars, formObj) {
  extravars.__check__ = true;
  extravars.__checkMode__ = true;
  if (extravars.__diff__ === undefined && formObj?.diff === undefined) extravars.__diff__ = true;
}

/**
 * What a dry run of the toggle hands to a job it starts : a step, a node, a relaunch.
 *
 * Args:
 *   extravars (object): the extravars of the job it comes from.
 *
 * Returns:
 *   object: the keys to lay over the started job's ; {} when it is no dry run of the toggle.
 */
export function carriedCheck(extravars) {
  if (!isCheckRun(extravars)) return {};
  return Object.fromEntries(CARRIED.filter((k) => extravars[k] !== undefined).map((k) => [k, extravars[k]]));
}

/**
 * What a multistep or a workflow hands to a step or a node : a dry run of the toggle whole, and a
 * check mode the form asked by itself (a __check__ field) where the step does not say its own.
 *
 * Args:
 *   extravars (object): the extravars of the multistep or workflow job.
 *   own (any): the step's own check, undefined without one.
 *
 * Returns:
 *   object: the keys to lay over the step's ; {} when it is no dry run.
 */
export function checkForChild(extravars, own = undefined) {
  if (isCheckRun(extravars)) return carriedCheck(extravars);
  if (own !== undefined || !asksCheck(extravars?.__check__)) return {};
  return { __check__: true, ...(extravars.__diff__ !== undefined ? { __diff__: extravars.__diff__ } : {}) };
}

/**
 * Why a form type has no check mode, from the form alone : its type, or that of one of its steps.
 *
 * Args:
 *   formObj (object): the form, or a step.
 *
 * Returns:
 *   string|null: the product without a check mode (Rundeck, Jenkins), or null.
 */
export function productWithoutCheck(formObj) {
  if (formObj?.type === "multistep") {
    for (const step of formObj.steps || []) {
      const product = productWithoutCheck(step);
      if (product) return product;
    }
    return null;
  }
  return WITHOUT_CHECK[formObj?.type] || null;
}

/**
 * Why an AWX, AAP or Ascender template would not run in check mode, though the launch asks for it :
 * AWX ignores a job type its template does not prompt for, and runs.
 *
 * Args:
 *   template (object): the template, as AWX's API gives it.
 *
 * Returns:
 *   string|null: "workflow" (a workflow template has no job type), "prompt" (the template does not
 *     prompt for it), or null when it runs in check mode.
 */
export function awxCheckRefusal(template) {
  if (template?.type === "workflow_job_template") return "workflow";
  if (template?.ask_job_type_on_launch === true || template?.job_type === "check") return null;
  return "prompt";
}

/**
 * Why a Semaphore template would not run in check mode : only its Ansible templates take dry_run.
 *
 * Args:
 *   template (object): the template, as Semaphore's API gives it ; one from before 2.10 names no
 *     app, they were all Ansible's.
 *
 * Returns:
 *   string|null: "app", or null when it runs in check mode.
 */
export function semaphoreCheckRefusal(template) {
  return template?.app && template.app !== "ansible" ? "app" : null;
}

// what each refusal says, in a job's output and in the API's answer
const REFUSALS = {
  runner: (name) => `${name} has no check mode`,
  workflow: (name) => `template ${name} is a workflow template, which has no check mode`,
  prompt: (name) => `template ${name} does not prompt for its job type: switch on "Prompt on launch" beside Job Type on the template`,
  app: (name) => `template ${name} is no Ansible template, it has no check mode`,
};

/**
 * Why there is no check mode, as a phrase.
 *
 * Args:
 *   reason (string): runner, workflow, prompt or app.
 *   name (string): the product, or the template.
 *
 * Returns:
 *   string: the phrase.
 */
export const refusalText = (reason, name) => REFUSALS[reason](name);

/**
 * The error a dry run that cannot be one ends with.
 *
 * Args:
 *   reason (string): runner, workflow, prompt or app.
 *   name (string): the product, or the template.
 *
 * Returns:
 *   BadRequestError: with the code NO_CHECK_MODE.
 */
export function noCheckMode(reason, name) {
  const err = new Errors.BadRequestError(`Not run: it was launched in check mode, and ${refusalText(reason, name)}`);
  err.code = "NO_CHECK_MODE";
  return err;
}
