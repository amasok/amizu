#!/usr/bin/env bash
# デプロイに要る 2 つのキーを受け取り、確かめてから登録する (macOS 用。docs/deploy.md)。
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

for command in gh jq curl osascript; do
  command -v "$command" > /dev/null || { echo "$command がありません" >&2; exit 1; }
done
gh auth status > /dev/null 2>&1 || { echo "先に gh auth login をしてください" >&2; exit 1; }

# 入れた文字が見えないダイアログ。取り消すと、ここで終わる
ask() {
  osascript - "$1" << 'APPLESCRIPT' | tr -d '[:space:]'
on run argv
  activate
  return text returned of (display dialog (item 1 of argv) with title "amizu" default answer "" with hidden answer buttons {"やめる", "登録"} default button "登録" cancel button "やめる")
end run
APPLESCRIPT
}

# トークンはヘッダのファイルとして渡す。printf は bash の中で動くので、ps に出ない
cloudflare() {
  curl --silent --show-error --max-time 30 \
    --header @<(printf 'Authorization: Bearer %s\n' "$token") "$@"
}

succeeded() { jq --exit-status '.success == true' > /dev/null 2>&1; }

# 順に、Individual Workers Editor・D1 Write・Workers Routes Write
permissions=$(jq --null-input --raw-output '[
  { key: "7e79ec33834341f28dd431ab73884400", type: "edit" },
  { key: "09b2857d1c31407795e75e3fed8617a1", type: "edit" },
  { key: "28f4b596e7d643029c524985477ae49a", type: "edit" }
] | tojson | @uri')

echo "1/2 Cloudflare のトークン"
open "https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=$permissions&name=$worker"
note=
while true; do
  token=$(ask "${note}【1/2】開いた Cloudflare の画面で、次の 3 つになっているか見てから作り、出てきたトークンを貼り付けてください。

・Worker は「${worker}」だけ: Individual Workers の Editor
・アカウント全体: D1 の Edit
・ドメインは「${zone}」だけ: Workers Routes の Edit")
  if [[ -n $token ]] \
    && cloudflare "$api/workers/scripts/$worker/secrets" | succeeded \
    && cloudflare "$api/d1/database?per_page=1" | succeeded; then
    break
  fi
  note="このトークンでは $worker か D1 を使えませんでした。権限と、貼り付けた値を見直してください。

"
done
printf %s "$token" | gh secret set CLOUDFLARE_API_TOKEN --env "$environment"

echo "2/2 Resend のキー"
open https://resend.com/api-keys
note=
while true; do
  key=$(ask "${note}【2/2】開いた Resend の画面で「Create API Key」を押し、次のように作って、出てきたキーを貼り付けてください。

・Name: $worker
・Permission: Sending access
・Domain: $mail_domain")
  [[ $key =~ ^re_[A-Za-z0-9_]+$ ]] && break
  note="Resend のキーは re_ で始まります。貼り付けた値を見直してください。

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

echo "2 つとも登録しました (${environment})"
