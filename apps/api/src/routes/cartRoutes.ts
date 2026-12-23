import { Router } from 'express';
import { CartMutationSchema, UpdateCartItemQuantitySchema } from '@twiggy/shared';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { clearCart, getCart, mutateCart } from '../services/cartService.js';

const DishIdParamSchema = z.object({
  dishId: z.string().trim().regex(/^D\d{4}$/, 'Invalid dish ID format'),
});

export function createCartRouter(): Router {
  const router = Router();

  router.use('/cart', requireAuth);

  router.get('/cart', async (req, res, next) => {
    try {
      const cart = await getCart(req.user!.id);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/items', async (req, res, next) => {
    try {
      const input = CartMutationSchema.parse(req.body);
      const cart = await mutateCart(req.user!.id, input, 'rest');
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/cart/items/:dishId', async (req, res, next) => {
    try {
      const { dishId } = DishIdParamSchema.parse(req.params);
      const { quantity } = UpdateCartItemQuantitySchema.parse(req.body);
      const cart = await mutateCart(
        req.user!.id,
        {
          dish_id: dishId,
          quantity,
          mode: quantity === 0 ? 'remove' : 'set',
          clear_other_restaurant: false,
        },
        'rest',
      );
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart/items/:dishId', async (req, res, next) => {
    try {
      const { dishId } = DishIdParamSchema.parse(req.params);
      const cart = await mutateCart(
        req.user!.id,
        {
          dish_id: dishId,
          mode: 'remove',
          clear_other_restaurant: false,
        },
        'rest',
      );
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart', async (req, res, next) => {
    try {
      const cart = await clearCart(req.user!.id);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
