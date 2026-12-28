import type { CallToolResult } from '@modelcontextprotocol/server';

/** 利用者が書いた文字列は、JSON の決まった欄にだけ入れる */
export const json = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

export const problem = (text: string): CallToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});
/** 直す所を並べて返す失敗 */
export const failed = (value: { error: string; [key: string]: unknown }): CallToolResult => ({
  ...json(value),
  isError: true,
});

/** 知らない欄を断る形に渡す。zod の文には欄の名前がそのまま入るので、決まった文に替える */
export const STRICT = {
  error: ({ code }: { code?: string | undefined }) =>
    code === 'unrecognized_keys'
      ? '知らない欄があります。欄の名前を、ツールの説明と比べてください'
      : undefined,
};

/** 見えない作品と、ない作品を分けない */
export const NOT_FOUND = problem('見つかりません。ID を確かめてください。');
const BROKEN = problem('サーバーで問題が起きました。少し待ってから、もう一度試してください。');

/** 例外の文は、SDK がそのまま応答に入れる。中身を出さないように、決まった文に替える */
export async function safely(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch {
    // eslint-disable-next-line no-console -- 決まった文だけを出す
    console.error('mcp_tool_failed');
    return BROKEN;
  }
}
