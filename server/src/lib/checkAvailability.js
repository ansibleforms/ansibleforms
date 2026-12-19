// Whether a form's check toggle would give a dry run, asked by the form as it opens (#1728) : the
// toggle is disabled, with the reason, where it would not. Only what the form says by itself is
// looked at - a template or a runner picked by one of its fields is not known yet. The launch checks
// it again on the runner (lib/checkMode.js), so an unknown answer is never a real run.

import logger from "./logger.js";
import Runner from "../models/runner.model.js";
import { resolveRunner } from "../runners/orchestrator.js";
import { getRunner } from "../runners/index.js";
import { findWorkflow } from "../models/workflowRun.js";
import { TEMPLATE_FORM_TYPES } from "./jobTypes.js";
import { productWithoutCheck } from "./checkMode.js";

// how deep a multistep or a workflow in a workflow is followed
const MAX_DEPTH = 5;

/**
 * Why a template has no check mode, as its runner says it.
 *
 * Args:
 *   impl (object): the runner's implementation.
 *   row (object): the runner.
 *   template (string): the template's name.
 *
 * Returns:
 *   Promise<object|null>: { reason, name }, or null when it runs in check mode.
 */
async function refusalOfTemplate(impl, row, template) {
  const product = productWithoutCheck({ type: row.type });
  if (product) return { reason: "runner", name: product };
  const reason = template && impl.checkRefusal ? await impl.checkRefusal(row, template) : null;
  return reason ? { reason, name: String(template) } : null;
}

/**
 * Why a form, a step or a workflow has no check mode : its own type, or the first of its steps or
 * nodes that has none.
 *
 * Args:
 *   form (object): the form, or a step.
 *   depth (number): how deep it is.
 *
 * Returns:
 *   Promise<object|null>: { reason, name }, or null.
 */
async function refusalOf(form, depth = 0) {
  if (!form || depth > MAX_DEPTH) return null;
  if (form.type === "multistep") {
    for (const step of form.steps || []) {
      const refusal = await refusalOf(step, depth + 1);
      if (refusal) return refusal;
    }
    return null;
  }
  if (form.type === "workflow") {
    const { workflow } = await findWorkflow(form.workflow);
    for (const node of workflow?.nodes || []) {
      if (node.type === "workflow_job_template") {
        const refusal = await refusalOf({ type: "workflow", workflow: node.name }, depth + 1);
        if (refusal) return refusal;
      } else if (node.type === "job_template" && node.runner) {
        const row = await Runner.findByName(node.runner);
        const refusal = row ? await refusalOfTemplate(getRunner(row.type), row, node.name) : null;
        if (refusal) return refusal;
      }
    }
    return null;
  }
  if (!TEMPLATE_FORM_TYPES.includes(form.type)) return null;
  const product = productWithoutCheck(form);
  if (product) return { reason: "runner", name: product };
  // a field that picks the template or the runner : not known before the launch
  const picked = (form.fields || []).some((f) => ["__template__", "__runner__", "__awx__"].includes(f?.name));
  if (picked || !form.template) return null;
  const { impl, row } = await resolveRunner({ jobType: "awx", formType: form.type, extravars: { __runner__: form.runner, __awx__: form.awx } });
  return refusalOfTemplate(impl, row, form.template);
}

/**
 * Whether a form can be launched in check mode with the toggle.
 *
 * Args:
 *   form (object): the form, as Form.load returned it for the user.
 *
 * Returns:
 *   Promise<object>: { available: true }, or { available: false, reason, name } - reason runner,
 *     workflow, prompt or app (lib/checkMode.js). Available when it cannot be told (a runner that
 *     does not answer) : the launch decides.
 */
export async function checkAvailability(form) {
  try {
    const refusal = await refusalOf(form);
    return refusal ? { available: false, ...refusal } : { available: true };
  } catch (err) {
    logger.debug(`Form ${form?.name}: could not tell whether it has a check mode (${err.message})`);
    return { available: true };
  }
}
