import { z } from 'zod';
import { line } from './text.ts';

export const PHOTO_LIMITS = {
  perWork: 12,
  /** 端末で描き直した後の、長い辺 (px) */
  edge: 2_048,
  bytes: 2 * 1024 * 1024,
  note: 100,
} as const;

export const photoViewSchema = z.enum(['front', 'side', 'back', 'top', 'bottom', 'other']);
export type PhotoView = z.infer<typeof photoViewSchema>;

/** 写真の ID も画面が作る。応答が届かずに送り直しても、写真が 2 枚にならないようにするため */
export const photoIdSchema = z.uuid().toLowerCase();

/** 写真に付ける説明。中身の JPEG は、送った後に変えられない */
export const photoDetailsSchema = z.strictObject({
  view: photoViewSchema,
  note: line(PHOTO_LIMITS.note),
});
export type PhotoDetails = z.output<typeof photoDetailsSchema>;

/**
 * 写真に付ける印の種類。画面では、この順に押してもらう。1 枚に、種類ごとに 1 つまで。
 * 左と右は、どれも写真を見る人から見た側
 */
export const MARK_KINDS = [
  'top',
  'bottom',
  'left',
  'right',
  'leftEye',
  'rightEye',
  'neck',
] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** 絵の幅か高さを 1 とした位置。長い辺が 2,048 px なので、4 桁あれば 1 px まで表せる */
const position = z
  .number()
  .min(0)
  .max(1)
  .transform((value) => Math.round(value * 10_000) / 10_000);
/** 絵の左上が (0, 0)、右下が (1, 1) */
export const markPointSchema = z.strictObject({ x: position, y: position });
export type MarkPoint = z.output<typeof markPointSchema>;

const markPoints = z.object({
  top: markPointSchema,
  bottom: markPointSchema,
  left: markPointSchema,
  right: markPointSchema,
  leftEye: markPointSchema,
  rightEye: markPointSchema,
  neck: markPointSchema,
} satisfies Record<MarkKind, typeof markPointSchema>);

/** 読むときは、知らない種類を無視する。種類を足した後も、前の画面が動くようにするため */
export const photoMarksSchema = markPoints.partial().extend({
  /** 絵の画素数。比率の計算に要る。印を付けたときに、サーバーが JPEG から読む */
  size: z.object({ width: z.int().min(1), height: z.int().min(1) }).optional(),
});
export type PhotoMarks = z.output<typeof photoMarksSchema>;

const change = markPointSchema.nullable().optional();
/** 印の変更。書いた種類だけを直し、null なら消す。書かなかった種類は、そのまま残る */
export const changeMarksSchema = z
  .strictObject({
    top: change,
    bottom: change,
    left: change,
    right: change,
    leftEye: change,
    rightEye: change,
    neck: change,
  } satisfies Record<MarkKind, typeof change>)
  .refine((marks) => Object.values(marks).some((point) => point !== undefined));
export type ChangeMarks = z.output<typeof changeMarksSchema>;

export const photoSchema = z.object({
  id: z.string(),
  ...photoDetailsSchema.shape,
  // 印ができる前に端末に残した控えには、入っていない
  marks: photoMarksSchema.default({}),
});
export type Photo = z.infer<typeof photoSchema>;
