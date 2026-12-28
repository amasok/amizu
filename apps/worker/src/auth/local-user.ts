/**
 * 手元の開発とテストだけで使う、架空の利用者。次のすべてを満たすときだけ有効になる。
 * デプロイ用の設定が満たさないことは、tools/deploy-config.test.ts が守る
 */
export function localUser(
  env: { APP_ENV: string; LOCAL_USER_EMAIL?: string | undefined },
  url: URL,
): string | null {
  if (env.APP_ENV !== 'local' || url.hostname !== 'localhost') return null;
  return env.LOCAL_USER_EMAIL || null;
}
