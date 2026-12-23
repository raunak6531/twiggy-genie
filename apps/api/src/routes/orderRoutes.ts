import { Router } from 'express';
import {
  CancelOrderRequestSchema,
  HighValueConfirmRequestSchema,
  OrderPreviewRequestSchema,
  OrderStatusSchema,
  PlaceOrderRequestSchema,
} from '@twiggy/shared';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import {
  advanceOrderForTest,
  cancelOrder,
  confirmHighValueOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from '../services/orderService.js';

const OrderIdParamSchema = z.object({
  id: z.string().trim().min(1).max(64),
});

const AdvanceOrderBodySchema = z.object({
  target_status: OrderStatusSchema.optional(),
});

export function createOrderRouter(): Router {
  const router = Router();

  router.use('/orders', requireAuth);

  router.post('/orders/preview', async (req, res, next) => {
    try {
      const input = OrderPreviewRequestSchema.parse(req.body ?? {});
      const preview = await previewOrder(req.user!.id, input, 'rest');
      res.status(200).json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/high-value-confirm', async (req, res, next) => {
    try {
      const input = HighValueConfirmRequestSchema.parse(req.body);
      const result = await confirmHighValueOrder(req.user!.id, input, 'rest');
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders', async (req, res, next) => {
    try {
      const input = PlaceOrderRequestSchema.parse(req.body);
      const order = await placeOrder(req.user!.id, input.confirmation_id, 'rest');
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders', async (req, res, next) => {
    try {
      const orders = await listOrders(req.user!.id);
      res.status(200).json({ orders });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id', async (req, res, next) => {
    try {
      const { id } = OrderIdParamSchema.parse(req.params);
      const order = await trackOrder(req.user!.id, id);
      res.status(200).json({ order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', async (req, res, next) => {
    try {
      const { id } = OrderIdParamSchema.parse(req.params);
      const body = CancelOrderRequestSchema.parse(req.body ?? {});
      const order = await cancelOrder(req.user!.id, id, body.reason, 'rest');
      res.status(200).json({ order });
    } catch (err) {
      next(err);
    }
  });

  // Guarded dev/test simulator endpoint (disabled in production or via env flag).
  router.post('/orders/:id/advance', async (req, res, next) => {
    try {
      const { id } = OrderIdParamSchema.parse(req.params);
      const body = AdvanceOrderBodySchema.parse(req.body ?? {});
      const order = await advanceOrderForTest(req.user!.id, id, body.target_status);
      res.status(200).json({ order });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
