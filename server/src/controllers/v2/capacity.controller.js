import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { describeCapacity } from '../../lib/capacity.js';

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

export default { get };
