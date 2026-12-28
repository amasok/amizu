# デプロイ

```
短いブランチ ─ PR ─▶ main ─ 自動 ─▶ 開発環境 (amizu-dev.kounoco.net)
                       │
                       └─ タグ vX.Y.Z ─ 承認 ─▶ 本番 (amizu.kounoco.net)
```

`.github/workflows/release.yml` が、CI → 画面の build → D1 のマイグレーション → デプロイ → `/api/health` で版の確かめ、の順に行う。どこかで失敗したら、その先に進まない。手元からはデプロイしない。

- 本番に出せるのは、`main` に入ったコミットに付けた `vX.Y.Z` のタグだけ
- リポジトリの変数 `DEPLOY_ENABLED` が `true` になるまでは、CI だけが動く
- 秘密の値は、GitHub の Environment と Worker だけに置く。画面の build には渡さない
- D1 の ID はコミットしない。デプロイのときに `tools/deploy/write-config.ts` が設定に足す
- 設定が 2 つの環境で混ざらないことと、知らない機能を足していないことは、`tools/deploy-config.test.ts` が確かめる

## 初めて公開するとき

macOS なら、4 のトークンと 3 の `RESEND_API_KEY` は、まとめて次で済む (3 のほかの値は先に置く)。手で行うのは、Resend のキーを作って貼り付けることと、ブラウザで Cloudflare への操作を許可することだけ。トークンは公式の `cf` で作る。

```sh
CLOUDFLARE_ACCOUNT_ID=<アカウント ID> tools/deploy/register-keys.sh development
```

上から順に行う。**Environment より先に `DEPLOY_ENABLED` を `true` にしない。** Environment がないと、GitHub が承認も制限もないものを自動で作るため。

`gh`・`jq`・`openssl` を使う。リポジトリの持ち主のアカウントで、リポジトリのルートで `npm ci` をしてから始める。

### 1. GitHub の守り

`main` に、PR と CI の `check` を必須にする。

```sh
gh api --method POST 'repos/{owner}/{repo}/rulesets' --input - <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": false,
        "required_status_checks": [{ "context": "check", "integration_id": 15368 }]
      }
    }
  ]
}
JSON
```

`v` で始まるタグを、管理者だけが作り・動かし・消せるようにする (`actor_id` の 5 は管理者の役割)。

```sh
gh api --method POST 'repos/{owner}/{repo}/rulesets' --input - <<'JSON'
{
  "name": "release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "rules": [{ "type": "creation" }, { "type": "update" }, { "type": "deletion" }],
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }]
}
JSON
```

開発環境は `main` だけ、本番は `v*` のタグだけから使えるようにする。本番には、自分の承認を必須にする。

```sh
gh api --method PUT 'repos/{owner}/{repo}/environments/development' --input - <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
gh api --method POST 'repos/{owner}/{repo}/environments/development/deployment-branch-policies' \
  -f name=main -f type=branch

jq -n --argjson id "$(gh api user --jq .id)" '{
  reviewers: [{ type: "User", id: $id }],
  prevent_self_review: false,
  can_admins_bypass: false,
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }
}' | gh api --method PUT 'repos/{owner}/{repo}/environments/production' --input -
gh api --method POST 'repos/{owner}/{repo}/environments/production/deployment-branch-policies' \
  -f name='v*' -f type=tag
```

確かめる。`development` に `branch_policy`、`production` に `false`・`required_reviewers`・`branch_policy` が出ればよい。`production` が `true` なら、Settings → Environments で「Allow administrators to bypass」を外す。

```sh
gh api 'repos/{owner}/{repo}/environments' --jq '.environments[] | [.name, .can_admins_bypass, .protection_rules[].type]'
for name in development production; do
  gh api "repos/{owner}/{repo}/environments/$name/deployment-branch-policies" \
    --jq '.branch_policies[] | [.type, .name]'
done
```

### 2. D1 と R2

先に Cloudflare の画面で確かめる。

- Workers が Free プランのままで、ほかのアプリと合わせた R2 の使用量が 9 GB より十分小さい (無料の枠は 10 GB。R2 だけは、超えると止まらずに請求される)
- Billing の Budget alert が、最小の額で付いている
- アカウント名にメールアドレスが入っていない。入っていれば変える (既定の名前には入る)。デプロイのログは公開され、名前は `***` にならないため
- `kounoco.net` の DNS に、`amizu` と `amizu-dev` のレコードがない。CI からのデプロイは、同じ名前のレコードがあると、聞かずに置き換える

```sh
cd apps/worker
npx wrangler login

npx wrangler d1 create amizu-dev --location apac --update-config=false
npx wrangler d1 create amizu --location apac --update-config=false
npx wrangler r2 bucket create amizu-photos-dev --location apac --update-config=false
npx wrangler r2 bucket create amizu-photos --location apac --update-config=false
```

バケットは作ったままにする。公開 (`r2.dev`・独自ドメイン)、通知、アクセスのログは足さない。

D1 の ID を、画面に出さずに GitHub に置く。

```sh
npx wrangler d1 info amizu-dev --json | jq -er .uuid | gh secret set D1_DATABASE_ID --env development
npx wrangler d1 info amizu --json | jq -er .uuid | gh secret set D1_DATABASE_ID --env production
```

### 3. Worker の秘密の値

開発環境と本番で、別の値にする。1 つでも足りないと、デプロイは失敗する。値をコマンドの引数やファイルに書かない。

| 名前 | 中身 |
|---|---|
| `LOGIN_KEY` | 番号とパスキーの確かめに使う鍵。32 文字以上 |
| `PHOTO_URL_KEY` | 写真の URL に署名する鍵。32 文字以上 |
| `ALLOWED_EMAILS` | 使える人のメールアドレス。コンマ区切り |
| `RESEND_API_KEY` | Resend の API キー |
| `MAIL_FROM` | 差出人。`amizu <login@…>` の形も使える |

鍵の 2 つは、作った値をそのまま渡すので画面に出ない。初めの 1 回で、中身が空の Worker ができる。まだどこにも公開されない。

```sh
for environment in development production; do
  for name in LOGIN_KEY PHOTO_URL_KEY; do
    openssl rand -base64 32 | npx wrangler secret put "$name" --env "$environment"
  done
done
```

控えは要らない。なくしたら作り直せばよく、使っている途中の番号と、写真の URL (15 分) が使えなくなるだけ。

Resend では、送るドメインを確かめ、環境ごとに API キーを作る。権限は Sending access だけにし、ドメインもそれだけに絞る。残りの 3 つは、値を聞かれてから貼り付ける。入れた値は画面に出ない。

```sh
for environment in development production; do
  for name in ALLOWED_EMAILS RESEND_API_KEY MAIL_FROM; do
    echo "$environment の $name"
    npx wrangler secret put "$name" --env "$environment"
  done
done
```

確かめる。どちらにも 5 つの名前が出ればよい (値は出ない)。

```sh
npx wrangler secret list --env development
npx wrangler secret list --env production
```

終わったら `npx wrangler logout` で、手元に残る広い権限を消す。

### 4. デプロイ用の API トークン

Cloudflare の [Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens) で、環境ごとに 1 つずつ作る。3 で Worker ができているので、その Worker だけに絞れる。

| 範囲 | 権限 | 使う所 |
|---|---|---|
| Specified Workers: `amizu-dev` (本番は `amizu`) | Individual Workers の Editor | デプロイ |
| Entire Account | D1 の Edit | マイグレーション |
| Specified Domains: `kounoco.net` | Workers Routes の Edit | 初めにドメインを付けるとき |

- R2 の権限は要らない。Worker にバケットをつなぐだけで、トークンからは読み書きしないため
- D1 の権限は、データベースごとに絞れない。開発環境のトークンでも本番の D1 に書けるので、どちらも同じように守る
- 独自ドメインは、Worker ごとの権限に対応していないとも書かれている。ドメインを付ける所で権限が足りずに失敗したら、Specified Workers の行を、Entire Account の Workers の Editor に替える

値を聞かれてから貼り付ける。アカウント ID は、Cloudflare の画面の Workers & Pages にある。

```sh
for environment in development production; do
  for name in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID; do
    echo "$environment の $name"
    gh secret set "$name" --env "$environment"
  done
done
gh secret list --env development
gh secret list --env production
```

どちらにも 3 つの名前が出ればよい。リポジトリ全体の秘密の値 (`--env` なし) には置かない。

### 5. 開発環境に出す

1 の `production` に `required_reviewers` があることを、もう一度確かめてから進める。

```sh
gh variable set DEPLOY_ENABLED --body true
gh run rerun "$(gh run list --workflow release.yml --branch main --limit 1 --json databaseId --jq '.[0].databaseId')"
gh run watch
```

`deploy` が飛ばされたままなら、次に `main` に入ったときに出る。

ログは公開される。初めの 1 回は、アカウントの名前・メールアドレスがなく、アカウント ID・D1 の ID が `***` になっていることを確かめる。失敗したときも見る。出ていたら `DEPLOY_ENABLED` を `false` にし、その実行を消す (`gh run delete`)。

### 6. 確かめる

```sh
curl -s https://amizu-dev.kounoco.net/api/health
curl -s -o /dev/null -w '%{http_code}\n' https://amizu-dev.kounoco.net/api/works    # 401
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://amizu-dev.kounoco.net/mcp  # 401
curl -sI http://amizu-dev.kounoco.net/ | head -3                                    # https への 301
```

- Worker の Settings → Domains & Routes に、決めたドメインだけがある。`workers.dev` と Preview は無効
- `http` が `https` に送られなければ、`kounoco.net` の「Always Use HTTPS」を有効にする。ほかのアプリにも効く
- ブラウザのコンソールに、CSP で止まったスクリプトが出ない。出たら、Cloudflare がページに足す機能 (Rocket Loader、Web Analytics の自動挿入など) を切る

続けて「実環境で確かめること」を行う。済んだら、トークンから Workers Routes の行を外してよい。ドメインを変えないデプロイには要らない。

### 7. 本番に出す

開発環境で確かめたコミットにタグを付ける。

```sh
git fetch origin
git tag -a v0.1.0 -m v0.1.0 <コミット>
git push origin v0.1.0
```

GitHub の Actions で、版とコミットを見てから承認する。30 日で期限が切れる。出さないことにしたタグは、待たせたままにせず断る。出たら、6 を `amizu.kounoco.net` でも行う。

URL を人に知らせる前に、使う人の全員がログインし、パスキーを登録しておく。メールの番号は 1 人 1 日 5 通までなので、尽きても入れるようにするため。

## 実環境で確かめること

手元と CI では確かめられないもの。先に開発環境で、架空の作品だけを使って行う。

| 確かめること | 見る所 |
|---|---|
| 本物のメール | 番号が 1 分ほどで届き、迷惑メールに入らない。許可していないアドレスには届かず、画面は同じ |
| 実機のパスキー | iPhone と Mac で、足す・ログアウトする・パスキーで入る。本番と開発環境のパスキーが混ざらない |
| iPhone の HEIC | 写真のアプリから選んで足せる。向きが正しい。開けなければ、画面が知らせる |
| `get_photo` の CPU 時間 | 1.5 MB に近い写真を、エージェントから 10 回ほど読む。Worker の Metrics の CPU Time が 10 ms に収まり、Errors に Exceeded CPU がない |
| 写真を足すときの CPU 時間 | 大きい写真を何枚か足す。CPU Time が 10 ms に収まり、Errors に Exceeded CPU がない |
| クラウドのエージェントが写真を読む方法 | `get_work` の URL と、`get_photo` の画像の、どちらで写真の中身を答えられるか |

- エージェントのつなぎ方は [README](../README.md)。URL を読めない理由が、エージェントの側の通信の制限なら、`get_photo` を使う
- 結果は [stages.md](stages.md) の 1-5 に書く。`get_photo` が収まらなければ、[design.md](design.md) の大きさの上限 (1.5 MB) を下げる
- `wrangler tail` は使わない。要求のヘッダのトークンが、手元に出るおそれがあるため

## ふだん

- `main` に入ると、開発環境に出る。確かめたコミットにタグを付け、承認すると、本番に出る
- 版は、機能を足したら真ん中、直しだけなら右端を上げる。タグは付け替えない
- **マイグレーションは、1 つ前の版のコードでも動く形にする。** 先に流してから新しいコードを出すので、間の少しの時間と、コードを戻したときは、古いコードが新しい表を使う。列や表を消すのは、使わなくなった次のリリースにする
- 使える人を変えるときは、`ALLOWED_EMAILS` を置き直す。すぐに効く。足す人だけでなく、全員分を書く
- 外した人を、もう一度使えるようにするときは、**`ALLOWED_EMAILS` に戻す前に**、その人のログインの記録を消す。外している間は断るだけなので、消さずに戻すと、期限の中のセッションとトークンもまた使えるようになる

  ```sh
  cd apps/worker
  npx wrangler login
  npx wrangler d1 execute amizu --remote --command "
    DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = '<小文字のアドレス>');
    DELETE FROM tokens WHERE user_id IN (SELECT id FROM users WHERE email = '<小文字のアドレス>');
    DELETE FROM email_codes WHERE email = '<小文字のアドレス>';"
  ```

  端末をなくしたなど、パスキーも信用できないときは、同じ形で `passkeys` も消す。作品・写真・編み図は残る。開発環境は `amizu-dev`。終わったら `npx wrangler logout`

## 戻す

### コード

前の版のタグの実行を、もう一度動かして承認する。

```sh
gh run list --workflow release.yml --branch v0.1.0
gh run rerun <実行の ID>
```

動かし直せるのは、初めの実行から 30 日まで。過ぎていたら、`main` で変更を取り消し、新しいタグを付ける。開発環境は、`main` で取り消せば戻る。D1 の表は戻らない。

### 急いで止める

デプロイを止める。

```sh
gh variable set DEPLOY_ENABLED --body false
```

全員を使えなくする。ログイン中の人とエージェントも、次の要求から断る。渡してある写真の URL は、15 分で切れる。

```sh
cd apps/worker
npx wrangler login
echo nobody@example.invalid | npx wrangler secret put ALLOWED_EMAILS --env production
```

### D1 のデータ

Free プランでは、7 日前までの時点に戻せる。**戻すと、止めたトークンとセッションが生き返り、写真の合計が R2 の実際の量より小さくなる。** 合計を直さないと、無料の枠を超えて請求されうるので、順番を変えない。

1. 上の「全員を使えなくする」を行い、送っている途中の写真が終わるように 10 分待つ
2. 戻す。時刻は UTC

   ```sh
   npx wrangler d1 time-travel restore amizu --timestamp 2026-01-01T00:00:00Z
   ```

3. 戻した時点より後に流したマイグレーションがあれば、いまの版の実行を「コード」と同じやり方で動かし直して、もう一度流す
4. Cloudflare の画面で `amizu-photos` の大きさを見て、バイトの数を下の `<R2 のバイト数>` に入れて流す。大きいほうに丸める。足し合わせるのは、多めに数えるため

   ```sh
   npx wrangler d1 execute amizu --remote --command "
     DELETE FROM sessions;
     DELETE FROM tokens;
     DELETE FROM email_codes;
     UPDATE photo_storage SET bytes = bytes + <R2 のバイト数>;"
   ```

5. `ALLOWED_EMAILS` を元に戻す。全員がログインし直し、エージェントのトークンも作り直す

- 戻した時点より後に外したパスキーも生き返る。心当たりのないものがないか、設定で見てもらう
- 戻した時点より後に外した写真は、一覧に戻るが開けない。外し直す
- 後から足した写真は、行だけがなくなり、R2 に残る
- 合計は実際より大きくなるので、早めに上限に届き、写真を足せなくなることがある。無料の枠を超えないほうを選んでいる
