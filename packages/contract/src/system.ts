import { z } from 'zod';

export const healthSchema = z.object({ status: z.literal('ok'), version: z.string() });
export type Health = z.infer<typeof healthSchema>;

export const errorSchema = z.object({
  error: z.enum([
    'invalid_request',
    'unauthorized',
    'forbidden',
    'not_found',
    // 開いた後に、ほかの人が先に直した
    'conflict',
    'too_many_works',
    'too_many_photos',
    // アプリ全体の、写真の合計の上限に届いた
    'storage_full',
    // JPEG でない
    'invalid_photo',
    'payload_too_large',
    'unsupported_media_type',
    // アプリ全体の、1 日に書ける量を使い切った
    'daily_limit',
    'internal_error',
  ]),
});
export type ErrorCode = z.infer<typeof errorSchema>['error'];
