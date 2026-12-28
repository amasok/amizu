# amizu

かぎ針編みの作品やマスコットの写真を登録し、エージェントが MCP で編み図案を書き、編み図表と 3D で確かめながら直していくアプリ。

- 設計: [docs/design.md](docs/design.md)
- 進める順番: [docs/stages.md](docs/stages.md)
- デプロイ: [docs/deploy.md](docs/deploy.md)

開発中。作品と写真の登録・編集、公開範囲、ログイン、エージェントから作品と写真を読む MCP、編み図表と材料の表示・確定までができている。エージェントが編み図を書くツールはまだない。

## 手元で動かす

```sh
npm ci
npm run build        # 初めてのとき。Worker が配る画面を作る
npm run dev:worker   # API (http://localhost:8787)
npm run dev:web      # 画面 (http://localhost:5173)
npm run dev:mail     # メールの受け皿 (http://127.0.0.1:8792/emails)
npm run sample       # 見本の作品と編み図を、手元の DB に足す
```

`hana@example.com` でログインする。メールは外に送らず、番号は受け皿で読む。Safari は `http://localhost` でログインの Cookie を保存しないので、Chrome か Firefox で開く。

## エージェントをつなぐ

設定の「エージェントをつなぐ」でトークンを作り、出てきた接続先 (`https://<アプリのドメイン>/mcp`) とトークンを、MCP のクライアントに入れる。つなぎ方は Streamable HTTP で、`Authorization: Bearer <トークン>` のヘッダを付ける。Claude Code なら、トークンを環境変数 `AMIZU_TOKEN` に入れて、`.mcp.json` に次のように書く。

```json
{
  "mcpServers": {
    "amizu": {
      "type": "http",
      "url": "https://<アプリのドメイン>/mcp",
      "headers": { "Authorization": "Bearer ${AMIZU_TOKEN}" }
    }
  }
}
```

OAuth には対応していないので、ヘッダを付けられないクライアントからは使えない。トークンは 90 日で切れる。なくしたら、設定で止めて作り直す。

## 確かめる

```sh
npm run format:check
npm run typecheck
npm run lint
npm run build
npm test
npm run test:e2e     # 初めてなら npx playwright install chromium
```
