import { warmUpRequest } from '../mcp/warm-up.ts';
import { createApp } from './create-app.ts';

const app = createApp();
// 起動するときに 1 回だけ動かす
if ((await warmUpRequest(app)) !== 202) {
  // 遅くなるだけで、動きは変わらないので、起動は続ける
  // eslint-disable-next-line no-console -- 決まった文だけを出す
  console.error('warm_up_failed');
}

export default app satisfies ExportedHandler<Env>;
