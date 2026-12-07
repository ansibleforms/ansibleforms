import express from 'express';
const router = express.Router();
import registryController from '../../controllers/v2/registry.controller.js';

// Connections > Registries : the container registries the EE images are pushed to and pulled
// from (an execution environment definition names one)
router.get('/', registryController.find);
router.post('/', registryController.create);
router.get('/:id', registryController.findById);
router.put('/:id', registryController.update);
router.delete('/:id', registryController.delete);
// Test connection : its v2 API with its credential's login
router.post('/:id/check', registryController.check);

export default router
