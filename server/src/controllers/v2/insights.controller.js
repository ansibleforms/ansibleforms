import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { validInstant } from './audit.controller.js';
import { keptSince, describeStatistics, describeHostChanges, describeHostFailures, describeDeliveries } from '../../lib/insights.js';

/**
 * A handler of one of the Insights pages' reads : ?from is the period's start and ?to
 * its end, ISO moments. The answer says since when everything is kept too (since).
 *
 * Args:
 *   describe (Function): (user, from, to) => what the page shows (lib/insights.js).
 *   failed (string): the key of what is said when it cannot be read.
 *   ofDeliveries (boolean): what it shows are the deliveries, kept for a time of their own.
 *
 * Returns:
 *   Function: the express handler.
 */
const read = (describe, failed, ofDeliveries = false) => async function (req, res) {
  const { from, to } = req.query;
  if (!validInstant(from) || !validInstant(to)) return res.status(400).json(RestResult.error(i18n.t(req, 'audit.invalidPeriod')));
  try {
    const user = req?.user?.user || {};
    const [shown, since] = await Promise.all([describe(user, from, to), keptSince(user, ofDeliveries)]);
    res.json(RestResult.single({ ...shown, since }));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, failed), helpers.getError(err)));
  }
};

// GET /api/v2/system/statistics : the runs, how many succeeded and how long they took, by form
const statistics = read(describeStatistics, 'health.failedStatistics');
// GET /api/v2/system/host-changes : what the jobs changed, a row per job and host
const hostChanges = read(describeHostChanges, 'health.failedHostChanges');
// GET /api/v2/system/host-failures : what failed on the hosts, a row per job and host
const hostFailures = read(describeHostFailures, 'health.failedHostFailures');
// GET /api/v2/system/deliveries : the notifications sent, and those that were not
const deliveries = read(describeDeliveries, 'health.failedDeliveries', true);

export default { statistics, hostChanges, hostFailures, deliveries };
