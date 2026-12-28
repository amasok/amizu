import { LOGIN, type Passkey } from '@amizu/contract';
import { useState } from 'react';
import { AddPasskey } from './add-passkey.tsx';
import { getSettings, messageOf, removePasskey } from './api.ts';
import { Icon } from './icons.tsx';
import { DEVICES } from './labels.ts';
import { Alert, Header, Link, LoadFailed, Loading } from './parts.tsx';
import { canUsePasskeys } from './passkey.ts';
import { goBack } from './path.ts';
import { bytesText, passkeyText } from './settings-text.ts';
import { Sheet } from './sheet.tsx';
import { useSignIn } from './sign-in-gate.tsx';
import { useLoaded } from './use-loaded.ts';

export function Settings() {
  const { result, retry, setValue } = useLoaded(getSettings);
  if (result.state !== 'ready') {
    return (
      <>
        <Header title="設定" back="/" />
        <main>
          {result.state === 'loading' ? (
            <Loading />
          ) : (
            <LoadFailed message={result.message} retry={retry} />
          )}
        </main>
      </>
    );
  }
  const { email, passkeys, photoStorage } = result.value;
  return (
    <>
      <Header title="設定" back="/" />
      <main>
        <section className="storage">
          <h2>写真の置き場所</h2>
          <progress aria-label="使っている量" value={photoStorage.used} max={photoStorage.limit} />
          <p>
            {bytesText(photoStorage.used)} 使っています（{bytesText(photoStorage.limit)}{' '}
            まで、全員の合計）
          </p>
        </section>
        <h2>ログイン</h2>
        <p className="address">{email}</p>
        <Passkeys
          passkeys={passkeys}
          onRemoved={(removed) => {
            setValue({ ...result.value, passkeys: passkeys.filter(({ id }) => id !== removed) });
          }}
        />
        <LogoutButton />
      </main>
    </>
  );
}

function Passkeys(props: { passkeys: Passkey[]; onRemoved: (id: string) => void }) {
  const { passkeys } = props;
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [now] = useState(Date.now);
  return (
    <>
      {passkeys.length > 0 && (
        <ul className="passkeys">
          {passkeys.map((passkey) => (
            <li key={passkey.id}>
              <Icon name="key" />
              <span>
                <strong>{DEVICES[passkey.device]}</strong>
                <small>{passkeyText(passkey, now)}</small>
              </span>
              <button
                type="button"
                className="button remove"
                aria-label={`${DEVICES[passkey.device]}を外す`}
                onClick={() => {
                  setRemoving(passkey);
                }}
              >
                外す
              </button>
            </li>
          ))}
        </ul>
      )}
      {!canUsePasskeys && (
        <small>
          このブラウザは、パスキーに対応していません。メールに届く番号でログインできます。
        </small>
      )}
      {canUsePasskeys && passkeys.length < LOGIN.passkeys && (
        <Link to="/settings/passkey" className="button secondary">
          <Icon name="plus" />
          パスキーを足す
        </Link>
      )}
      {removing && (
        <RemovePasskey
          passkey={removing}
          onRemoved={() => {
            setRemoving(null);
            props.onRemoved(removing.id);
          }}
          onClose={() => {
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}

function RemovePasskey(props: { passkey: Passkey; onRemoved: () => void; onClose: () => void }) {
  const { passkey, onRemoved, onClose } = props;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const remove = async () => {
    setBusy(true);
    setMessage('');
    try {
      await removePasskey(passkey.id);
      onRemoved();
    } catch (error) {
      setMessage(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <Sheet label="パスキーを外す確認" busy={busy} onClose={onClose}>
      <h2>「{DEVICES[passkey.device]}」を外しますか</h2>
      <p>
        このパスキーではログインできなくなります。端末に残ったパスキーは、端末の設定から消せます。
      </p>
      {message && <Alert>{message}</Alert>}
      <button type="button" className="button danger" disabled={busy} onClick={() => void remove()}>
        外す
      </button>
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
        やめる
      </button>
    </Sheet>
  );
}

function LogoutButton() {
  const { logout } = useSignIn();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const leave = async () => {
    setBusy(true);
    setMessage('');
    try {
      await logout();
    } catch (error) {
      setMessage(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <>
      {message && <Alert>{message}</Alert>}
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        onClick={() => void leave()}
      >
        ログアウト
      </button>
    </>
  );
}

export function SettingsPasskey() {
  const { loginAgain } = useSignIn();
  const back = () => {
    goBack('/settings');
  };
  return <AddPasskey onDone={back} onLater={back} loginAgain={loginAgain} />;
}
