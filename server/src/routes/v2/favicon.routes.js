import express from 'express';
import passport from 'passport';
import faviconController from '../../controllers/v2/favicon.controller.js';
import Middleware from '../../lib/middleware.js';
import { API_STRATEGIES } from '../../auth/auth_jwt.js';

const router = express.Router();

// the website icon shows in the browser tab before anyone signs in, so reading it is public ;
// changing it needs an authenticated user with settings access (as the logo)
// AnsibleForms' own token, else one of a JWT authentication provider, as every api route
const authenticate = passport.authenticate(API_STRATEGIES, { session: false });

router.get('/', faviconController.get);
router.post('/', authenticate, Middleware.checkAppearanceMiddleware, faviconController.update);
router.delete('/', authenticate, Middleware.checkAppearanceMiddleware, faviconController.remove);

export default router
