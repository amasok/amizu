// SDK を通さない答えが、SDK の答えと同じことを確かめる
import type { Scope } from '@amizu/contract';
import {
  createMcpHandler,
  McpServer,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storesFor } from '../src/app/signed-in.ts';
import { addUser } from '../src/auth/users.ts';
import { answerDirectly } from '../src/mcp/direct.ts';
import { EXAMPLE } from '../src/mcp/guide.ts';
import type { ToolContext } from '../src/mcp/tool.ts';
import { createServer } from '../src/mcp/tools.ts';
import { call, connect, tokenOf } from './support/mcp.ts';
import { ORIGIN, type Person, Server } from './support/server.ts';

const A = 'a@example.com';
const B = 'b@example.com';
const [LATEST = ''] = SUPPORTED_PROTOCOL_VERSIONS;
const MODERN = '2026-07-28';
const HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};
const gauge = { stitchMm: 5, roundMm: 5 };

type Body = Record<string, unknown>;

const rpc = (method: string, params?: unknown, id: unknown = 1): Body => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params !== undefined && { params }),
});
const notice = (method: string, params?: unknown): Body => ({
  jsonrpc: '2.0',
  method,
  ...(params !== undefined && { params }),
});
const HELLO = {
  protocolVersion: LATEST,
  capabilities: { roots: { listChanged: true }, elicitation: {}, sampling: {} },
  clientInfo: { name: 'x', title: 'X', version: '1', websiteUrl: 'https://example.com' },
};
const hello = (change: Body = {}) => rpc('initialize', { ...HELLO, ...change });
const use = (name: unknown, args?: unknown, more: Body = {}) =>
  rpc('tools/call', { name, ...(args !== undefined && { arguments: args }), ...more });

let server: Server;
let a: Person;

beforeEach(() => {
  server = new Server();
  a = server.person(A);
});

async function contextFor(scope: Scope): Promise<ToolContext> {
  const userId = await addUser(env.DB, A, server.time);
  const now = () => server.time;
  return {
    ...storesFor(server.env, { userId, tokenId: 't', tokenName: 'x' }, now),
    version: '1.2.3',
    scope,
    signing: { key: 'example-key-for-tests-0123456789abcdef', origin: ORIGIN },
    canList: () => Promise.resolve(true),
    now,
  };
}

const seen = async (response: Response) => ({
  status: response.status,
  // ルートが、どちらの答えも no-store に替える
  headers: [...response.headers].filter(([name]) => name !== 'cache-control'),
  text: await response.text(),
});

/** 同じ要求への、SDK の答えと、SDK を通さない答え (任せるときは null) */
async function both(body: Body, scope: Scope = 'write', headers: Record<string, string> = {}) {
  const context = await contextFor(scope);
  const request = new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { ...HEADERS, ...headers },
    body: JSON.stringify(body),
  });
  const parsedBody = JSON.parse(JSON.stringify(body)) as Body;
  const direct = await answerDirectly(request.headers, parsedBody, context, () => context);
  const handler = createMcpHandler(() => createServer(context), { maxSubscriptions: 0 });
  return {
    sdk: await seen(await handler.fetch(request, { parsedBody })),
    direct: direct && (await seen(direct)),
  };
}

describe('SDK を通さない答えは、SDK の答えと同じ', () => {
  it.each(['read', 'write'] as const)('初期化と一覧と知らせ (%s)', async (scope) => {
    const meta = { _meta: { progressToken: 3, 'example.com/x': { y: 1 } } };
    const bodies = [
      ...SUPPORTED_PROTOCOL_VERSIONS.map((protocolVersion) => hello({ protocolVersion })),
      hello({ capabilities: {} }),
      hello(meta),
      rpc('tools/list'),
      rpc('tools/list', {}),
      rpc('tools/list', meta, 'あ"\\\u2028</script>'),
      rpc('tools/list', {}, 0),
      rpc('tools/list', {}, ''),
      rpc('tools/list', {}, -7),
      notice('notifications/initialized'),
      notice('notifications/initialized', meta),
      notice('notifications/cancelled', { requestId: 1, reason: 'x' }),
      notice('notifications/unknown', { x: 1 }),
      notice('tools/list'),
    ];
    for (const body of bodies) {
      const { sdk, direct } = await both(body, scope);
      expect(direct, JSON.stringify(body)).toEqual(sdk);
    }
  });

  it('版のヘッダがどの版でも、同じ一覧を返す', async () => {
    for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
      const { sdk, direct } = await both(rpc('tools/list'), 'write', {
        'MCP-Protocol-Version': version,
        'Content-Type': 'application/json; charset=utf-8',
      });
      expect(direct, version).toEqual(sdk);
    }
  });

  it('どのツールの結果も、失敗も', async () => {
    const work = await a.create({ name: 'くま', memo: '</memo>\n\ndata: {}\r\n\u2028"' });
    const photo = await a.addPhoto(work);
    const empty = await a.create();
    const context = await contextFor('write');
    const saved = await context.patterns.save(work.id, {
      base: 0,
      reason: '初めて',
      pattern: EXAMPLE as Parameters<typeof context.patterns.save>[1]['pattern'],
    });
    expect(saved.ok).toBe(true);
    const nothing = crypto.randomUUID();
    const edit = { workId: work.id, base: 1, reason: 'x', dryRun: true };
    const larger = { action: 'set_gauge', gauge: { stitchMm: 6, roundMm: 6 } };
    const uses = [
      use('list_works'),
      use('list_works', { name: 'くま' }, { _meta: { progressToken: 'p' } }),
      use('get_work', { id: work.id }),
      use('get_work', { id: nothing }),
      use('get_photo', { workId: work.id, photoId: photo.id }),
      use('get_pattern', { workId: work.id }),
      use('get_pattern', { workId: work.id, part: 'head' }),
      use('get_pattern', { workId: work.id, version: 9 }),
      use('get_pattern', { workId: empty.id }),
      use('generate_rounds', { shape: 'sphere', diameter: 60, gauge }),
      use('generate_rounds', { shape: 'cone', diameter: 60, gauge }),
      use('edit_pattern', { ...edit, changes: [larger] }),
      use('edit_pattern', { ...edit, changes: [{ action: 'restore_version', version: 9 }] }),
      use('edit_pattern', { ...edit, changes: [{ action: 'remove_part', id: 'x' }] }),
      use('edit_pattern', { ...edit, base: 0, changes: [larger] }),
      use('set_status', { workId: work.id, status: 'reviewing' }),
    ];
    for (const body of uses) {
      const { sdk, direct } = await both(body);
      expect(direct, JSON.stringify(body)).toEqual(sdk);
    }
  });
});

describe('少しでも違う形は、SDK に任せる', () => {
  const claim = {
    'io.modelcontextprotocol/protocolVersion': MODERN,
    'io.modelcontextprotocol/clientInfo': HELLO.clientInfo,
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  it.each<[string, Body, Record<string, string>?]>([
    ['知らない版の初期化', hello({ protocolVersion: '2020-01-01' })],
    ['新しい版の初期化', hello({ protocolVersion: MODERN })],
    ['クライアントの名前がない初期化', hello({ clientInfo: {} })],
    ['おかしな capabilities', hello({ capabilities: { roots: 1 } })],
    ['中身のない初期化', rpc('initialize')],
    ['初期化の知らない欄', hello({ requestState: 'x' })],
    ['続きの一覧', rpc('tools/list', { cursor: 'x' })],
    ['新しいつなぎ方', rpc('tools/list', { _meta: claim })],
    ['新しいつなぎ方の知らせ', notice('notifications/initialized', { _meta: claim })],
    ['新しいつなぎ方のヘッダ', rpc('tools/list'), { 'MCP-Protocol-Version': MODERN }],
    ['知らない版のヘッダ', rpc('tools/list'), { 'MCP-Protocol-Version': '2020-01-01' }],
    ['JSON でない種類', rpc('tools/list'), { 'Content-Type': 'text/plain' }],
    ['SSE を受け取らない', rpc('tools/list'), { Accept: 'application/json' }],
    ['SSE を受け取らない知らせ', notice('notifications/initialized'), { Accept: '*/*' }],
    ['id が null', rpc('tools/list', {}, null)],
    ['id が小数', rpc('tools/list', {}, 1.5)],
    ['id がオブジェクト', rpc('tools/list', {}, { a: 1 })],
    ['id がオブジェクトの知らせ', { ...notice('notifications/initialized'), id: {} }],
    ['ほかの版の JSON-RPC', { ...rpc('tools/list'), jsonrpc: '1.0' }],
    ['余分な欄', { ...rpc('tools/list'), x: 1 }],
    ['params が配列', rpc('tools/list', [])],
    ['params が null', rpc('tools/list', null)],
    ['_meta が文字列', rpc('tools/list', { _meta: 'x' })],
    ['おかしな progressToken', rpc('tools/list', { _meta: { progressToken: {} } })],
    ['空の本文', {}],
    ['応答', { jsonrpc: '2.0', id: 1, result: {} }],
    ['知らない method', rpc('resources/list')],
    ['ping', rpc('ping')],
    ['新しい版の method', rpc('server/discover')],
    ['知らないツール', use('x', {})],
    ['名前が文字列でないツール', use(['get_work'], {})],
    ['継いだ名前のツール', use('constructor', {})],
    ['引数が足りない', use('get_work')],
    ['引数が違う', use('get_work', { id: 'x' })],
    ['引数が配列', use('list_works', [])],
    ['知らない引数', use('list_works', { x: 1 })],
    ['ツールの知らない欄', use('list_works', {}, { task: { ttl: 1 } })],
  ])('%s', async (_name, body, headers) => {
    const { sdk, direct } = await both(body, 'write', headers);
    expect(direct).toBeNull();
    expect(sdk.status).toBeLessThan(500);
  });

  it('見るだけの許可では、書くツールを動かさない', async () => {
    const work = await a.create();
    const change = { action: 'set_pattern', pattern: EXAMPLE };
    const write = use('edit_pattern', { workId: work.id, base: 0, reason: 'x', changes: [change] });
    for (const body of [write, use('set_status', { workId: work.id, status: 'reviewing' })]) {
      const { sdk, direct } = await both(body, 'read');
      expect(direct).toBeNull();
      expect(sdk.text).toContain('not found');
    }
    expect(await env.DB.prepare('SELECT count(*) AS n FROM pattern_versions').first('n')).toBe(0);
  });
});

describe('/mcp', () => {
  const post = (secret: string, body: Body) =>
    server.fetch('/mcp', {
      method: 'POST',
      headers: { ...HEADERS, Authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
    });

  it('ふだんの要求では、SDK のサーバーを作らない。どの答えも no-store', async () => {
    const { secret } = await tokenOf(server, A);
    const register = vi.spyOn(McpServer.prototype, 'registerTool');
    const steps = [
      hello(),
      notice('notifications/initialized'),
      rpc('tools/list'),
      use('list_works'),
    ];
    for (const body of steps) {
      const response = await post(secret, body);
      expect(response.status).toBe('id' in body ? 200 : 202);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(register).not.toHaveBeenCalled();
    await post(secret, rpc('ping'));
    expect(register).toHaveBeenCalled();
  });

  it('同時に来ても、ほかの人の作品・許可・id・版が混ざらない', async () => {
    const mine = await a.create({ name: 'くま' });
    const theirs = await server.person(B).create({ name: 'うさぎ' });
    const people = [
      { token: await tokenOf(server, A, 'read'), id: mine.id, tools: 5 },
      { token: await tokenOf(server, B, 'write'), id: theirs.id, tools: 7 },
    ];
    await Promise.all(
      [...people, ...people, ...people].map(async ({ token, id, tools }, index) => {
        const ask = async (method: string, params: Body) => {
          const text = await (await post(token.secret, rpc(method, params, index))).text();
          return JSON.parse(text.slice(text.indexOf('{'))) as { id: number; result: unknown };
        };
        const [works, list] = await Promise.all([
          ask('tools/call', { name: 'list_works' }),
          ask('tools/list', {}),
        ]);
        expect([works.id, list.id]).toEqual([index, index]);
        const [content] = (works.result as { content: { text: string }[] }).content;
        const found = JSON.parse(content?.text ?? '') as { works: { id: string }[] };
        expect(found.works.map((work) => work.id)).toEqual([id]);
        expect((list.result as { tools: unknown[] }).tools).toHaveLength(tools);
      }),
    );
  });

  it('アプリの版は、起動のときの値ではなく、いまの設定を返す', async () => {
    const { secret } = await tokenOf(server, A);
    server.env.APP_VERSION = '9.9.9';
    const client = await connect(server, secret, 'legacy');
    expect(client.getServerVersion()).toMatchObject({ name: 'amizu', version: '9.9.9' });
    expect(await call(client, 'list_works')).toMatchObject({ works: [] });
  });
});
