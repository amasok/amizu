import { useEffect, useRef, useState } from 'react';
import { ApiError, messageOf } from './api.ts';
import { Icon } from './icons.tsx';
import { useOffline } from './offline/connection.ts';
import { Alert, OfflineNote } from './parts.tsx';
import { cancelPasskey, PasskeyError, registerPasskey } from './passkey.ts';

/** この端末のパスキーを登録する画面。初めてのログインの後と、設定から開く */
export function AddPasskey(props: {
  onDone: () => void;
  onLater: () => void;
  /** ログインから時間がたっているときに、し直してもらう。できたら true */
  loginAgain?: () => Promise<boolean>;
}) {
  const [message, setMessage] = useState('');
  const isOffline = useOffline();
  /** 何回目の操作か。端末の窓が閉じたことに気づけなくても、押し直せるようにする */
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current = -1;
      cancelPasskey();
    },
    [],
  );

  const register = async () => {
    const attempt = ++latest.current;
    setMessage('');
    let failure = '';
    try {
      await registerPasskey(() => attempt === latest.current);
    } catch (error) {
      failure = error instanceof PasskeyError ? error.message : messageOf(error);
      const old = error instanceof ApiError && error.code === 'login_again';
      if (old && attempt === latest.current && (await props.loginAgain?.())) {
        failure = 'ログインできました。もう一度「パスキーを登録」を押してください。';
      }
    }
    if (attempt !== latest.current) return;
    if (failure) setMessage(failure);
    else props.onDone();
  };

  return (
    <>
      <main className="welcome passkey">
        <span className="key-mark">
          <Icon name="key" size={60} />
        </span>
        <h1>
          次からは、顔や指紋で
          <br />
          ログインできます
        </h1>
        <p>
          この端末にパスキーを登録すると、
          <br />
          メールの番号を待たずに入れます。
        </p>
      </main>
      <footer>
        {message && <Alert>{message}</Alert>}
        <OfflineNote>パスキーの登録は、つながってからできます。</OfflineNote>
        <button
          type="button"
          className="button"
          disabled={isOffline}
          onClick={() => void register()}
        >
          パスキーを登録
        </button>
        <button type="button" className="button secondary" onClick={props.onLater}>
          あとで
        </button>
      </footer>
    </>
  );
}
