import { z } from 'zod';

export const LIMITS = {
  name: 100,
  memo: 2_000,
  yarns: 20,
  yarnName: 60,
  yarnColor: 30,
  yarnWeight: 20,
  hookSize: 20,
  /** 実寸と目標の寸法 (mm) */
  size: { min: 1, max: 5_000 },
  /** 1 目の幅と 1 段の高さ (mm) */
  gauge: { min: 0.1, max: 200 },
  /** 1 人が登録できる作品 */
  worksPerPerson: 500,
} as const;

/** 改行も制御文字もない、1 行の文字列 */
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^\P{Cc}*$/u);
const millimeters = ({ min, max }: { min: number; max: number }) =>
  z.number().min(min).max(max).nullable();

export const sourceKindSchema = z.enum(['crochet', 'mascot', 'other']);
export type SourceKind = z.infer<typeof sourceKindSchema>;
export const statusSchema = z.enum(['waiting', 'reviewing', 'confirmed']);
export type Status = z.infer<typeof statusSchema>;
export const visibilitySchema = z.enum(['private', 'shared']);
export type Visibility = z.infer<typeof visibilitySchema>;

export const sizeSchema = z.strictObject({
  heightMm: millimeters(LIMITS.size),
  widthMm: millimeters(LIMITS.size),
  depthMm: millimeters(LIMITS.size),
});
export type Size = z.infer<typeof sizeSchema>;

export const yarnSchema = z
  .strictObject({
    name: line(LIMITS.yarnName),
    color: line(LIMITS.yarnColor),
    weight: line(LIMITS.yarnWeight),
  })
  .refine(({ name, color, weight }) => name !== '' || color !== '' || weight !== '');
export type Yarn = z.infer<typeof yarnSchema>;
const yarnsSchema = z.array(yarnSchema).max(LIMITS.yarns);

export const gaugeSchema = z.strictObject({
  stitchMm: millimeters(LIMITS.gauge),
  roundMm: millimeters(LIMITS.gauge),
});
export type Gauge = z.infer<typeof gaugeSchema>;

export const targetSchema = z.strictObject({ size: sizeSchema, yarns: yarnsSchema });
export type Target = z.infer<typeof targetSchema>;

const NO_SIZE: Size = { heightMm: null, widthMm: null, depthMm: null };
const NO_GAUGE: Gauge = { stitchMm: null, roundMm: null };

const fields = {
  name: line(LIMITS.name).min(1),
  // 改行とタブのほかの制御文字は入れない
  memo: z
    .string()
    .max(LIMITS.memo)
    .regex(/^(?:\P{Cc}|[\n\r\t])*$/u),
  sourceKind: sourceKindSchema,
  size: sizeSchema,
  yarns: yarnsSchema,
  hookSize: line(LIMITS.hookSize),
  gauge: gaugeSchema,
  /** 目標の寸法と使いたい糸。`mascot` だけが持てる */
  target: targetSchema.nullable(),
};
const targetFitsKind = ({ sourceKind, target }: { sourceKind: SourceKind; target: unknown }) =>
  target === null || sourceKind === 'mascot';

/** 登録。名前だけで足りる */
export const createWorkSchema = z
  .strictObject({
    name: fields.name,
    memo: fields.memo.default(''),
    sourceKind: fields.sourceKind.default('crochet'),
    size: fields.size.default(NO_SIZE),
    yarns: fields.yarns.default([]),
    hookSize: fields.hookSize.default(''),
    gauge: fields.gauge.default(NO_GAUGE),
    target: fields.target.default(null),
  })
  .refine(targetFitsKind);
export type WorkFields = z.output<typeof createWorkSchema>;

/** 編集。書き落とした欄が消えないように、すべての欄を求める。`version` は、開いたときの版 */
export const updateWorkSchema = z
  .strictObject({ ...fields, version: z.int().min(1) })
  .refine(targetFitsKind);
export type UpdateWork = z.output<typeof updateWorkSchema>;

export const changeVisibilitySchema = z.strictObject({ visibility: visibilitySchema });

const state = {
  id: z.string(),
  status: statusSchema,
  visibility: visibilitySchema,
  /** 見ている人が作ったか。公開範囲の変更と削除ができる */
  mine: z.boolean(),
  /** 1970 年からのミリ秒 */
  updatedAt: z.int(),
};

export const workSchema = z.strictObject({ ...fields, ...state, version: z.int().min(1) });
export type Work = z.infer<typeof workSchema>;

export const workSummarySchema = z.strictObject({
  name: fields.name,
  sourceKind: fields.sourceKind,
  ...state,
});
export type WorkSummary = z.infer<typeof workSummarySchema>;
export const workListSchema = z.strictObject({ works: z.array(workSummarySchema) });
