/******************************************************************/
/*                                                                */
/*  A time as a page shows it, in SQL : the database holds the    */
/*  times in UTC, a page shows them on the user's clock and in    */
/*  their date format. The user log's search and the jobs list's  */
/*  (its search, its days) ask for them as they are shown.        */
/*                                                                */
/******************************************************************/

// the date formats of the pages (models/settings.model.js), as MySQL writes them
export const DATE_PATTERNS = new Map([
  ['YYYY-MM-DD', '%Y-%m-%d'],
  ['DD/MM/YYYY', '%d/%m/%Y'],
  ['MM/DD/YYYY', '%m/%d/%Y'],
  ['DD.MM.YYYY', '%d.%m.%Y'],
]);

/**
 * A text as a LIKE pattern that finds it anywhere, its own % and _ taken as they are.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   string: the pattern.
 */
export const anywhere = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * The offset of a time zone now, for a database without its time zone tables.
 *
 * Args:
 *   zone (string|null): an IANA name.
 *
 * Returns:
 *   object: { zone, offset }, UTC when it is no zone.
 */
export function clockOf(zone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone || 'UTC', timeZoneName: 'longOffset' }).formatToParts();
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    return { zone: zone || 'UTC', offset: name.replace('GMT', '') || '+00:00' };
  } catch {
    return { zone: 'UTC', offset: '+00:00' };
  }
}

/**
 * A UTC column on a clock, written as a pattern says.
 *
 * Args:
 *   column (string): the column, an SQL expression of the app's own, never a request's text.
 *   clock (object): { zone, offset } (clockOf).
 *   pattern (string): MySQL's DATE_FORMAT pattern.
 *
 * Returns:
 *   object: { sql, vars }, the expression and its values in order.
 */
export const shownTime = (column, clock, pattern) => ({
  sql: `DATE_FORMAT(COALESCE(CONVERT_TZ(${column}, '+00:00', ?), CONVERT_TZ(${column}, '+00:00', ?)), ?)`,
  vars: [clock.zone, clock.offset, pattern],
});

/**
 * The pattern of a date and time as the pages write them.
 *
 * Args:
 *   dateFormat (string|null): the date format picked.
 *
 * Returns:
 *   string: MySQL's pattern ; the ISO date's for a format that is not offered.
 */
export const timePattern = (dateFormat) => `${DATE_PATTERNS.get(dateFormat) || DATE_PATTERNS.get('YYYY-MM-DD')} %H:%i:%s`;
