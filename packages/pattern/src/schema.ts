import { z } from 'zod';
import { PATTERN_LIMITS as LIMITS } from './limits.ts';

/** 目の種類。鎖・引き抜き・細・中長・長・長々・玉編み */
export const STITCHES = ['ch', 'sl', 'sc', 'hdc', 'dc', 'tr', 'popcorn'] as const;
export type StitchKind = (typeof STITCHES)[number];
/** 2 目以上を 1 目にまとめられる種類 */
export const JOINABLE = ['sc', 'hdc', 'dc', 'tr'] as const;

/** 同じ種類の目を、1 目に 1 つずつ `n` 目 */
export type StitchOp = { st: StitchKind; n: number; yarn?: string };
export type Op =
  | StitchOp
  | { st: 'inc'; yarn?: string }
  | { st: 'dec'; yarn?: string }
  | { same: StitchOp[] }
  | { together: number; st: (typeof JOINABLE)[number]; yarn?: string }
  | { skip: number }
  | { repeat: number; ops: Op[] };

// 制御文字、サロゲートの片割れ、行と段落の区切り、文字の向きを変える文字は入れない
const LINE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]*$/u;
const VISIBLE = /[^\p{C}\p{Z}]/u;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** ユーザー名・パスワードと、読み手によって行き先が変わる書き方 (`\` や英数字でないホスト名) を断る */
const HTTPS = /^https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.?(?::\d+)?(?:[/?#][^\s\\\p{C}]*)?$/u;

const line = (max: number) => z.string().trim().max(max).regex(LINE);
const name = line(LIMITS.name).regex(VISIBLE);
const note = line(LIMITS.note).default('');
const id = z.string().max(LIMITS.id).regex(ID);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const count = (max: number, min = 1) => z.int().min(min).max(max);
const degrees = z.number().min(-180).max(180);

const yarn = z.exactOptional(id);
const stitchOp = z.strictObject({
  st: z.enum(STITCHES),
  n: count(LIMITS.stitches).default(1),
  yarn,
});
const simpleOps = [
  stitchOp,
  z.strictObject({ st: z.enum(['inc', 'dec']), yarn }),
  z.strictObject({ same: z.array(stitchOp).min(1).max(LIMITS.same) }),
  z.strictObject({ together: count(LIMITS.together, 2), st: z.enum(JOINABLE), yarn }),
  z.strictObject({ skip: count(LIMITS.stitches) }),
] as const;

/** z.union は、書こうとしていない形のエラーだけを返すことがあるので、z.xor で全部の形のエラーを受け取る。
 * 再帰にせず、入れ子の上限の数だけ形を重ねる。どんなに深い入力でも、読む深さが決まる
 */
const opsSchema = (depth: number): z.ZodType<Op[]> => {
  const op =
    depth === 0
      ? z.xor(simpleOps)
      : z.xor([
          ...simpleOps,
          z.strictObject({ repeat: count(LIMITS.stitches), ops: opsSchema(depth - 1) }),
        ]);
  return z.array(op).min(1).max(LIMITS.ops);
};

const placementSchema = z.strictObject({
  /** 付ける相手の部品 */
  to: id,
  /** 相手の段。1 から数える */
  round: count(LIMITS.rounds),
  /** 相手の正面が 0 度、編む人から見て右が正 */
  angle: degrees,
  tilt: degrees.default(0),
  note,
});
export type Placement = z.infer<typeof placementSchema>;
const placements = z.array(placementSchema).max(LIMITS.placements);

const roundSchema = z.strictObject({ yarn: id, ops: opsSchema(LIMITS.repeatDepth) });

const partSchema = z.strictObject({
  id,
  name,
  start: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('ring') }),
    z.strictObject({ type: z.literal('chain'), count: count(LIMITS.stitches) }),
  ]),
  mode: z.enum(['spiral', 'joined', 'flat']),
  stuffing: z.enum(['firm', 'light', 'none']),
  rounds: z.array(roundSchema).min(1).max(LIMITS.rounds),
  placements: placements.default([]),
});
export type Part = z.infer<typeof partSchema>;

const accessorySchema = z.strictObject({
  id,
  kind: z.enum(['safety-eye', 'button', 'nose', 'embroidery', 'ring', 'other']),
  name,
  sizeMm: z.number().min(LIMITS.sizeMm.min).max(LIMITS.sizeMm.max).nullable().default(null),
  color: color.nullable().default(null),
  note,
  url: z.url().max(LIMITS.url).regex(HTTPS).nullable().default(null),
  placements: placements.min(1),
});
export type Accessory = z.infer<typeof accessorySchema>;

const gauge = z.number().min(LIMITS.gauge.min).max(LIMITS.gauge.max);

/** 1 か所ずつの形だけ。大きさ・目数・参照も確かめるときは `parsePattern` を使う */
export const patternSchema = z.strictObject({
  schemaVersion: z.literal(1),
  gauge: z.strictObject({ stitchMm: gauge, roundMm: gauge }),
  yarns: z.array(z.strictObject({ id, name, color })).min(1).max(LIMITS.yarns),
  parts: z.array(partSchema).min(1).max(LIMITS.parts),
  accessories: z.array(accessorySchema).max(LIMITS.accessories).default([]),
});
export type PatternData = z.infer<typeof patternSchema>;

declare const checked: unique symbol;
/** `parsePattern` を通った編み図。ほかの関数はこれだけを受け取るので、数が膨らまない */
export type Pattern = PatternData & { readonly [checked]: true };
