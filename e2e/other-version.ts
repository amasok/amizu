import { createServer, request, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Answer = { status?: number; type: string; body: string } | null;

/**
 * 画面のファイルだけを差し替えて配る入口。ほかは、そのまま Worker に渡す。
 * Service Worker の読み込みは page.route で差し替えられないので、サーバーの側で替える
 */
export async function serveOther(target: string, answer: (path: string) => Answer) {
  const { hostname, port } = new URL(target);
  const failed = (response: ServerResponse) => () => response.destroy();
  const server = createServer((incoming, response) => {
    const replaced = answer((incoming.url ?? '').split('?')[0] ?? '');
    if (replaced) {
      response.writeHead(replaced.status ?? 200, { 'Content-Type': replaced.type });
      response.end(replaced.body);
      return;
    }
    const { url, method, headers } = incoming;
    const outgoing = request({ hostname, port, path: url, method, headers }, (received) => {
      response.writeHead(received.statusCode ?? 502, received.headers);
      received.pipe(response);
    });
    outgoing.on('error', failed(response));
    incoming.pipe(outgoing);
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  return {
    url: `http://localhost:${String((server.address() as AddressInfo).port)}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
