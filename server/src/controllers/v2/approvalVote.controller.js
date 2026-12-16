'use strict';
/******************************************************************/
/*                                                                */
/*  The approval votes across jobs (GET /api/v2/approval-votes) : */
/*  the trail of who approved or rejected what, kept after the    */
/*  jobs are cleaned up. Read only ; for whoever may read the     */
/*  audit log (the mount, app.js).                                */
/*                                                                */
/******************************************************************/
import ApprovalVote from '../../models/approvalVote.model.js';
import RestResult from '../../models/restResult.model.v2.js';
import i18n from '../../lib/i18n.js';
import { publicMessage } from './publicError.js';

/**
 * The votes, newest first, a page at a time : { records, total }.
 *
 * Args:
 *   req (object): the request ; its query's search (the form, the approval's title, the voter or
 *     the comment), user, vote (approve or reject), job, limit and offset.
 *   res (object): the response ; 400 for a vote or a job that is not one.
 */
const findAll = async function (req, res) {
  const q = req.query || {};
  try {
    const result = await ApprovalVote.list({
      search: q.search,
      user: q.user,
      vote: q.vote,
      job: q.job,
      limit: q.limit,
      offset: q.offset,
    });
    res.json(RestResult.single(result));
  } catch (err) {
    if (err.name === 'BadRequestError') {
      res.status(400).json(RestResult.error(err.message));
    } else {
      res.status(500).json(RestResult.error(i18n.t(req, 'jobs.failedVotes'), publicMessage(req, err)));
    }
  }
};

export default { findAll };
