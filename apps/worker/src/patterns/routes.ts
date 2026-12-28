import { confirmSchema, type Version } from '@amizu/contract';
import { Hono } from 'hono';
import { failure, read, refused } from '../app/failure.ts';
import type { SignedInEnv } from '../app/signed-in.ts';

/** `/api/works/:workId` の下。版を書くのは MCP だけなので、ここには置かない */
export function patternsRoutes() {
  const app = new Hono<SignedInEnv>();

  app.get('/:workId/versions', async (c) => {
    const result = await c.var.patterns.list(c.req.param('workId'));
    return result.ok
      ? c.json<{ versions: Version[] }>({ versions: result.value })
      : refused(c, result.reason);
  });

  app.get('/:workId/versions/:number{[1-9][0-9]{0,5}}', async (c) => {
    const { workId, number } = c.req.param();
    const result = await c.var.patterns.get(workId, Number(number));
    if (!result.ok) return refused(c, result.reason);
    // 保存した JSON をそのままつなぐ。読んで書き直す時間を省くため
    const { version, pattern } = result.value;
    const body = `${JSON.stringify(version).slice(0, -1)},"pattern":${pattern}}`;
    return c.body(body, 200, { 'Content-Type': 'application/json' });
  });

  app.put('/:workId/confirmation', async (c) => {
    const body = await read(c, confirmSchema);
    if (!body) return failure(c, 400, 'invalid_request');
    const result = await c.var.patterns.confirm(c.req.param('workId'), body.number);
    return result.ok ? c.json<Version>(result.value) : refused(c, result.reason);
  });

  return app;
}
