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
 * How a figure says its level (AppInsightFigure) : its bar's colour, a warning beside its note.
 *
 * Args:
 *   percent (number|null): the share.
 *   t (Function): vue-i18n's translate function.
 *
 * Returns:
 *   object: { percent, level, tone, warning (empty when it is fine) }.
 */
export function levelFigure(percent, t) {
  const level = usageLevel(percent);
  return {
    percent,
    level,
    tone: { error: 'text-danger', warning: 'text-warning-emphasis' }[level],
    warning: level === 'ok' ? '' : t(level === 'error' ? 'resourcesPage.veryHigh' : 'resourcesPage.high'),
  };
}
