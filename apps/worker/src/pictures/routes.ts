import { drawPattern, encodePng, isPictureView, type Pattern } from '@amizu/pattern';
import { Hono } from 'hono';
import { failure } from '../app/failure.ts';
import { limitRate } from '../app/guards.ts';
import { canDraw } from '../mcp/summary.ts';
import { patternText } from '../patterns/store.ts';
import { isSigned } from '../photos/signed-url.ts';

/** ログインを確かめない `/pictures`。署名だけで守る。絵は保存せず、そのつど描く */
export function signedPicturesRoutes(now: () => number) {
  const app = new Hono<{ Bindings: Env }>();
  const path = '/:workId/:version';

  app.get(
    path,
    async (c, next) => {
      const { workId, version: id } = c.req.param();
      const { expires, signature } = c.req.query();
      const { PHOTO_URL_KEY } = c.env;
      const signed = { workId, id, expires, signature };
      return (await isSigned('picture', PHOTO_URL_KEY, signed, now()))
        ? next()
        : failure(c, 403, 'forbidden');
    },
    // `view` は同じ版の見え方なので、署名には入れない
    async (c, next) => {
      const views = c.req.queries('view') ?? [];
      return views.length > 1 || !views.every(isPictureView)
        ? failure(c, 400, 'invalid_request')
        : next();
    },
    // 写真と違い、描くたびに CPU を使うので、同じ URL をくり返し開く数を抑える
    limitRate(({ MCP_CLIENT_LIMITER }) => MCP_CLIENT_LIMITER),
    async (c) => {
      const { workId, version } = c.req.param();
      const text = await patternText(c.env.DB, workId, Number(version));
      if (text === null) return failure(c, 404, 'not_found');
      // 保存してあるのは `parsePattern` を通った編み図だけなので、確かめ直さない
      const pattern = JSON.parse(text) as Pattern;
      const view = c.req.query('view');
      const picture = canDraw(pattern)
        ? drawPattern(
            pattern,
            undefined,
            view !== undefined && isPictureView(view) ? view : undefined,
          )
        : null;
      if (!picture) return failure(c, 413, 'payload_too_large');
      return c.body(encodePng(picture), 200, { 'Content-Type': 'image/png' });
    },
  );
  return app;
}
