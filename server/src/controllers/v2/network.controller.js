import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import helpers from '../../lib/common.js';
import { describeNetwork } from '../../lib/requestCounts.js';

// GET /api/v2/system/network : the HTTP requests this server got and made in the last hour (Observability >
// Resources > Network).
const get = async function (req, res) {
  try {
    res.json(RestResult.single(describeNetwork()));
  } catch (err) {
    res.status(500).json(RestResult.error(i18n.t(req, 'health.failedNetwork'), helpers.getError(err)));
  }
};

export default { get };
