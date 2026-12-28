import { type Device, PASSKEY_ALGORITHMS, type Session } from '@amizu/contract';
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
} from '@simplewebauthn/browser';
import { addChallenge, addPasskey, loginChallenge, passkeyLogin } from './api.ts';

/** サーバーの使い捨ての値は 5 分で切れるので、それより短くする */
const TIMEOUT = 3 * 60_000;

/** 対応しないブラウザでは、パスキーのボタンを出さない */
export const canUsePasskeys = browserSupportsWebAuthn();

/** 端末のパスキーの窓を閉じる。別の入り方を選んだときと、画面を離れるときに呼ぶ */
export const cancelPasskey = () => {
  WebAuthnAbortService.cancelCeremony();
};

/** 端末がパスキーを使えなかった。`message` は画面に出す文 */
export class PasskeyError extends Error {}

export async function loginWithPasskey(): Promise<Session> {
  const { challenge, rpId } = await loginChallenge();
  const { id, response } = await attempt(
    startAuthentication({
      optionsJSON: { challenge, rpId, timeout: TIMEOUT, userVerification: 'required' },
    }),
    'パスキーでログインしませんでした。もう一度試すか、メールの番号でログインしてください。',
  );
  const { clientDataJSON, authenticatorData, signature, userHandle = '' } = response;
  return passkeyLogin({ id, clientDataJSON, authenticatorData, signature, userHandle });
}

export async function registerPasskey(): Promise<void> {
  const { challenge, rpId, userId, email, registeredIds } = await addChallenge();
  const { id, response, authenticatorAttachment } = await attempt(
    startRegistration({
      optionsJSON: {
        rp: { id: rpId, name: 'amizu' },
        user: { id: toBase64Url(userId), name: email, displayName: email },
        challenge,
        pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ alg, type: 'public-key' })),
        timeout: TIMEOUT,
        attestation: 'none',
        excludeCredentials: registeredIds.map((registered) => ({
          id: registered,
          type: 'public-key',
        })),
        // アドレスを入れずに入れるように、端末に覚えさせる
        authenticatorSelection: {
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'required',
        },
      },
    }),
    'パスキーを登録しませんでした。もう一度試せます。',
  );
  const { clientDataJSON, attestationObject } = response;
  const device = authenticatorAttachment === 'cross-platform' ? 'key' : deviceOf(navigator);
  await addPasskey({ id, device, clientDataJSON, attestationObject });
}

async function attempt<T>(ceremony: Promise<T>, stopped: string): Promise<T> {
  try {
    return await ceremony;
  } catch (error) {
    if (error instanceof Error && error.name === 'InvalidStateError') {
      throw new PasskeyError('この端末のパスキーは、もう登録してあります。');
    }
    throw new PasskeyError(stopped);
  }
}

export function deviceOf(browser: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): Device {
  const { userAgent, maxTouchPoints } = browser;
  if (/iPhone|Android.+Mobile/.test(userAgent)) return 'phone';
  // iPad の Safari は、Mac と名乗る
  if (/iPad|Android/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) {
    return 'tablet';
  }
  return 'computer';
}

/** ユーザーの ID (UUID) は、文字がそのまま 1 バイトになる */
const toBase64Url = (text: string) =>
  btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
