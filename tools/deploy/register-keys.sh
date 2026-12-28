#!/usr/bin/env bash
# デプロイに要る Cloudflare のトークンを作り、Resend のキーを受け取って、両方を登録する
# (macOS 用。docs/deploy.md)。
#   CLOUDFLARE_ACCOUNT_ID=<アカウント ID> tools/deploy/register-keys.sh development
# キーは画面にもファイルにも出さず、コマンドの引数にも渡さない (ps に出るため)
set -euo pipefail

environment=${1:-}
case "$environment" in
  development) worker=amizu-dev ;;
  production) worker=amizu ;;
  *)
    echo "使い方: CLOUDFLARE_ACCOUNT_ID=... $0 development|production" >&2
    exit 1
    ;;
esac
: "${CLOUDFLARE_ACCOUNT_ID:?アカウント ID を入れてください}"
zone=kounoco.net
mail_domain=mail.kounoco.net
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID"
cd "$(dirname "$0")/../.."

for command in gh jq curl npx osascript pbpaste pbcopy; do
  command -v "$command" > /dev/null || { echo "$command がありません" >&2; exit 1; }
done
gh auth status > /dev/null 2>&1 || { echo "先に gh auth login をしてください" >&2; exit 1; }

# コピーした値を読む。ポップアップの入力欄には貼り付けが効かないことがあるので、使わない。
# 取り消すと、ここで終わる
ask() {
  osascript - "$1" << 'APPLESCRIPT' > /dev/null || return 1
on run argv
  activate
  display dialog (item 1 of argv) with title "amizu" buttons {"やめる", "コピーした"} default button "コピーした" cancel button "やめる"
end run
APPLESCRIPT
  pbpaste | tr -d '[:space:]'
}

# トークンはヘッダのファイルとして渡す。printf は bash の中で動くので、ps に出ない
cloudflare() {
  curl --silent --show-error --max-time 30 \
    --header @<(printf 'Authorization: Bearer %s\n' "$token") "$@"
}

succeeded() { jq --exit-status '.success == true' > /dev/null 2>&1; }

echo "1/2 Cloudflare のトークン (ブラウザが開いたら、許可してください)"
# 普段のログインと混ぜない。要る権限だけを求め、終わったら消す
profile=amizu-deploy-keys
cf() { npm_config_loglevel=error npx --yes cf@1.4.0 "$@"; }
error_file=$(mktemp)
trap 'cf auth delete "$profile" < /dev/null > /dev/null 2>&1 || true; rm "$error_file"' EXIT
cf auth create "$profile" --no-device --scopes account:read zone:read account_api_tokens:create \
  d1:write d1.write workers:write workers_scripts:write workers-scripts.write \
  workers_routes:write workers-routes.write

# API の封筒 (result) が付いていても、いなくても読む
worker_id=$(cf workers get "$worker" --profile "$profile" \
  | jq --exit-status --raw-output '(.result? // .) | .id')
zone_id=$(cf zones list --name "$zone" --profile "$profile" \
  | jq --exit-status --raw-output 'if type == "array" then . else .result end | .[0].id')

# トークンの中身。$1 は Worker の範囲 (one か all)、$2 はドメインの書き方 (flat か nested)
token_body() {
  jq --null-input --arg name "$worker" --arg worker "$worker_id" --arg zone "$zone_id" \
    --arg scope "$1" --arg style "$2" \
    --arg account "com.cloudflare.api.account.$CLOUDFLARE_ACCOUNT_ID" '
    def allow($group; $resources):
      { effect: "allow", permission_groups: [{ id: $group }], resources: $resources };
    { "com.cloudflare.api.account.zone.\($zone)": "*" } as $domain
    | { name: $name, policies: [
      # Individual Workers Editor か、Workers Scripts Write
      if $scope == "one" then
        allow("7e79ec33834341f28dd431ab73884400";
          { ($account): { "com.cloudflare.edge.worker.script.\($worker)": "*" } })
      else allow("e086da7e2179491d91ee5f35b3ca210a"; { ($account): "*" }) end,
      # D1 Write
      allow("09b2857d1c31407795e75e3fed8617a1"; { ($account): "*" }),
      # Workers Routes Write
      allow("28f4b596e7d643029c524985477ae49a";
        if $style == "flat" then $domain else { ($account): $domain } end)
    ] }'
}

# 断られた書き方では何も作られないので、順に試す。エラーは最後にまとめて出す
errors=
create_token() {
  local style output
  for style in flat nested; do
    if output=$(cf accounts tokens create --profile "$profile" --body "$(token_body "$1" "$style")" \
      2> "$error_file") \
      && token=$(jq --exit-status --raw-output '(.result? // .) | .value' <<< "$output"); then
      return 0
    fi
    errors+="[$1 $style] $(grep -E '│|"error"' "$error_file" | grep -v 'cf ·' || true)
"
  done
  return 1
}

if ! create_token one; then
  # CLI のログインは、Worker ごとの権限に対応していないことがある
  osascript - "$worker" << 'APPLESCRIPT' > /dev/null || exit 1
on run argv
  activate
  display dialog "CLI からは、トークンの Worker を「" & (item 1 of argv) & "」だけに絞れませんでした。

このアカウントの、すべての Worker に書ける権限で作りますか?" with title "amizu" buttons {"やめる", "この権限で作る"} default button "やめる" cancel button "やめる"
end run
APPLESCRIPT
  if ! create_token all; then
    echo "トークンを作れませんでした" >&2
    printf %s "$errors" >&2
    exit 1
  fi
fi

# 作ったばかりのトークンは、使えるまで少しかかることがある
ready=
for _ in {1..10}; do
  if cloudflare "$api/workers/scripts/$worker/secrets" | succeeded \
    && cloudflare "$api/d1/database?per_page=1" | succeeded; then
    ready=1
    break
  fi
  sleep 3
done
if [[ -z $ready ]]; then
  echo "作ったトークンで $worker か D1 を使えません。Cloudflare の画面で、トークン $worker を消してください" >&2
  exit 1
fi

echo "2/2 Resend のキー"
open https://resend.com/api-keys
note=
while true; do
  key=$(ask "${note}開いた Resend の画面で「Create API Key」を押し、次のように作って、出てきたキーをコピーしてから「コピーした」を押してください。

・Name: $worker
・Permission: Sending access
・Domain: $mail_domain")
  [[ $key =~ ^re_[A-Za-z0-9_]+$ ]] && break
  note="コピーされているのは Resend のキー (re_ で始まる) ではないようです。もう一度コピーしてください。

"
done

if ! printf %s "$key" \
  | jq --raw-input --slurp '{ name: "RESEND_API_KEY", text: ., type: "secret_text" }' \
  | cloudflare --request PUT --header 'Content-Type: application/json' --data-binary @- \
    "$api/workers/scripts/$worker/secrets" \
  | succeeded; then
  echo "Resend のキーを $worker に登録できませんでした" >&2
  exit 1
fi

printf %s "$token" | gh secret set CLOUDFLARE_API_TOKEN --env "$environment"

# キーをクリップボードに残さない。失敗したときは、やり直せるように残す
pbcopy < /dev/null
echo "2 つとも登録しました (${environment})"
