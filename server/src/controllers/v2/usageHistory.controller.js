import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { validInstant } from './audit.controller.js';
import { describeRequestHours, describeRequestNames, describeResourceHours } from '../../lib/usageHistory.js';

/**
 * A handler of one of the Resources pages' histories : ?from is the period's start and ?to its end, ISO
 * moments.
 *
 * Args:
 *   describe (Function): (from, to) => what the page shows (lib/usageHistory.js).
 *   failed (string): the key of what is said when it cannot be read.
 *
 * Returns:
 *   Function: the express handler.
 */
const read = (describe, failed) => async function (req, res) {
  const { from, to } = req.query;
  if (!validInstant(from) || !validInstant(to)) return res.status(400).json(RestResult.error(i18n.t(req, 'audit.invalidPeriod')));
  try {
    res.json(RestResult.single(await describe(from, to)));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, failed), helpers.getError(err)));
  }
};

// GET /api/v2/system/resources/hours : the processor and the memory of each node by the hour
const resourceHours = read(describeResourceHours, 'health.failedResources');
// GET /api/v2/system/network/hours : the requests by the hour
const requestHours = read(describeRequestHours, 'health.failedNetwork');
// GET /api/v2/system/network/requests : the paths and the hosts requested in a period
const requestNames = read(describeRequestNames, 'health.failedNetwork');

export default { resourceHours, requestHours, requestNames };
