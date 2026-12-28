import type { Scope } from '@amizu/contract';
import {
  type CallToolResult,
  isInitializeRequest,
  isJsonContentType,
  type JSONRPCMessage,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import { warmUpTokens } from '../tokens/store.ts';
import { warmUp } from './pattern-tools.ts';
import type { ToolContext } from './tool.ts';
import { createServer, toolsFor } from './tools.ts';

/** SDK が返す決まった結果。人にもトークンにもよらず、許可だけで決まるので、使い回してよい */
interface Fixed {
  initialize: { serverInfo: object };
  /** 文字にした `tools/list` の結果 */
  list: string;
}

type Body = Record<string, unknown>;

/**
 * エージェントがふだん送る、2025-11-25 までのつなぎ方の要求に、SDK を通さずに答える。
 * エージェントはツールを 1 回呼ぶたびに初期化からやり直すので、そのたびに SDK のサーバーを作ると、
 * Workers の Free プランの CPU 時間 (1 回 10 ms) を超えるため。
 *
 * 答えるのは、SDK が受け付けると分かっている形だけ。少しでも違えば null を返し、SDK に任せる。
 * 断り方や、新しいつなぎ方 (2026-07-28) を、ここに書き写さないため。
 * トークンの確かめと回数の上限は、呼ぶ前に済ませておく
 */
export async function answerDirectly(
  headers: Headers,
  body: Body,
  { scope, version }: { scope: Scope; version: string },
  contextOf: () => ToolContext,
): Promise<Response | null> {
  if (!isPlain(headers, body)) return null;
  const { id, method } = body;
  const params = (body.params ?? {}) as Body;

  if (!('id' in body)) return new Response(null, { status: 202 });
  if (!isId(id)) return null;
  switch (method) {
    case 'initialize': {
      const { protocolVersion } = params;
      if (
        !hasOnly(params, ['protocolVersion', 'capabilities', 'clientInfo', '_meta']) ||
        !isSupported(protocolVersion) ||
        !isInitializeRequest(body)
      ) {
        return null;
      }
      const { initialize } = FIXED[scope];
      const serverInfo = { ...initialize.serverInfo, version };
      return reply(id, JSON.stringify({ ...initialize, protocolVersion, serverInfo }));
    }
    case 'tools/list':
      return hasOnly(params, ['_meta']) ? reply(id, FIXED[scope].list) : null;
    case 'tools/call': {
      const { name, arguments: args = {} } = params;
      if (!hasOnly(params, ['name', 'arguments', '_meta']) || !isObject(args)) return null;
      const tool = toolsFor(scope).find((known) => known.name === name);
      const result: CallToolResult | null | undefined = await tool?.call(args, contextOf());
      return result ? reply(id, JSON.stringify(result)) : null;
    }
    default:
      return null;
  }
}

/** SDK が前のつなぎ方と見分け、断らずに受け取る要求か */
function isPlain(headers: Headers, body: Body): boolean {
  const accept = headers.get('Accept') ?? '';
  const version = headers.get('MCP-Protocol-Version');
  const { jsonrpc, method, params } = body;
  return (
    isJsonContentType(headers.get('Content-Type')) &&
    accept.includes('application/json') &&
    accept.includes('text/event-stream') &&
    (version === null || isSupported(version)) &&
    hasOnly(body, ['jsonrpc', 'id', 'method', 'params']) &&
    jsonrpc === '2.0' &&
    typeof method === 'string' &&
    (!('params' in body) || (isObject(params) && isPlainMeta(params)))
  );
}

/** `_meta` に、つなぎ方を変える決まった名前がないか */
function isPlainMeta(params: Body): boolean {
  if (!('_meta' in params)) return true;
  const { _meta: meta } = params;
  if (!isObject(meta)) return false;
  return (
    !Object.keys(meta).some((key) => key.startsWith('io.modelcontextprotocol/')) &&
    (!('progressToken' in meta) || isId(meta.progressToken))
  );
}

const isObject = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string | number =>
  typeof value === 'string' || Number.isSafeInteger(value);
const isSupported = (version: unknown) =>
  typeof version === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(version);
const hasOnly = (value: Body, known: readonly string[]) =>
  Object.keys(value).every((key) => known.includes(key));

/** SDK と同じ書き方で返す。`result` は JSON の文字列 */
const reply = (id: string | number, result: string) =>
  new Response(
    `event: message\ndata: {"result":${result},"jsonrpc":"2.0","id":${JSON.stringify(id)}}\n\n`,
    {
      headers: {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    },
  );

/**
 * 決まった結果を SDK に作らせる。合わせて、間違えた呼び出しも通し、コードを読み込ませておく (わけは warmUp に書いた)。
 * 起動の間は乱数を使えないので、HTTP を受ける層は通さない。作品の ID を間違えて呼ぶので、作品や鍵は使わない
 */
async function fixedFor(scope: Scope): Promise<Fixed> {
  const server = createServer({ scope, version: '' } as ToolContext);
  let answered: (message: JSONRPCMessage) => void = () => undefined;
  const transport: Parameters<typeof server.connect>[0] = {
    start: () => Promise.resolve(),
    close: () => Promise.resolve(),
    send: (message) => {
      answered(message);
      return Promise.resolve();
    },
  };
  await server.connect(transport);
  const ask = async (method: string, params: Body) => {
    const answer = new Promise<JSONRPCMessage>((resolve) => (answered = resolve));
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, method, params });
    const message = await answer;
    if (!('result' in message)) throw new Error('mcp_not_ready');
    return message.result;
  };
  const [protocolVersion] = SUPPORTED_PROTOCOL_VERSIONS;
  const clientInfo = { name: 'warm-up', version: '' };
  const initialize = await ask('initialize', { protocolVersion, capabilities: {}, clientInfo });
  const list = JSON.stringify(await ask('tools/list', {}));
  await ask('tools/call', { name: 'get_work', arguments: { id: '' } });
  return { initialize: initialize as unknown as Fixed['initialize'], list };
}

// 起動するときに 1 回だけ動かす
warmUp();
warmUpTokens();
const FIXED: Record<Scope, Fixed> = {
  read: await fixedFor('read'),
  write: await fixedFor('write'),
};
