import { type Photo, photoIdSchema, type Scope, statusSchema, type Work } from '@amizu/contract';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Stores } from '../app/signed-in.ts';
import { signPhotoUrl } from '../photos/signed-url.ts';
import { instructionsFor } from './guide.ts';
import { registerPatternReaders, registerPatternWriters, warmUp } from './pattern-tools.ts';
import { json, NOT_FOUND, problem, safely, STRICT } from './results.ts';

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

export interface ToolContext extends Stores {
  version: string;
  /** トークンの許可。`write` でなければ、書くツールは一覧にも出さず、呼んでも「ない」になる */
  scope: Scope;
  /** 写真の URL を作るための鍵と、このサーバーの origin */
  signing: { key: string | undefined; origin: string };
  /** 一覧を読んでよいか。ほかのツールより多くの行を読むので、別に数える */
  canList: () => Promise<boolean>;
  now: () => number;
}

/** 1 回の要求に答えるサーバー。見える作品は、`stores` を作った人がいま見える作品と同じ */
export function createServer({
  works,
  photos,
  patterns,
  version,
  scope,
  signing,
  canList,
  now,
}: ToolContext): McpServer {
  const server = new McpServer(
    { name: 'amizu', version },
    { instructions: instructionsFor(scope === 'write') },
  );
  const annotations = { readOnlyHint: true, openWorldHint: false };

  const withUrl = async (workId: string, photo: Photo) => ({
    ...photo,
    url: await signPhotoUrl(signing, workId, photo.id, now()),
  });
  const withUrls = async (work: Work) => ({
    ...work,
    photos: await Promise.all(work.photos.map((photo) => withUrl(work.id, photo))),
  });

  server.registerTool(
    'list_works',
    {
      title: '作品の一覧',
      description: `見える作品を、新しく直した順に ${String(PAGE)} 個まで返す。続きがあれば nextOffset が入る。1 分に 10 回まで。`,
      inputSchema: LIST_INPUT,
      annotations,
    },
    ({ offset, ...filter }) =>
      safely(async () => {
        if (!(await canList())) return TOO_MANY_LISTS;
        const found = await works.list({ ...filter, offset, limit: PAGE + 1 });
        const nextOffset = found.length > PAGE ? offset + PAGE : null;
        return json({ works: found.slice(0, PAGE), nextOffset });
      }),
  );

  server.registerTool(
    'get_work',
    {
      title: '作品の詳細',
      description:
        '作品の寸法・糸・ゲージ・メモと、写真の一覧、編み図のいちばん新しい版の番号と日時を返す。写真の url は、15 分だけログインなしで読める。',
      inputSchema: WORK_INPUT,
      annotations,
    },
    ({ id }) =>
      safely(async () => {
        const work = await works.get(id);
        return work.ok ? json(await withUrls(work.value)) : NOT_FOUND;
      }),
  );

  server.registerTool(
    'get_photo',
    {
      title: '写真',
      description: '写真 1 枚を画像 (JPEG) で返す。url を開けないときに使う。',
      inputSchema: PHOTO_INPUT,
      annotations,
    },
    ({ workId, photoId }) =>
      safely(async () => {
        const photo = await photos.body(workId, photoId);
        if (!photo) return NOT_FOUND;
        if (photo.size > IMAGE_BYTES) {
          await photo.body.cancel();
          return TOO_LARGE;
        }
        const data = new Uint8Array(await photo.arrayBuffer()).toBase64();
        return { content: [{ type: 'image', data, mimeType: 'image/jpeg' }] };
      }),
  );

  registerPatternReaders(server, patterns);
  if (scope === 'write') registerPatternWriters(server, patterns);
  return server;
}

const TOO_MANY_LISTS = problem(
  '続けて一覧を読みすぎています。1 分ほど待ってから、もう一度読んでください。',
);
const TOO_LARGE = problem('大きすぎて画像では返せません。get_work の url から読んでください。');

/**
 * 初期化・ツールの一覧・呼び出しを 1 回ずつ SDK に通して、コードを読み込ませておく (わけは warmUp に書いた)。
 * 起動の間は乱数を使えないので、HTTP を受ける層は通さない。作品の ID を間違えて呼ぶので、作品や鍵は使わない
 */
async function warmUpServer(): Promise<void> {
  const server = createServer({ scope: 'write', version: '' } as ToolContext);
  let answered = () => {};
  const transport: Parameters<typeof server.connect>[0] = {
    start: () => Promise.resolve(),
    close: () => Promise.resolve(),
    send: () => {
      answered();
      return Promise.resolve();
    },
  };
  await server.connect(transport);
  const clientInfo = { name: 'warm-up', version: '' };
  const requests = [
    ['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo }],
    ['tools/list', {}],
    ['tools/call', { name: 'get_work', arguments: { id: '' } }],
  ] as const;
  for (const [id, [method, params]] of requests.entries()) {
    const answer = new Promise<void>((resolve) => (answered = resolve));
    transport.onmessage?.({ jsonrpc: '2.0', id, method, params });
    await answer;
  }
}

// 起動するときに 1 回だけ動かす
warmUp();
await warmUpServer();
