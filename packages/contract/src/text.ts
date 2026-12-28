import { z } from 'zod';

/** 1 行の欄に入れない文字。制御文字、サロゲートの片割れ、行と段落の区切り、文字の向きを変える文字 */
const LINE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]*$/u;
/** メモは、改行とタブを入れてよい */
export const TEXT = /^(?:[^\p{Cc}\p{Cs}]|[\n\r\t])*$/u;
/** 目に見える文字が 1 つはある */
export const VISIBLE = /[^\p{C}\p{Z}]/u;

export const line = (max: number) => z.string().trim().max(max).regex(LINE);
export const millimeters = ({ min, max }: { min: number; max: number }) =>
  z.number().min(min).max(max).nullable();
