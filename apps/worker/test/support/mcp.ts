import type { Scope } from '@amizu/contract';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { env } from 'cloudflare:workers';
import { addUser } from '../../src/auth/users.ts';
import { createToken } from '../../src/tokens/store.ts';
import { ORIGIN, type Server } from './server.ts';

/** `email` の人の新しいトークン */
export async function tokenOf(
  server: Server,
  email: string,
  scope: Scope = 'read',
  name = 'ためし用',
) {
  const userId = await addUser(env.DB, email, server.time);
  const token = await createToken(env.DB, userId, { name, scope }, server.time);
  if (!token) throw new Error('トークンを作れない');
  return token;
}

/** @param mode `auto` は 2026-07-28 の、`legacy` はそれより前のつなぎ方 */
export async function connect(server: Server, secret: string, mode: 'auto' | 'legacy' = 'auto') {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: (input, init) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input);
      return server.fetch(pathname, init);
    },
    requestInit: { headers: { Authorization: `Bearer ${secret}` } },
  });
  await client.connect(transport);
  return client;
}
export type Connected = Awaited<ReturnType<typeof connect>>;

/** ツールの結果。1 つ目の中身と、失敗したか */
export async function call(client: Connected, name: string, args: Record<string, unknown> = {}) {
  const { content, isError = false } = await client.callTool({ name, arguments: args });
  const [first] = content;
  if (first?.type === 'text' && !isError) return JSON.parse(first.text) as unknown;
  return { isError, first };
}
export const MISSING = {
  isError: true,
  first: { type: 'text', text: '見つかりません。ID を確かめてください。' },
};
