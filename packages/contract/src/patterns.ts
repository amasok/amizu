import { z } from 'zod';
import { line, VISIBLE } from './text.ts';

export const VERSION_LIMITS = {
  /** 1 作品の版。足すだけで消せないので、多めにする */
  perWork: 200,
  /** 1 作品で 1 時間に足せる版。エージェントが、くり返しを止められずに使い切らないため */
  perHour: 20,
  reason: 300,
} as const;

/** 新しい版。`base` は元にした版の番号で、初めての版なら 0。編み図は `@amizu/pattern` で確かめる */
export const saveVersionSchema = z.strictObject({
  base: z.int().min(0),
  reason: line(VERSION_LIMITS.reason).regex(VISIBLE),
});
export type SaveVersion = z.input<typeof saveVersionSchema>;

/** 確定。`number` は、いま見ている版 */
export const confirmSchema = z.strictObject({ number: z.int().min(1) });

export const versionSchema = z.object({
  number: z.int().min(1),
  /** 変更理由 */
  reason: z.string(),
  /** 書いたのが人か、トークンを使ったエージェントか */
  by: z.enum(['person', 'agent']),
  /** エージェントが使ったトークンの名前。人が書いたか、名前が残っていなければ null */
  agentName: z.string().nullable(),
  createdAt: z.int(),
  /** 確定した時刻。確定していなければ null */
  confirmedAt: z.int().nullable(),
});
export type Version = z.infer<typeof versionSchema>;
/** 新しい順 */
export const versionListSchema = z.object({ versions: z.array(versionSchema) });

/** `pattern` は、保存したままの JSON。使う前に `@amizu/pattern` の `parsePattern` を通す */
export const patternVersionSchema = versionSchema.extend({ pattern: z.unknown() });
export type PatternVersion = z.infer<typeof patternVersionSchema>;
