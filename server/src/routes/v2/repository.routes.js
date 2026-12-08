import express from 'express';
const router = express.Router();
import repositoryController from '../../controllers/v2/repository.controller.js';
// Retrieve all repositorys
router.get('/', repositoryController.find);
// Create a new repository
router.post('/', repositoryController.create);
// how many repositories' last pull, and last push, failed (the header's bell) : two segments,
// so no repository's name can stand for it
router.get('/failed/count', repositoryController.failedCount);
// Retrieve a single repository with id
router.get('/:name', repositoryController.findByName);
// what turning its object usages on or off would do (changes nothing)
router.get('/:name/usage-preview', repositoryController.usagePreview);
// Update a repository with id
router.put('/:name', repositoryController.update);
// Delete a repository with id
router.delete('/:name', repositoryController.delete);
// Clone a repository by name
router.post('/:name/clone/', repositoryController.clone);
// reset a repository by name
router.post('/:name/reset/', repositoryController.reset);
// Pull a repository by name
router.post('/:name/pull/', repositoryController.pull);
// Commit & push a forms repository by name
router.post('/:name/sync/', repositoryController.sync);

export default router