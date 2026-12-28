import {
  changeVisibilitySchema,
  createWorkSchema,
  updateWorkSchema,
  type Work,
  type WorkSummary,
} from '@amizu/contract';
import { type Context, Hono } from 'hono';
import { failure, read, refused } from '../app/failure.ts';
import type { SignedInEnv } from '../app/signed-in.ts';
import type { Result } from './result.ts';

export function worksRoutes() {
  const app = new Hono<SignedInEnv>();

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
    return result.ok ? c.body(null, 204) : refused(c, result.reason);
  });

  return app;
}

function answer(c: Context, result: Result<Work>, status: 200 | 201 = 200) {
  return result.ok ? c.json(result.value, status) : refused(c, result.reason);
}
