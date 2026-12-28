import { z } from 'zod';

export const healthSchema = z.object({
  status: z.literal('ok'),
  version: z.string(),
  /** デプロイした先の名前 */
  environment: z.string(),
});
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
    // 確定しようとした版より、新しい版がある
    'newer_version',
    'too_many_versions',
    // アプリ全体の、編み図の合計の上限に届いた
    'pattern_storage_full',
    // JPEG でない
    'invalid_photo',
    'payload_too_large',
    'unsupported_media_type',
    // アプリ全体の、1 日に書ける量を使い切った
    'daily_limit',
    // 番号が違うか、期限が切れたか、使えなくなっている。どれかは分けない
    'invalid_code',
    'invalid_passkey',
    // ログインしてから時間がたっているので、し直しが要る
    'login_again',
    'too_many_passkeys',
    'too_many_tokens',
    // 別のタブで、画面とは違う人がログインしている
    'other_user',
    // ログインとパスキーのために 1 日に書ける量を、アプリ全体で使い切った
    'login_limit',
    // 同じ接続元から、続けて試しすぎている
    'too_many_requests',
    'internal_error',
  ]),
});
export type ErrorCode = z.infer<typeof errorSchema>['error'];
