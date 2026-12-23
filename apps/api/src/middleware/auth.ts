import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors.js';
import { type AuthenticatedUser, verifyAuthToken } from '../services/authService.js';

export const AUTH_COOKIE_NAME = 'twiggy_token';

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthenticatedUser;
    authToken?: string;
  }
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) return token;
  }

  const cookieToken: unknown = req.cookies?.[AUTH_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
    return cookieToken.trim();
  }

  return null;
}

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractToken(req);
    if (!token) {
      throw new AppError('UNAUTHORIZED', 401, 'Authentication token is required.');
    }
    req.user = await verifyAuthToken(token);
    req.authToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    next();
    return;
  }

  try {
    req.user = await verifyAuthToken(token);
    req.authToken = token;
    next();
  } catch (err) {
    // Reject explicitly supplied invalid tokens rather than silently ignoring them.
    next(err);
  }
}
