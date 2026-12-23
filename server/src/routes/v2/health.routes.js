import express from 'express';
const router = express.Router();
import healthController from '../../controllers/v2/health.controller.js';

// The mount already applies authobj + checkObservabilityMiddleware (see app.js) : the snapshot names
// the designer-lock holder, the config source and the repository state, so it is for those who may
// see the settings, or the observability on its own (showObservability).
router.get('/', healthController.check);

export default router;
