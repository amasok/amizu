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

export const photoSchema = z.object({ id: z.string(), ...photoDetailsSchema.shape });
export type Photo = z.infer<typeof photoSchema>;
