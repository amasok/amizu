import { z } from 'zod';
import { line, VISIBLE } from './text.ts';

export const TOKEN = {
  /** 1 人が持てる、使えるトークン */
  perPerson: 5,
  /** 作ってから使えなくなるまで */
  days: 90,
  name: 60,
} as const;

/** `write` は、編み図を書くツールができてから使う */
export const scopeSchema = z.enum(['read', 'write']);
export type Scope = z.infer<typeof scopeSchema>;

export const createTokenSchema = z.strictObject({
  /** どのエージェントに渡したかを、一覧で見分けるための名前 */
  name: line(TOKEN.name).regex(VISIBLE),
  /** 書くツールができるまで、`write` は作らせない。いま作ると、後から知らないうちに書けるようになるため */
  scope: z.literal('read'),
});
export type CreateToken = z.output<typeof createTokenSchema>;

export const tokenSchema = z.object({
  /** 止めるときに使う ID。これでは `/mcp` に入れない */
  id: z.string(),
  name: z.string(),
  scope: scopeSchema,
  expiresAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type Token = z.infer<typeof tokenSchema>;

/** 作ったときの応答だけに、トークンそのものが入る */
export const createdTokenSchema = z.object({ ...tokenSchema.shape, secret: z.string() });
export type CreatedToken = z.infer<typeof createdTokenSchema>;
