import { z } from 'zod';

/**
 * 1 行の欄に入れない文字。制御文字、サロゲートの片割れ、行と段落の区切り、文字の向きを変える文字、
 * タグ文字 (見えないまま文を書けるので、読んだエージェントへの指示を隠せる。地域の旗の絵文字も使えなくなる)。
 * packages/pattern/src/schema.ts と同じにする
 */
export const LINE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]*$/u;
/** メモは、改行・タブと、行と段落の区切りを入れてよい */
export const TEXT = /^(?:[^\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]|[\n\r\t])*$/u;
/** 目に見える文字が 1 つはある */
export const VISIBLE = /[^\p{C}\p{Z}]/u;

export const line = (max: number) => z.string().trim().max(max).regex(LINE);
export const millimeters = ({ min, max }: { min: number; max: number }) =>
  z.number().min(min).max(max).nullable();
