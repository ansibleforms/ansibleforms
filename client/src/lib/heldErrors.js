// The error of a validIf or validIfNot, shown without blinking. Such a rule reads another field, a
// check, often an expression : when a value it depends on changes, the check is emptied and worked out
// again, and an empty check fails a validIf (or passes a validIfNot) for a moment. The error shown
// meanwhile is the one of the last answer. Only what is shown waits : the validation itself does not,
// so nothing is launched on an old answer.

import { unref } from 'vue';

const CHECK_RULES = ['validIf', 'validIfNot'];

/**
 * Whether an error comes from a rule that reads a check.
 *
 * Args:
 *   error (object): an error of the field's validation (vuelidate's).
 *
 * Returns:
 *   boolean: true for a validIf or validIfNot.
 */
export function isCheckError(error) {
  return CHECK_RULES.includes(error?.$params?.type);
}

/**
 * An error as it is shown now : its text as it reads, which would follow the form otherwise (a
 * description may name a field's value, empty while it is worked out again).
 *
 * Args:
 *   error (object): an error of the field's validation (vuelidate's).
 *
 * Returns:
 *   object: its id, its rule and its text.
 */
export function asShown(error) {
  const text = unref(error.$message);
  return { $uid: error.$uid, $params: { type: error.$params?.type, description: text }, $message: text };
}

/**
 * The fields a field's validIf and validIfNot read.
 *
 * Args:
 *   field (object): the field's definition.
 *
 * Returns:
 *   Array<string>: their names.
 */
export function checksOf(field) {
  return CHECK_RULES.map((rule) => field?.[rule]?.field).filter(Boolean);
}

/**
 * The errors to show of a field.
 *
 * Args:
 *   errors (Array<object>): its errors now.
 *   held (Array<object>|undefined): its check errors at the last answer.
 *   pending (boolean): true while a check it reads is worked out again.
 *
 * Returns:
 *   Array<object>: its errors now, the check errors replaced by the last answer's while pending.
 */
export function heldErrors(errors, held, pending) {
  return pending ? [...errors.filter((error) => !isCheckError(error)), ...(held || [])] : errors;
}
