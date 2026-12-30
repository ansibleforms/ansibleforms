// The Designer's credential types (controllers/v2/credentialType.controller.js)
import express from 'express';
const router = express.Router();
import credentialTypeController from '../../controllers/v2/credentialType.controller.js';
import Middleware from '../../lib/middleware.js';

// read by the designer's users, and by who manages the credentials made from them
router.get('/', credentialTypeController.list);
// everything else is the designer's, a change with allowFormDesign
router.use(Middleware.checkDesignerMiddleware);
// the repositories a new one may go to
router.get('/repositories', credentialTypeController.repositories);
router.post('/push', Middleware.checkFormDesignMiddleware, credentialTypeController.push);
// a file of them, whole (the designer's YAML tab) : before /:name, which would take 'file' for a name
router.get('/file', credentialTypeController.file);
router.put('/file', Middleware.checkFormDesignMiddleware, credentialTypeController.saveFile);
router.post('/', Middleware.checkFormDesignMiddleware, credentialTypeController.create);
router.get('/:name', credentialTypeController.get);
// its earlier versions (the git history of its file) and its entry in one of them
router.get('/:name/versions', credentialTypeController.history);
router.get('/:name/version', credentialTypeController.historyVersion);
router.put('/:name', Middleware.checkFormDesignMiddleware, credentialTypeController.update);
router.delete('/:name', Middleware.checkFormDesignMiddleware, credentialTypeController.remove);

export default router;
