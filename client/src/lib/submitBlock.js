// A form's `disableSubmitWhenInvalid` (#1727) : Submit is shown disabled while a visible field fails
// its validation, with those fields named in its tooltip. The same fields stop the launch when Submit
// is clicked (validateForm in AppForm.vue), so the button and the click never disagree.

/**
 * The visible fields that fail their validation.
 *
 * Args:
 *   fields (Array<object>): the form's fields.
 *   visibility (object): true by the name of each field shown.
 *   validation (object): the fields' validation (vuelidate's), by their name.
 *
 * Returns:
 *   Array<object>: the failing fields, in the form's order.
 */
export function invalidFields(fields, visibility, validation) {
  return (fields || []).filter((field) => visibility?.[field.name] && !!validation?.[field.name]?.$invalid);
}

/**
 * What blocks Submit, followed as the form changes. While expressions and queries are still being
 * evaluated the last answer is kept : a check that is read again has no value for a moment, and the
 * button would flash.
 *
 * Args:
 *   previous (Array<string>|null): the labels blocking until now, null before the first answer.
 *   settled (boolean): true once every expression and query has its value.
 *   labels (Array<string>): the labels of the fields failing now.
 *
 * Returns:
 *   Array<string>|null: the labels blocking now, null while there was no answer yet.
 */
export function nextBlockers(previous, settled, labels) {
  if (!settled) return previous;
  // the same fields : the same answer, so nothing is drawn again
  const same = previous?.length === labels.length && labels.every((label, i) => label === previous[i]);
  return same ? previous : labels;
}

/**
 * Whether a form's Submit is disabled.
 *
 * Args:
 *   form (object): the form.
 *   blockers (Array<string>|null): what blocks it (nextBlockers), null before the first answer.
 *
 * Returns:
 *   boolean: true when the form asks for it and a field fails, or none was checked yet.
 */
export function submitDisabled(form, blockers) {
  return form?.disableSubmitWhenInvalid === true && (!blockers || blockers.length > 0);
}

/**
 * What blocks a wizard's Submit : its steps' own, of the steps that count (shown and not skipped).
 *
 * Args:
 *   steps (Array<object>): the steps that count, without the summary.
 *   byStep (object): each step's blockers, by the step's name.
 *
 * Returns:
 *   Array<string>|null: the labels of every step, null while a step was not checked yet.
 */
export function wizardBlockers(steps, byStep) {
  const all = steps.map((step) => byStep[step.name]);
  return all.some((labels) => !labels) ? null : all.flat();
}
