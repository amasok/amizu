import type { ErrorCode } from '@amizu/contract';
import type { Context } from 'hono';

export const failure = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500,
  error: ErrorCode,
) => c.json<{ error: ErrorCode }>({ error }, status);
