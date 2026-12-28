import { createMcpHandler } from '@modelcontextprotocol/server';
import { type Context, Hono } from 'hono';
import { defineMiddleware } from 'hono/handler';
import { z } from 'zod';
import { failure, read } from '../app/failure.ts';
import { isOwnOrigin, limitJson, limitRate, secureOrigin } from '../app/guards.ts';
import { storesFor } from '../app/signed-in.ts';
import { findTokenOwner, type TokenOwner } from '../tokens/store.ts';
import { createServer } from './tools.ts';

interface McpEnv {
  Bindings: Env;
  Variables: { owner: TokenOwner; origin: string };
}

/** `/mcp`。Bearer のトークンだけで守り、Cookie は見ない。要求ごとに完結し、状態を持たない */
export function mcpRoutes(now: () => number) {
  const app = new Hono<McpEnv>();

  app.use(
    onlySecure,
    ownOrigin,
    limitRate(({ MCP_CLIENT_LIMITER }) => MCP_CLIENT_LIMITER),
  );

  app.use(async (c, next) => {
    const [, secret = ''] = /^Bearer +(\S+)$/i.exec(c.req.header('Authorization') ?? '') ?? [];
    const owner = await findTokenOwner(c.env, secret, now());
    // ない・違う・期限切れ・止めた・許可から外れた、のどれかは分けない
    if (!owner) return unauthorized(c);
    const { success } = await c.env.MCP_TOKEN_LIMITER.limit({ key: owner.tokenId });
    if (!success) return failure(c, 429, 'too_many_requests');
    c.set('owner', owner);
    return next();
  });

  app.all('/', limitJson, async (c) => {
    let parsedBody: Record<string, unknown> | undefined;
    if (c.req.method === 'POST') {
      // まとめた要求 (配列) は断る。1 回の要求で、写真を何枚も読ませないため
      parsedBody = (await read(c, z.record(z.string(), z.unknown()))) ?? undefined;
      if (!parsedBody) return failure(c, 400, 'invalid_request');
    }
    const { APP_VERSION, PHOTO_URL_KEY } = c.env;
    const context = {
      ...storesFor(c.env, c.var.owner, now),
      version: APP_VERSION,
      scope: c.var.owner.scope,
      signing: { key: PHOTO_URL_KEY, origin: c.var.origin },
      // トークンを増やしても回数が増えないように、人ごとに数える
      canList: async () =>
        (await c.env.MCP_LIST_LIMITER.limit({ key: c.var.owner.userId })).success,
      now,
    };
    // 知らせを待ち続けるつなぎ方は、使わないので受け付けない
    const handler = createMcpHandler(() => createServer(context), { maxSubscriptions: 0 });
    const response = await handler.fetch(c.req.raw, { ...(parsedBody && { parsedBody }) });
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  });

  return app;
}

/** 暗号化していない要求は、トークンを見る前に断る。写真の URL も、ここを通った origin だけで作る */
const onlySecure = defineMiddleware<McpEnv>(async (c, next) => {
  const origin = secureOrigin(new URL(c.req.url), c.env.APP_ENV);
  if (origin === null) return failure(c, 403, 'forbidden');
  c.set('origin', origin);
  return next();
});

/** エージェントは Origin を付けない。付いていれば、自分の画面からの要求だけを通す */
const ownOrigin = defineMiddleware<McpEnv>(async (c, next) => {
  const origin = c.req.header('Origin');
  if (origin !== undefined && !isOwnOrigin(origin, new URL(c.req.url), c.env.APP_ENV)) {
    return failure(c, 403, 'forbidden');
  }
  return next();
});

function unauthorized(c: Context) {
  c.header('WWW-Authenticate', 'Bearer');
  return failure(c, 401, 'unauthorized');
}
