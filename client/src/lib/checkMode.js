// The check toggle of a form's toolbar, beside verbose (#1728) : a dry run, asked at launch. The
// server does the rest (server/src/lib/checkMode.js) : it adds the diff, marks the job, and refuses
// the run where check mode would not apply.

/**
 * The top keys of the extravars a form's fields write.
 *
 * Args:
 *   form (object): the form, its wizard's subforms inlined in `subforms`.
 *
 * Returns:
 *   Set<string>: the fields' names and the first key of their models, steps and wizard included.
 */
function writtenKeys(form) {
  const wizardSubforms = (Array.isArray(form?.wizard) ? form.wizard : [])
    .map((step) => (form.subforms || []).find((s) => s?.name === step?.subform))
    .filter(Boolean);
  const fields = [form, ...(form?.steps || []), ...wizardSubforms].flatMap((f) => f?.fields || []);
  return new Set(
    fields
      .flatMap((f) => [f?.name, ...[].concat(f?.model ?? [])])
      .filter((k) => typeof k === 'string')
      .map((k) => k.replace(/^\//, '').split('.')[0].trim()),
  );
}

/**
 * Whether a form decides check mode by itself : `check: true`, or a field called __check__. Its
 * value wins, so there is nothing to toggle.
 *
 * Args:
 *   form (object|null): the form.
 *
 * Returns:
 *   boolean: true when the toggle is not shown.
 */
export function decidesCheck(form) {
  return !!form && (form.check === true || writtenKeys(form).has('__check__'));
}

/**
 * The extravars of a launch in check mode.
 *
 * Args:
 *   extravars (object): the form's extravars.
 *   form (object): the form.
 *   recurring (boolean): for a schedule, whose extra vars run as they are written : the diff and
 *     the mark are written too, as the server does for a launch.
 *
 * Returns:
 *   object: a copy with __check__.
 */
export function withCheck(extravars, form, recurring = false) {
  const out = { ...extravars, __check__: true };
  if (!recurring) return out;
  out.__checkMode__ = true;
  if (form?.diff === undefined && !writtenKeys(form).has('__diff__')) out.__diff__ = true;
  return out;
}

/**
 * Why a form has no check mode, as its disabled toggle says it.
 *
 * Args:
 *   answer (object|null): GET /api/v2/job/check-mode's { available, reason, name }.
 *   t (function): the translator.
 *
 * Returns:
 *   string: the reason, '' when it has one.
 */
export function noCheckText(answer, t) {
  if (!answer || answer.available !== false) return '';
  return t(`form.noCheck.${answer.reason}`, { name: answer.name });
}
