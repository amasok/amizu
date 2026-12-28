import {
  type AddPasskey,
  LOGIN,
  type Passkey,
  PASSKEY_ALGORITHMS,
  type PasskeyLogin,
} from '@amizu/contract';
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { and, asc, eq, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { passkeys, usedChallenges, users } from '../db/schema.ts';
import type { Challenge } from './challenge.ts';
import { fromBase64Url, toBase64Url } from './secrets.ts';

/** パスキーを使えるドメイン。`PASSKEY_ORIGINS` は、コンマで区切った `https://…` */
export function relyingParty({ PASSKEY_ORIGINS }: Pick<Env, 'PASSKEY_ORIGINS'>) {
  const origins = PASSKEY_ORIGINS.split(',');
  return { rpId: new URL(origins[0] ?? '').hostname, origins };
}

const expected = (env: Env, { value }: Challenge) => {
  const { rpId, origins } = relyingParty(env);
  return {
    expectedChallenge: value,
    expectedOrigin: origins,
    expectedRPID: rpId,
    requireUserVerification: true,
  };
};

/** 別のサイトの枠の中で作った応答か。SimpleWebAuthn は、枠の外の origin があるときしか断らない */
const isFramed = (clientDataJSON: string) => {
  const text = new TextDecoder().decode(fromBase64Url(clientDataJSON));
  return (JSON.parse(text) as { crossOrigin?: unknown }).crossOrigin === true;
};

/** 登録の応答を確かめ、公開鍵と回数を返す */
export async function verifyNewPasskey(
  env: Env,
  { id, clientDataJSON, attestationObject }: AddPasskey,
  challenge: Challenge,
): Promise<{ publicKey: string; signCount: number } | null> {
  try {
    if (isFramed(clientDataJSON)) return null;
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      ...expected(env, challenge),
      supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
      response: {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: { clientDataJSON, attestationObject },
      },
    });
    // 名乗った ID が、認証器が作ったものと同じか
    if (!verified || registrationInfo.credential.id !== id) return null;
    const { publicKey, counter } = registrationInfo.credential;
    return { publicKey: toBase64Url(publicKey), signCount: counter };
  } catch {
    // 例外には受け取った値が入るので、捨てる
    return null;
  }
}

/** ログインの応答を確かめ、だれのパスキーかと、新しい回数を返す */
export async function verifyPasskey(
  env: Env,
  { id, clientDataJSON, authenticatorData, signature, userHandle }: PasskeyLogin,
  challenge: Challenge,
): Promise<{ userId: string; email: string; signCount: number } | null> {
  const [known] = await drizzle(env.DB)
    .select({ userId: users.id, email: users.email, publicKey: passkeys.publicKey })
    .from(passkeys)
    .innerJoin(users, eq(users.id, passkeys.userId))
    .where(eq(passkeys.id, id));
  if (!known) return null;
  try {
    if (isFramed(clientDataJSON)) return null;
    if (new TextDecoder().decode(fromBase64Url(userHandle)) !== known.userId) return null;
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      ...expected(env, challenge),
      // 回数は、書く文の条件で比べる (usePasskey)
      credential: { id, publicKey: fromBase64Url(known.publicKey), counter: 0 },
      response: {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: { clientDataJSON, authenticatorData, signature, userHandle },
      },
    });
    if (!verified) return null;
    return {
      userId: known.userId,
      email: known.email,
      signCount: authenticationInfo.newCounter,
    };
  } catch {
    return null;
  }
}

/** challenge を使用済みにする。もう使われていれば false */
export async function spendChallenge(
  d1: D1Database,
  { value, expiresAt }: Challenge,
): Promise<boolean> {
  // サーバーの間で時計が少しずれていても、期限の前に忘れないように、1 分長く残す
  const spent = await drizzle(d1)
    .insert(usedChallenges)
    .values({ value, expiresAt: expiresAt + 60_000 })
    .onConflictDoNothing()
    .returning({ value: usedChallenges.value });
  return spent.length > 0;
}

/** 使った日と回数を残す。回数が進んでいなければ、写されたパスキーとみなして false を返す */
export async function usePasskey(
  d1: D1Database,
  id: string,
  signCount: number,
  now: number,
): Promise<boolean> {
  const used = await drizzle(d1)
    .update(passkeys)
    .set({ signCount, lastUsedAt: now })
    .where(
      and(
        eq(passkeys.id, id),
        // 数えない認証器は、いつも 0 を返す
        or(
          sql`${signCount} > ${passkeys.signCount}`,
          sql`${signCount} + ${passkeys.signCount} = 0`,
        ),
      ),
    )
    .returning({ id: passkeys.id });
  return used.length > 0;
}

const FIELDS = {
  id: passkeys.id,
  device: passkeys.device,
  createdAt: passkeys.createdAt,
  lastUsedAt: passkeys.lastUsedAt,
};

export const passkeysOf = (d1: D1Database, userId: string): Promise<Passkey[]> =>
  drizzle(d1)
    .select(FIELDS)
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(asc(passkeys.createdAt), passkeys.id);

/** 数の上限を 1 文の中で確かめて足す。同じ ID があるか、上限に届いていれば null */
export async function insertPasskey(
  d1: D1Database,
  row: Omit<typeof passkeys.$inferSelect, 'lastUsedAt'>,
): Promise<Passkey | null> {
  const added = await drizzle(d1).all(sql`
    INSERT INTO passkeys (id, user_id, public_key, sign_count, device, created_at)
    SELECT ${row.id}, ${row.userId}, ${row.publicKey}, ${row.signCount}, ${row.device},
      ${row.createdAt}
    WHERE (SELECT count(*) FROM passkeys WHERE user_id = ${row.userId}) < ${LOGIN.passkeys}
    ON CONFLICT DO NOTHING
    RETURNING id`);
  const { id, device, createdAt } = row;
  return added.length > 0 ? { id, device, createdAt, lastUsedAt: null } : null;
}

const ownPasskey = (userId: string, id: string) =>
  and(eq(passkeys.id, id), eq(passkeys.userId, userId));

export async function hasPasskey(d1: D1Database, userId: string, id: string): Promise<boolean> {
  const found = await drizzle(d1)
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(ownPasskey(userId, id));
  return found.length > 0;
}

export async function deletePasskey(d1: D1Database, userId: string, id: string): Promise<void> {
  await drizzle(d1).delete(passkeys).where(ownPasskey(userId, id));
}
