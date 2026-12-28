import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { validInstant } from './audit.controller.js';
import { describeCapacity } from '../../lib/capacity.js';
import { describeCapacityHours } from '../../lib/capacityHistory.js';

// GET /api/v2/system/capacity : the jobs each runner runs out of its slots, and those waiting for one
// (Observability > Connections > Runners, Builders) ; with ?fresh=true, every runner is asked again first (the
// page's Refresh).
const get = async function (req, res) {
  try {
    res.json(RestResult.single(await describeCapacity(req.query.fresh === 'true')));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedCapacity'), helpers.getError(err)));
  }
};

// GET /api/v2/system/capacity/hours : the runners and the builders by the hour, since ?from (an ISO moment)
const hours = async function (req, res) {
  const { from } = req.query;
  if (!validInstant(from)) return res.status(400).json(RestResult.error(i18n.t(req, 'audit.invalidPeriod')));
  try {
    res.json(RestResult.single(await describeCapacityHours(from)));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedCapacity'), helpers.getError(err)));
  }
};

export default { get, hours };
