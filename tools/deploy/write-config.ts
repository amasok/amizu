// デプロイのときだけ、D1 の ID を入れた設定ファイル (wrangler.deploy.json) を作る。コミットしない
import { readFileSync, writeFileSync } from 'node:fs';
import { withDatabaseId } from './config.ts';

const worker = new URL('../../apps/worker/', import.meta.url);
const config = withDatabaseId(
  readFileSync(new URL('wrangler.jsonc', worker), 'utf8'),
  process.env.DEPLOY_ENVIRONMENT,
  process.env.D1_DATABASE_ID,
);
writeFileSync(new URL('wrangler.deploy.json', worker), JSON.stringify(config));
