// The Designer's RTE images (controllers/v2/rteImage.controller.js)
import express from 'express';
const router = express.Router();
import rteImageController from '../../controllers/v2/rteImage.controller.js';
import Middleware from '../../lib/middleware.js';

router.get('/', rteImageController.list);
// the repositories a new image may go to
router.get('/repositories', rteImageController.repositories);
// the pythons and the ansible-core releases, and which run together
router.get('/versions', rteImageController.versions);
// what a definition not saved yet builds (the editor's Dockerfile tab)
router.post('/preview', rteImageController.preview);
router.post('/push', Middleware.checkRteDesignMiddleware, rteImageController.push);
// the builds (jobs of type build) and the builders that run them
router.get('/builds', rteImageController.builds);
router.get('/builders', rteImageController.builders);
// the images a form may run its jobs in, and which runners honor them (the Visual tab)
router.get('/job-images', rteImageController.jobImages);
// a file of them, whole (the designer's YAML tab) : before /:name, which would take 'file' for a name
router.get('/file', rteImageController.file);
router.put('/file', Middleware.checkRteDesignMiddleware, rteImageController.saveFile);
router.post('/', Middleware.checkRteDesignMiddleware, rteImageController.create);
router.get('/:name', rteImageController.get);
// its earlier versions (the git history of its file) and its entry in one of them
router.get('/:name/versions', rteImageController.history);
router.get('/:name/version', rteImageController.historyVersion);
router.put('/:name', Middleware.checkRteDesignMiddleware, rteImageController.update);
router.delete('/:name', Middleware.checkRteDesignMiddleware, rteImageController.remove);
router.post('/:name/build', Middleware.checkRteBuildMiddleware, rteImageController.build);

export default router;
