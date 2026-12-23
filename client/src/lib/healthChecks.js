/******************************************************************/
/*                                                                */
/*  The Status page's checks (GET /api/v2/health) as they are     */
/*  read : a check's name and its value (admin/status.vue), and   */
/*  those the Summary says under Needs attention                  */
/*  (admin/summary.vue).                                          */
/*                                                                */
/******************************************************************/
import Helpers from '@/lib/Helpers';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

/**
 * A check's name. The keys come from the server (health.model.js), so 'health.checkDatabase' and
 * the others look unused to a plain search.
 *
 * Args:
 *   t (Function): vue-i18n's translate function.
 *   key (string): the check's key.
 *
 * Returns:
 *   string: its label.
 */
export function checkLabel(t, key) {
  return t('health.check' + key.charAt(0).toUpperCase() + key.slice(1));
}

/**
 * A check's value : a date (the last backup's) as the app shows dates, anything else as it is.
 * formatServerDate, as these dates are in the application's timezone already : converted again
 * they would not agree with the backup's own folder name.
 *
 * Args:
 *   value (*): the value.
 *
 * Returns:
 *   *: what is shown.
 */
export function checkValue(value) {
  return typeof value === 'string' && ISO.test(value) ? Helpers.formatServerDate(value) : value;
}

/**
 * The checks the Summary says, those it has a line of its own for aside : the disk, the
 * repositories, and the runners that do not answer.
 *
 * Args:
 *   checks (Array|null): the checks, { key, status, value }.
 *   summary (Object): the Summary, { disk, repositories, runners }, each null when not read.
 *
 * Returns:
 *   Object: { errors, warnings }, each the checks in that state.
 */
export function checksToSay(checks, { disk, repositories, runners }) {
  const said = (c) =>
    (c.key === 'disk' && disk) ||
    (c.key === 'repositories' && repositories) ||
    (c.key === 'runners' && runners && c.status === 'error');
  const left = (checks || []).filter((c) => !said(c));
  const inState = (status) => left.filter((c) => c.status === status);
  return { errors: inState('error'), warnings: inState('warning') };
}
