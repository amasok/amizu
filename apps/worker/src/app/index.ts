import { warmUpRequest } from '../mcp/warm-up.ts';
import { createApp } from './create-app.ts';

const app = createApp();
// 起動するときに 1 回だけ動かす
await warmUpRequest(app);

export default app satisfies ExportedHandler<Env>;
