import { Router } from 'express';
import { MenuFilterQuerySchema, RestaurantSearchQuerySchema } from '@twiggy/shared';
import { z } from 'zod';
import { optionalAuth } from '../middleware/auth.js';
import {
  getRestaurantById,
  getRestaurantMenu,
  searchRestaurants,
} from '../services/catalogService.js';

const RestaurantIdParamSchema = z.object({
  id: z.string().trim().min(1).max(16),
});

export function createCatalogRouter(): Router {
  const router = Router();

  router.get('/restaurants', optionalAuth, async (req, res, next) => {
    try {
      const query = RestaurantSearchQuerySchema.parse(req.query);
      const result = await searchRestaurants(query, req.user?.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/restaurants/:id', optionalAuth, async (req, res, next) => {
    try {
      const { id } = RestaurantIdParamSchema.parse(req.params);
      const restaurant = await getRestaurantById(id, req.user?.id);
      res.status(200).json({ restaurant });
    } catch (err) {
      next(err);
    }
  });

  router.get('/restaurants/:id/menu', optionalAuth, async (req, res, next) => {
    try {
      const { id } = RestaurantIdParamSchema.parse(req.params);
      const query = MenuFilterQuerySchema.parse(req.query);
      const result = await getRestaurantMenu(id, query, req.user?.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
