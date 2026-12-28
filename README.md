# amizu

かぎ針編みの作品やマスコットの写真を登録し、エージェントが MCP で編み図案を書き、編み図表と 3D で確かめながら直していくアプリ。

- 設計: [docs/design.md](docs/design.md)
- 進める順番: [docs/stages.md](docs/stages.md)

開発中。作品と写真の登録・編集、公開範囲、ログインまでができている。

## 手元で動かす

```sh
npm ci
npm run build        # 初めてのとき。Worker が配る画面を作る
npm run dev:worker   # API (http://localhost:8787)
npm run dev:web      # 画面 (http://localhost:5173)
npm run dev:mail     # メールの受け皿 (http://127.0.0.1:8792/emails)
```

`hana@example.com` でログインする。メールは外に送らず、番号は受け皿で読む。Safari は `http://localhost` でログインの Cookie を保存しないので、Chrome か Firefox で開く。

## 確かめる

```sh
npm run format:check
npm run typecheck
npm run lint
npm run build
npm test
npm run test:e2e     # 初めてなら npx playwright install chromium
```
