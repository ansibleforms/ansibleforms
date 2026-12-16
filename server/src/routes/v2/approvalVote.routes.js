import express from 'express';
const router = express.Router();
import approvalVoteController from '../../controllers/v2/approvalVote.controller.js';

// The mount applies authobj + checkAuditMiddleware (see app.js) : the votes are an audit trail.
// GET only, on purpose : a vote is never edited or deleted, as Ascender's.
router.get('/', approvalVoteController.findAll);

export default router;
