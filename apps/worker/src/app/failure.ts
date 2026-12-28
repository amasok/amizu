import type { ErrorCode } from '@amizu/contract';
import type { Context } from 'hono';
import type { z } from 'zod';
import type { Refusal } from '../works/result.ts';

export const failure = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500,
  error: ErrorCode,
) => c.json<{ error: ErrorCode }>({ error }, status);

const STATUS = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  too_many_works: 409,
  too_many_photos: 409,
  storage_full: 409,
  newer_version: 409,
  too_many_versions: 409,
  pattern_storage_full: 409,
  daily_limit: 429,
  too_many_requests: 429,
} as const satisfies Record<Refusal, number>;

export const refused = (c: Context, reason: Refusal) => failure(c, STATUS[reason], reason);

/** 本文を読んで確かめる。JSON でないか、形が違えば null */
export async function read<T extends z.ZodType>(
  c: Context,
  schema: T,
): Promise<z.output<T> | null> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch (error) {
    // 本文の読み取りの失敗 (大きさの上限など) は、JSON の間違いと分ける
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return schema.safeParse(body).data ?? null;
}
