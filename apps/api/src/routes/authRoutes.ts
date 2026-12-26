import { Router, type Response } from 'express';
import {
  AddressInputSchema,
  LoginSchema,
  RegisterSchema,
  UpdateProfileSchema,
} from '@twiggy/shared';
import { z } from 'zod';
import { env } from '../config/env.js';
import { AUTH_COOKIE_NAME, requireAuth } from '../middleware/auth.js';
import {
  createUserAddress,
  deleteUserAddress,
  getUserProfile,
  listUserAddresses,
  loginUser,
  registerUser,
  updateUserProfile,
} from '../services/authService.js';
import {
  clearPreferenceMemory,
  getPreferenceMemory,
} from '../services/preferenceMemoryService.js';

const AddressIdParamSchema = z.object({
  id: z.string().uuid(),
});

function getAuthCookieOptions() {
  const isProd = env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: (isProd ? 'none' : 'lax') as 'none' | 'lax',
    secure: isProd,
    path: '/',
  };
}

function setAuthCookie(res: Response, token: string): void {
  res.cookie(AUTH_COOKIE_NAME, token, {
    ...getAuthCookieOptions(),
    maxAge: 24 * 60 * 60 * 1000,
  });
}

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/auth/register', async (req, res, next) => {
    try {
      const input = RegisterSchema.parse(req.body);
      const result = await registerUser(input);
      setAuthCookie(res, result.token);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const input = LoginSchema.parse(req.body);
      const result = await loginUser(input);
      setAuthCookie(res, result.token);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', (_req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, getAuthCookieOptions());
    res.status(200).json({ status: 'logged_out' });
  });

  router.get('/profile', requireAuth, async (req, res, next) => {
    try {
      const profile = await getUserProfile(req.user!.id);
      res.status(200).json({ user: profile });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/profile', requireAuth, async (req, res, next) => {
    try {
      const input = UpdateProfileSchema.parse(req.body);
      const profile = await updateUserProfile(req.user!.id, input);
      res.status(200).json({ user: profile });
    } catch (err) {
      next(err);
    }
  });

  router.get('/profile/memory', requireAuth, async (req, res, next) => {
    try {
      const memory = await getPreferenceMemory(req.user!.id);
      res.status(200).json({ memory });
    } catch (err) {
      next(err);
    }
  });

  router.post('/profile/memory/clear', requireAuth, async (req, res, next) => {
    try {
      const result = await clearPreferenceMemory(req.user!.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/addresses', requireAuth, async (req, res, next) => {
    try {
      const addresses = await listUserAddresses(req.user!.id);
      res.status(200).json({ addresses });
    } catch (err) {
      next(err);
    }
  });

  router.post('/addresses', requireAuth, async (req, res, next) => {
    try {
      const input = AddressInputSchema.parse(req.body);
      const address = await createUserAddress(req.user!.id, input);
      res.status(201).json({ address });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/addresses/:id', requireAuth, async (req, res, next) => {
    try {
      const { id } = AddressIdParamSchema.parse(req.params);
      await deleteUserAddress(req.user!.id, id);
      res.status(200).json({ deleted: true, id });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
