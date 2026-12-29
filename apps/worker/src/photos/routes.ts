import {
  changeMarksSchema,
  type Photo,
  photoDetailsSchema,
  photoIdSchema,
  photoViewSchema,
} from '@amizu/contract';
import { type Context, Hono } from 'hono';
import { failure, read, refused } from '../app/failure.ts';
import type { SignedInEnv } from '../app/signed-in.ts';
import type { Result } from '../works/result.ts';
import { cleanJpeg } from './clean-jpeg.ts';
import { isSigned } from './signed-url.ts';
import { photoBody } from './store.ts';

/** `/api/works/:workId/photos` の下。中身は JPEG のまま受け渡しする */
export function photosRoutes() {
  const app = new Hono<SignedInEnv>();
  const path = '/:workId/photos/:id';

  app.get(path, async (c) => {
    const { workId, id } = c.req.param();
    return jpeg(c, await c.var.photos.body(workId, id));
  });

  app.put(path, async (c) => {
    const id = photoIdSchema.safeParse(c.req.param('id'));
    const view = photoViewSchema.safeParse(c.req.query('view'));
    if (!id.success || !view.success) return failure(c, 400, 'invalid_request');
    // 画面は描き直してから送るが、API に直に送られたものにも、付属情報を残さない
    const content = cleanJpeg(new Uint8Array(await c.req.arrayBuffer()));
    if (!content) return failure(c, 400, 'invalid_photo');
    return answer(c, await c.var.photos.add(c.req.param('workId'), id.data, view.data, content));
  });

  app.patch(path, async (c) => {
    const details = await read(c, photoDetailsSchema);
    if (!details) return failure(c, 400, 'invalid_request');
    const { workId, id } = c.req.param();
    return answer(c, await c.var.photos.describe(workId, id, details));
  });

  // 方向とメモとは道を分ける。印を知らない前の画面が、方向を直しても、印は消えない
  app.patch(`${path}/marks`, async (c) => {
    const changes = await read(c, changeMarksSchema);
    if (!changes) return failure(c, 400, 'invalid_request');
    const { workId, id } = c.req.param();
    return answer(c, await c.var.photos.mark(workId, id, changes));
  });

  app.delete(path, async (c) => {
    const { workId, id } = c.req.param();
    const result = await c.var.photos.remove(workId, id);
    return result.ok ? c.body(null, 204) : refused(c, result.reason);
  });

  return app;
}

/** ログインを確かめない `/photos`。署名だけで守る */
export function signedPhotosRoutes(now: () => number) {
  const app = new Hono<{ Bindings: Env }>();
  app.get('/:workId/:photoId', async (c) => {
    const { workId, photoId } = c.req.param();
    const { expires, signature } = c.req.query();
    const { DB, PHOTOS, PHOTO_URL_KEY } = c.env;
    if (
      !(await isSigned('photo', PHOTO_URL_KEY, { workId, id: photoId, expires, signature }, now()))
    ) {
      return failure(c, 403, 'forbidden');
    }
    return jpeg(c, await photoBody(DB, PHOTOS, workId, photoId));
  });
  return app;
}

const jpeg = (c: Context, photo: R2ObjectBody | null) =>
  photo ? c.body(photo.body, 200, { 'Content-Type': 'image/jpeg' }) : failure(c, 404, 'not_found');

const answer = (c: Context, result: Result<Photo>) =>
  result.ok ? c.json(result.value) : refused(c, result.reason);
