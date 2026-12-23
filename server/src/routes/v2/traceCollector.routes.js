import express from 'express';
const router = express.Router();
import traceCollectorController from '../../controllers/v2/traceCollector.controller.js';

router.get('/', traceCollectorController.find);
router.post('/', traceCollectorController.create);
router.get('/:id', traceCollectorController.findById);
router.put('/:id', traceCollectorController.update);
router.delete('/:id', traceCollectorController.delete);
// a test trace to the saved collector
router.post('/:id/check', traceCollectorController.check);

export default router
