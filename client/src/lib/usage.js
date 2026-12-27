/******************************************************************/
/*                                                                */
/*  How much of something is used, as the dashboards say it       */
/*  (Resources, Compute, Memory) : from when it is a lot.         */
/*                                                                */
/******************************************************************/

// as the Status page's disk check (health.model.js)
export const HIGH = 85;
export const VERY_HIGH = 95;

/**
 * What a share used means.
 *
 * Args:
 *   percent (number|null): the share, null while it is not known.
 *
 * Returns:
 *   string: ok, warning or error (AppGaugeCard's level).
 */
export function usageLevel(percent) {
  return percent >= VERY_HIGH ? 'error' : percent >= HIGH ? 'warning' : 'ok';
}

/**
 * The average and the highest of a list of samples.
 *
 * Args:
 *   values (number[]): the samples.
 *
 * Returns:
 *   object: { average, highest }, null each without a sample.
 */
export function usageOver(values) {
  if (!values.length) return { average: null, highest: null };
  return { average: values.reduce((sum, v) => sum + v, 0) / values.length, highest: Math.max(...values) };
}
