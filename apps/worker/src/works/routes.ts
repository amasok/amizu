import {
  changeVisibilitySchema,
  createWorkSchema,
  type ErrorCode,
  updateWorkSchema,
  type Work,
  type WorkSummary,
} from '@amizu/contract';
import { type Context, Hono } from 'hono';
import type { z } from 'zod';
import { failure } from '../app/failure.ts';
import type { Refusal, Result, workStore } from './store.ts';

export interface WorksEnv {
  Bindings: Env;
  Variables: { works: ReturnType<typeof workStore> };
}

const STATUS = {
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  too_many_works: 409,
  daily_limit: 429,
} as const satisfies Record<Refusal, number> & Partial<Record<ErrorCode, number>>;

export function worksRoutes() {
  const app = new Hono<WorksEnv>();

  app.get('/', async (c) => c.json<{ works: WorkSummary[] }>({ works: await c.var.works.list() }));

  app.post('/', async (c) => {
    const fields = await read(c, createWorkSchema);
    if (!fields) return failure(c, 400, 'invalid_request');
    return answer(c, await c.var.works.create(fields), 201);
  });

  app.get('/:id', async (c) => answer(c, await c.var.works.get(c.req.param('id'))));

  app.put('/:id', async (c) => {
    const fields = await read(c, updateWorkSchema);
    if (!fields) return failure(c, 400, 'invalid_request');
    return answer(c, await c.var.works.update(c.req.param('id'), fields));
  });

  app.put('/:id/visibility', async (c) => {
    const body = await read(c, changeVisibilitySchema);
    if (!body) return failure(c, 400, 'invalid_request');
    return answer(c, await c.var.works.changeVisibility(c.req.param('id'), body.visibility));
  });

  app.delete('/:id', async (c) => {
    const result = await c.var.works.remove(c.req.param('id'));
    return result.ok ? c.body(null, 204) : failure(c, STATUS[result.reason], result.reason);
  });

  return app;
}

/** 本文を読んで確かめる。JSON でないか、形が違えば null */
async function read<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T> | null> {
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

function answer(c: Context, result: Result<Work>, status: 200 | 201 = 200) {
  return result.ok
    ? c.json(result.value, status)
    : failure(c, STATUS[result.reason], result.reason);
}
