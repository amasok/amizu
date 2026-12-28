// MCP から、部品の向き (`top`・`attach`) に変な値を入れる
import type { Work } from '@amizu/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { bear } from './support/agent.ts';
import { call, type Connected, connect, tokenOf } from './support/mcp.ts';
import { type Person, Server } from './support/server.ts';

const A = 'a@example.com';
let server: Server;
let a: Person;
let work: Work;
let client: Connected;

const edit = (base: number, changes: unknown) =>
  call(client, 'edit_pattern', { workId: work.id, base, reason: '直した', changes });
const get = () => call(client, 'get_pattern', { workId: work.id });

beforeEach(async () => {
  server = new Server();
  a = server.person(A);
  work = await a.create();
  client = await connect(server, (await tokenOf(server, A, 'write')).secret);
  await edit(0, [{ action: 'set_pattern', pattern: bear }]);
});

describe('部品の向き', () => {
  const [at] = bear.parts.find(({ id }) => id === 'ear')?.placements ?? [];
  const placing = (attach: unknown) => ({ placements: [{ ...at, attach }] });

  it.each([
    ['top が null', { top: null }],
    ['top が長い文字列', { top: 'start'.repeat(100) }],
    ['top が配列', { top: ['start'] }],
    ['attach が null', placing(null)],
    ['attach がオブジェクト', placing({ end: 'start' })],
    ['attach が大文字', placing('Start')],
  ])('%s なら保存せず、入力の文字列を返さない', async (_name, set) => {
    const before = await get();
    const result = await edit(1, [{ action: 'update_part', part: 'ear', set }]);
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result).length).toBeLessThan(2_000);
    expect(await get()).toEqual(before);
  });
});
