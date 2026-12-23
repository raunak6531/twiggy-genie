import { Router } from 'express';
import { EvalTokenRequestSchema } from '@twiggy/shared';
import { createEvalToken } from '../services/evalTokenService.js';

export function createEvalRouter(): Router {
  const router = Router();

  // Exact evaluation token contract: returns HTTP 200 with { "token": "..." }
  router.post('/eval/token', async (req, res, next) => {
    try {
      const input = EvalTokenRequestSchema.parse(req.body);
      const { token } = await createEvalToken(input);
      res.status(200).json({ token });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
