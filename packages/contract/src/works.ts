import { z } from 'zod';
import { versionSchema } from './patterns.ts';
import { photoSchema } from './photos.ts';
import { line, millimeters, TEXT, VISIBLE } from './text.ts';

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
  name: line(LIMITS.name).regex(VISIBLE),
  memo: z.string().max(LIMITS.memo).regex(TEXT),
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

const newFields = {
  name: fields.name,
  memo: fields.memo.default(''),
  sourceKind: fields.sourceKind.default('crochet'),
  size: fields.size.default(NO_SIZE),
  yarns: fields.yarns.default([]),
  hookSize: fields.hookSize.default(''),
  gauge: fields.gauge.default(NO_GAUGE),
  target: fields.target.default(null),
};
/** 作品の欄。名前だけで足りる */
export const workFieldsSchema = z.strictObject(newFields).refine(targetFitsKind);
export type WorkFields = z.output<typeof workFieldsSchema>;

/** 登録。`id` は画面が作る。応答が届かずに送り直しても、作品が 2 つにならないようにするため */
export const createWorkSchema = z
  .strictObject({ ...newFields, id: z.uuid().toLowerCase() })
  .refine(targetFitsKind);
export type CreateWork = z.output<typeof createWorkSchema>;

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

// 応答は、知らない欄を無視して読む。欄を足した後も、開いたままの古い画面が動くようにするため

export const workSchema = z.object({
  ...fields,
  ...state,
  version: z.int().min(1),
  photos: z.array(photoSchema),
  /** いちばん新しい編み図の版。まだなければ null */
  latestVersion: versionSchema.pick({ number: true, createdAt: true }).nullable(),
});
export type Work = z.infer<typeof workSchema>;

export const workSummarySchema = z.object({
  name: fields.name,
  sourceKind: fields.sourceKind,
  heightMm: sizeSchema.shape.heightMm,
  /** できあがりの目標の高さ */
  targetHeightMm: sizeSchema.shape.heightMm,
  /** 見本に出す写真の ID。写真がなければ null */
  cover: z.string().nullable(),
  ...state,
});
export type WorkSummary = z.infer<typeof workSummarySchema>;
export const workListSchema = z.object({ works: z.array(workSummarySchema) });
