import { z } from 'zod';

/**
 * 1 行の欄に入れない文字。制御文字、サロゲートの片割れ、行と段落の区切り、文字の向きを変える文字と、
 * 見えない文字 (ゼロ幅の空白・タグ文字・異体字の印)。見えないまま文を書けるので、読んだエージェントへの指示を隠せる。
 * 地域の旗の絵文字と、漢字の異体字も使えなくなる。絵文字に要る U+200D と U+FE0F は使える。
 * packages/pattern/src/schema.ts と同じにする
 */
export const LINE =
  /^[^\u{E0100}-\u{E01EF}\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]*$/u;
/** メモは、改行・タブと、行と段落の区切りを入れてよい */
export const TEXT =
  /^(?:[^\u{E0100}-\u{E01EF}\p{Cc}\p{Cs}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]|[\n\r\t])*$/u;
/** 目に見える文字が 1 つはある */
export const VISIBLE = /[^\p{C}\p{Z}]/u;

/** 貼り付けに混ざりやすい見えない文字を除く。画面では、断らずに除いてから送る。異体字は、ふつうの字になる */
export const withoutInvisible = (text: string) =>
  text.replace(/[\u{E0100}-\u{E01EF}\u061C\u200B\u200E\u200F\u2060\uFEFF]/gu, '');

export const line = (max: number) => z.string().trim().max(max).regex(LINE);
export const millimeters = ({ min, max }: { min: number; max: number }) =>
  z.number().min(min).max(max).nullable();
