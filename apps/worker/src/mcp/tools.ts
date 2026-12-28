import { type Photo, photoIdSchema, type Scope, statusSchema, type Work } from '@amizu/contract';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { signPhotoUrl } from '../photos/signed-url.ts';
import { instructionsFor } from './guide.ts';
import { PATTERN_READERS, PATTERN_WRITERS } from './pattern-tools.ts';
import { json, NOT_FOUND, problem, STRICT } from './results.ts';
import { defineTool, type Tool, type ToolContext } from './tool.ts';

/** 一度に返す作品 */
const PAGE = 50;
/**
 * 画像として返す写真の大きさ (バイト)。
 * base64 と JSON にする時間を、Workers の Free プランの CPU 時間 (1 回 10 ms) に収めるため
 */
export const IMAGE_BYTES = 1_500_000;

/** 作品も写真も、ID は小文字の UUID */
const idOf = (what: string) => photoIdSchema.describe(`${what}の ID`);
// 要求のたびに作り直さないように、形は 1 回だけ作る
const LIST_INPUT = z.strictObject(
  {
    name: z.string().max(100).optional().describe('名前の一部'),
    status: statusSchema
      .optional()
      .describe('waiting: 編み図案待ち、reviewing: 確認中、confirmed: 確定'),
    offset: z.int().min(0).max(100_000).default(0).describe('前の nextOffset'),
  },
  STRICT,
);
const WORK_INPUT = z.strictObject({ id: idOf('作品') }, STRICT);
const PHOTO_INPUT = z.strictObject({ workId: idOf('作品'), photoId: idOf('写真') }, STRICT);

const annotations = { readOnlyHint: true, openWorldHint: false };

const TOO_MANY_LISTS = problem(
  '続けて一覧を読みすぎています。1 分ほど待ってから、もう一度読んでください。',
);
const TOO_LARGE = problem('大きすぎて画像では返せません。get_work の url から読んでください。');

async function withUrls(work: Work, { signing, now }: ToolContext) {
  const withUrl = async (photo: Photo) => ({
    ...photo,
    url: await signPhotoUrl(signing, work.id, photo.id, now()),
  });
  return { ...work, photos: await Promise.all(work.photos.map(withUrl)) };
}

const READERS: Tool[] = [
  defineTool(
    'list_works',
    {
      title: '作品の一覧',
      description: `見える作品を、新しく直した順に ${String(PAGE)} 個まで返す。続きがあれば nextOffset が入る。1 分に 10 回まで。`,
      inputSchema: LIST_INPUT,
      annotations,
    },
    async ({ offset, ...filter }, { works, canList }) => {
      if (!(await canList())) return TOO_MANY_LISTS;
      const found = await works.list({ ...filter, offset, limit: PAGE + 1 });
      const nextOffset = found.length > PAGE ? offset + PAGE : null;
      return json({ works: found.slice(0, PAGE), nextOffset });
    },
  ),

  defineTool(
    'get_work',
    {
      title: '作品の詳細',
      description:
        '作品の寸法・糸・ゲージ・メモと、写真の一覧、編み図のいちばん新しい版の番号と日時を返す。写真の url は、15 分だけログインなしで読める。',
      inputSchema: WORK_INPUT,
      annotations,
    },
    async ({ id }, context) => {
      const work = await context.works.get(id);
      return work.ok ? json(await withUrls(work.value, context)) : NOT_FOUND;
    },
  ),

  defineTool(
    'get_photo',
    {
      title: '写真',
      description: '写真 1 枚を画像 (JPEG) で返す。url を開けないときに使う。',
      inputSchema: PHOTO_INPUT,
      annotations,
    },
    async ({ workId, photoId }, { photos }) => {
      const photo = await photos.body(workId, photoId);
      if (!photo) return NOT_FOUND;
      if (photo.size > IMAGE_BYTES) {
        await photo.body.cancel();
        return TOO_LARGE;
      }
      const data = new Uint8Array(await photo.arrayBuffer()).toBase64();
      return { content: [{ type: 'image', data, mimeType: 'image/jpeg' }] };
    },
  ),

  ...PATTERN_READERS,
];

const TOOLS: Record<Scope, Tool[]> = { read: READERS, write: [...READERS, ...PATTERN_WRITERS] };

/** その許可で見せるツール */
export const toolsFor = (scope: Scope): readonly Tool[] => TOOLS[scope];

/** 1 回の要求に答えるサーバー。見える作品は、`stores` を作った人がいま見える作品と同じ */
export function createServer(context: ToolContext): McpServer {
  const { version, scope } = context;
  const server = new McpServer(
    { name: 'amizu', version },
    { instructions: instructionsFor(scope === 'write') },
  );
  for (const tool of toolsFor(scope)) tool.register(server, context);
  return server;
}
