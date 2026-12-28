import { z } from 'zod';

export const healthSchema = z.strictObject({ status: z.literal('ok'), version: z.string() });
export type Health = z.infer<typeof healthSchema>;

export const errorSchema = z.strictObject({
  error: z.enum([
    'invalid_request',
    'unauthorized',
    'forbidden',
    'not_found',
    // 開いた後に、ほかの人が先に直した
    'conflict',
    'too_many_works',
    'payload_too_large',
    'unsupported_media_type',
    // アプリ全体の、1 日に書ける回数を使い切った
    'daily_limit',
    'internal_error',
  ]),
});
export type ErrorCode = z.infer<typeof errorSchema>['error'];
