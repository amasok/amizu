// 起動するときに、エージェントの要求を 1 回通しておくところ
import { env } from 'cloudflare:workers';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app/create-app.ts';
import { warmUpRequest } from '../src/mcp/warm-up.ts';

it('トークンの確かめを通って、知らせへの答えまで進む。エラーは出さない', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  expect(await warmUpRequest(createApp())).toBe(202);
  expect(error).not.toHaveBeenCalled();
});

it('通した後も、同じトークンの本当の要求は断る', async () => {
  const app = createApp();
  await warmUpRequest(app);
  const request = new Request('https://amizu.example.com/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer amizu_${'0'.repeat(43)}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  expect((await app.fetch(request, env)).status).toBe(401);
});
