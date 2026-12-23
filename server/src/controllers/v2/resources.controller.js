import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { describeResources } from '../../lib/resources.js';

// GET /api/v2/system/resources : the processor, memory and disk of the server that answers, and its
// last minutes (Observability > Overview > Resources), from samples already taken ; with ?fresh=true, one
// more taken first (the page's Refresh).
const get = async function (req, res) {
  try {
    res.json(RestResult.single(await describeResources(req.query.fresh === 'true')));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedResources'), helpers.getError(err)));
  }
};

export default { get };
