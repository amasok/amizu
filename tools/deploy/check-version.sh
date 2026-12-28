#!/usr/bin/env bash
# 出した版が、出した先のドメインで動き始めるまで待つ
set -euo pipefail

for _ in {1..30}; do
  health=$(curl --silent --fail --max-time 10 "https://$DEPLOY_HOST/api/health" || true)
  if jq --exit-status '.version == env.APP_VERSION and .environment == env.DEPLOY_ENVIRONMENT' \
    <<< "$health" > /dev/null 2>&1; then
    exit 0
  fi
  sleep 10
done
echo "::error::出した版が $DEPLOY_HOST で動いていません"
exit 1
