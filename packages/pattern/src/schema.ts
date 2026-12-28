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

// 制御文字、サロゲートの片割れ、行と段落の区切り、文字の向きを変える文字、見えない文字は入れない。
// packages/contract/src/text.ts と同じにする
export const LINE =
  /^[^\u{E0100}-\u{E01EF}\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]*$/u;
const VISIBLE = /[^\p{C}\p{Z}]/u;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** ユーザー名・パスワードと、読み手によって行き先が変わる書き方 (`\` や英数字でないホスト名) を断る */
const HTTPS =
  /^https:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.?(?::\d+)?(?:[/?#][^\u{E0100}-\u{E01EF}\s\\\p{C}]*)?$/u;

const line = (max: number) => z.string().trim().max(max).regex(LINE);
const name = line(LIMITS.name).regex(VISIBLE);
const note = line(LIMITS.note).default('');
export const idSchema = z.string().max(LIMITS.id).regex(ID);
const id = idSchema;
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

/** 数だけを確かめて、中身は 1 つずつ別に確かめる配列 */
const some = (max: number, min = 0) => z.array(z.unknown()).min(min).max(max);

/** z.union は、書こうとしていない形のエラーだけを返すことがあるので、z.xor で全部の形のエラーを受け取る。
 * 再帰にせず、入れ子の上限の数だけ形を重ねる。どんなに深い入力でも、読む深さが決まる
 */
const opSchemaAt = (depth: number): z.ZodType<Op> =>
  depth === 0
    ? z.xor(simpleOps)
    : z.xor([
        ...simpleOps,
        z.strictObject({ repeat: count(LIMITS.stitches), ops: list(opSchemaAt(depth - 1)) }),
      ]);
const list = <T extends z.ZodType>(op: T) => z.array(op).min(1).max(LIMITS.ops);

/** `repeat` を読まない。入れ子の中は 1 つずつ確かめるので、上限より深い `repeat` だけがここに来る */
export const flatOpSchema = opSchemaAt(0);
export const repeatShell = z.strictObject({
  repeat: count(LIMITS.stitches),
  ops: some(LIMITS.ops, 1),
});

export const placementSchema = z.strictObject({
  /** 付ける相手の部品 */
  to: id,
  /** 相手の段。1 から数える */
  round: count(LIMITS.rounds),
  /** 相手の正面が 0 度、編む人から見て右が正 */
  angle: degrees,
  tilt: degrees.default(0),
  note,
});
/** 部品の端。編み始めか、編み終わり */
const end = z.enum(['start', 'finish']);
/** 部品の付け方。付属品には端がないので、`attach` は部品だけが持つ */
export const partPlacementSchema = placementSchema.extend({
  /** 相手に付ける端。もう一方の端が外を向く。省くと編み終わり (`finish`) */
  attach: z.exactOptional(end),
});
export type Placement = z.infer<typeof partPlacementSchema>;

export const roundSchema = z.strictObject({
  yarn: id,
  ops: list(opSchemaAt(LIMITS.repeatDepth)),
});
export type Round = z.infer<typeof roundSchema>;
export const roundShell = roundSchema.extend({ ops: some(LIMITS.ops, 1) });

const partSchema = z.strictObject({
  id,
  name,
  start: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('ring') }),
    /** 鎖を輪にして、その中に編み入れる */
    z.strictObject({ type: z.literal('chain-ring'), count: count(LIMITS.stitches, 2) }),
    z.strictObject({ type: z.literal('chain'), count: count(LIMITS.stitches) }),
  ]),
  mode: z.enum(['spiral', 'joined', 'flat']),
  stuffing: z.enum(['firm', 'light', 'none']),
  /** 土台のときに上になる端。省くと編み終わり (`finish`)。相手に付ける部品では使わない */
  top: z.exactOptional(end),
  rounds: z.array(roundSchema).min(1).max(LIMITS.rounds),
  placements: z.array(partPlacementSchema).max(LIMITS.placements).default([]),
});
export type Part = z.infer<typeof partSchema>;
export const partShell = partSchema.extend({
  rounds: some(LIMITS.rounds, 1),
  placements: some(LIMITS.placements).default([]),
});

const accessorySchema = z.strictObject({
  id,
  kind: z.enum(['safety-eye', 'button', 'nose', 'embroidery', 'ring', 'other']),
  name,
  sizeMm: z.number().min(LIMITS.sizeMm.min).max(LIMITS.sizeMm.max).nullable().default(null),
  color: color.nullable().default(null),
  note,
  url: z.url().max(LIMITS.url).regex(HTTPS).nullable().default(null),
  placements: z.array(placementSchema).min(1).max(LIMITS.placements),
});
export type Accessory = z.infer<typeof accessorySchema>;
export const accessoryShell = accessorySchema.extend({ placements: some(LIMITS.placements, 1) });

export const yarnSchema = z.strictObject({ id, name, color });
const gauge = z.number().min(LIMITS.gauge.min).max(LIMITS.gauge.max);

/** 1 か所ずつの形だけ。大きさ・目数・参照も確かめるときは `parsePattern` を使う */
export const patternSchema = z.strictObject({
  schemaVersion: z.literal(1),
  gauge: z.strictObject({ stitchMm: gauge, roundMm: gauge }),
  yarns: z.array(yarnSchema).min(1).max(LIMITS.yarns),
  parts: z.array(partSchema).min(1).max(LIMITS.parts),
  accessories: z.array(accessorySchema).max(LIMITS.accessories).default([]),
});
export type PatternData = z.infer<typeof patternSchema>;
export const patternShell = patternSchema.extend({
  yarns: some(LIMITS.yarns, 1),
  parts: some(LIMITS.parts, 1),
  accessories: some(LIMITS.accessories).default([]),
});

declare const checked: unique symbol;
/** `parsePattern` を通った編み図。ほかの関数はこれだけを受け取るので、数が膨らまない */
export type Pattern = PatternData & { readonly [checked]: true };
