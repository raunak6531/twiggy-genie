import type { ApiErrorCode } from '@twiggy/shared';

export class AppError extends Error {
  public readonly code: ApiErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(code: ApiErrorCode, statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function requirePool<T>(pool: T | null): T {
  if (!pool) {
    throw new AppError(
      'INTERNAL_ERROR',
      503,
      'Database connection is not configured (missing DATABASE_URL).',
    );
  }
  return pool;
}
