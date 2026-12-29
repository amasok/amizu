import type { createApp } from '../app/create-app.ts';

/** `/mcp` の入口が使うものだけの、にせの環境。どのトークンも、架空の人のものとして通す */
function fakeEnv(): Env {
  const email = 'warm-up@example.com';
  // tokens/store.ts の ownerOf の欄の順。最後は使った日で、きょうなら書き込みをしない
  const row = ['', '', 'read', '', email, Date.now()];
  const statement = { bind: () => statement, raw: () => Promise.resolve([row]) };
  const limiter = { limit: () => Promise.resolve({ success: true }) };
  return {
    ALLOWED_EMAILS: email,
    DB: { prepare: () => statement },
    MCP_CLIENT_LIMITER: limiter,
    MCP_TOKEN_LIMITER: limiter,
  } as unknown as Env;
}

/**
 * エージェントの知らせ (本文のない 202) を 1 回、入口から通し、V8 にコードを読み込ませておく。エージェントは
 * ツールを 1 回呼ぶたびに 3 つの要求を送り、どれもが起動した直後の環境に届きうるため。
 * 起動の間は、乱数・通信・本文の読み書きができない。本文は文字列で渡し、本文のある答えは通さない。
 * にせの環境は、この 1 回だけに渡す
 * @returns 答えの status。202 でなければ、途中で断られていて、残りのコードは読み込まれていない
 */
export async function warmUpRequest(app: ReturnType<typeof createApp>): Promise<number> {
  const request = new Request('https://warm-up.example.com/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer amizu_${'0'.repeat(43)}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
  });
  const body = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });
  Object.defineProperty(request, 'text', { value: () => Promise.resolve(body) });
  const { status } = await app.fetch(request, fakeEnv());
  return status;
}
