// The Designer's EE images (controllers/v2/eeImage.controller.js)
import express from 'express';
const router = express.Router();
import eeImageController from '../../controllers/v2/eeImage.controller.js';
import Middleware from '../../lib/middleware.js';

router.get('/', eeImageController.list);
// the repositories a new image may go to
router.get('/repositories', eeImageController.repositories);
// the pythons and the ansible-core releases, and which run together
router.get('/versions', eeImageController.versions);
// what a definition not saved yet builds (the editor's Dockerfile tab)
router.post('/preview', eeImageController.preview);
router.post('/push', Middleware.checkRteDesignMiddleware, eeImageController.push);
// the builds (jobs of type build) and the builders that run them
router.get('/builds', eeImageController.builds);
router.get('/builders', eeImageController.builders);
// the images a form may run its jobs in, and which runners honor them (the Visual tab)
router.get('/job-images', eeImageController.jobImages);
// a file of them, whole (the designer's YAML tab) : before /:name, which would take 'file' for a name
router.get('/file', eeImageController.file);
router.put('/file', Middleware.checkRteDesignMiddleware, eeImageController.saveFile);
router.post('/', Middleware.checkRteDesignMiddleware, eeImageController.create);
router.get('/:name', eeImageController.get);
// its earlier versions (the git history of its file) and its entry in one of them
router.get('/:name/versions', eeImageController.history);
router.get('/:name/version', eeImageController.historyVersion);
router.put('/:name', Middleware.checkRteDesignMiddleware, eeImageController.update);
router.delete('/:name', Middleware.checkRteDesignMiddleware, eeImageController.remove);
router.post('/:name/build', Middleware.checkRteBuildMiddleware, eeImageController.build);

export default router;
