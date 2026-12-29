#!/usr/bin/env bash
# Worker をデプロイする。起動の CPU 時間の検査は、Cloudflare の側の混み具合で結果が変わるので、
# この理由で断られたときだけ、3 回までやり直す。ほかの失敗は、そのまま失敗にする
set -euo pipefail

log=$(mktemp)
trap 'rm "$log"' EXIT

for attempt in 1 2 3; do
  if npx --no-install wrangler deploy --config wrangler.deploy.json \
    --env "$DEPLOY_ENVIRONMENT" --var "APP_VERSION:$APP_VERSION" 2>&1 | tee "$log"; then
    exit 0
  fi
  grep -q 'Script startup exceeded CPU time limit' "$log" || exit 1
  echo "起動の CPU 時間の検査で断られました ($attempt 回目)"
done
exit 1
