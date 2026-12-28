#!/usr/bin/env bash
# 架空の D1 の ID で、2 つの環境の設定を確かめる。どこにもつながない。先に npm run build が要る
set -euo pipefail
cd "$(dirname "$0")/../../apps/worker"

for environment in development production; do
  DEPLOY_ENVIRONMENT=$environment D1_DATABASE_ID=00000000-0000-4000-8000-000000000000 \
    node ../../tools/deploy/write-config.ts
  npx --no-install wrangler deploy --dry-run --config wrangler.deploy.json \
    --env "$environment" --var APP_VERSION:dry-run
done
