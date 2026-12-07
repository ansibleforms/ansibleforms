import express from 'express';
import favouriteController from '../../controllers/v2/favourite.controller.js';

// every signed-in user : their own favourite forms (the star on the forms page)
const router = express.Router();
router.get('/', favouriteController.find);
router.put('/:form', favouriteController.add);
router.delete('/:form', favouriteController.remove);

export default router
