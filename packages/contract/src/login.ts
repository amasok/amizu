import { z } from 'zod';
import { tokenSchema } from './tokens.ts';

export const LOGIN = {
  codeDigits: 6,
  /** 番号が使える時間 */
  codeMinutes: 10,
  /** 1 人が登録できるパスキー */
  passkeys: 10,
  /** ログインしてから、パスキーとトークンを足せる時間 */
  freshMinutes: 10,
} as const;

/** パスキーで受け付ける署名の方式。順に ES256・EdDSA・RS256 */
export const PASSKEY_ALGORITHMS = [-7, -8, -257];

export const emailSchema = z.string().trim().max(254).toLowerCase().pipe(z.email());

export const requestCodeSchema = z.strictObject({ email: emailSchema });
export const useCodeSchema = z.strictObject({
  email: emailSchema,
  code: z.string().regex(new RegExp(`^[0-9]{${String(LOGIN.codeDigits)}}$`)),
});

const base64Url = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
/** 認証器が決める ID。1,023 バイトまで */
const passkeyId = base64Url(1_364);

/** パスキーを作った端末の種類。一覧で見分けるために持つ */
export const deviceSchema = z.enum(['phone', 'tablet', 'computer', 'key']);
export type Device = z.infer<typeof deviceSchema>;

/** 認証器に渡す、使い捨ての値 */
export const loginChallengeSchema = z.object({ challenge: z.string(), rpId: z.string() });
export type LoginChallenge = z.infer<typeof loginChallengeSchema>;

export const passkeyLoginSchema = z.strictObject({
  id: passkeyId,
  clientDataJSON: base64Url(4_096),
  authenticatorData: base64Url(4_096),
  signature: base64Url(4_096),
  userHandle: base64Url(128),
});
export type PasskeyLogin = z.infer<typeof passkeyLoginSchema>;

export const addChallengeSchema = z.object({
  ...loginChallengeSchema.shape,
  userId: z.string(),
  email: z.string(),
  /** もう登録してあるパスキー。同じ端末に 2 つ作らないため */
  registeredIds: z.array(z.string()),
});
export type AddChallenge = z.infer<typeof addChallengeSchema>;

export const addPasskeySchema = z.strictObject({
  id: passkeyId,
  device: deviceSchema,
  clientDataJSON: base64Url(4_096),
  attestationObject: base64Url(16_384),
});
export type AddPasskey = z.infer<typeof addPasskeySchema>;

export const passkeySchema = z.object({
  id: z.string(),
  device: deviceSchema,
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type Passkey = z.infer<typeof passkeySchema>;

/**
 * 画面が思っている利用者の ID を入れるヘッダ。書き込みには必ず付ける。
 * 別のタブで人が替わったときに、前の人の画面から、新しい人として書かないようにするため
 */
export const USER_HEADER = 'Amizu-User';

export const sessionSchema = z.object({
  userId: z.string(),
  email: z.string(),
  hasPasskey: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

export const settingsSchema = z.object({
  email: z.string(),
  tokens: z.array(tokenSchema),
  passkeys: z.array(passkeySchema),
  /** アプリ全体の、写真の合計と上限 (バイト) */
  photoStorage: z.object({ used: z.number(), limit: z.number() }),
});
export type Settings = z.infer<typeof settingsSchema>;
