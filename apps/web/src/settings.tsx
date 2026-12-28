import { LOGIN, type Passkey, type Token, TOKEN } from '@amizu/contract';
import { useState } from 'react';
import { AddPasskey } from './add-passkey.tsx';
import { getSettings, logoutOthers, messageOf, removePasskey, revokeToken } from './api.ts';
import { Icon } from './icons.tsx';
import { DEVICES, SCOPES } from './labels.ts';
import { Alert, Header, Link, LoadFailed, Loading } from './parts.tsx';
import { canUsePasskeys } from './passkey.ts';
import { goBack } from './path.ts';
import { bytesText, passkeyText, tokenText } from './settings-text.ts';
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
  const { email, tokens, passkeys, photoStorage } = result.value;
  return (
    <>
      <Header title="設定" back="/" />
      <main>
        <h2>つないでいるエージェント</h2>
        <Tokens
          tokens={tokens}
          onRevoked={(revoked) => {
            setValue({ ...result.value, tokens: tokens.filter(({ id }) => id !== revoked) });
          }}
        />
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
        <LogoutOthers />
        <LogoutButton />
      </main>
    </>
  );
}

function Tokens(props: { tokens: Token[]; onRevoked: (id: string) => void }) {
  const { tokens } = props;
  const [revoking, setRevoking] = useState<Token | null>(null);
  const [now] = useState(Date.now);
  const usable = tokens.filter(({ expiresAt }) => expiresAt > now);
  return (
    <>
      <ul className="tokens">
        {tokens.map((token) => {
          const { used, expiry, soon } = tokenText(token, now);
          return (
            <li key={token.id}>
              <span>
                <strong>{token.name}</strong>
                <small>{SCOPES[token.scope]}</small>
                <small>
                  {used}、{soon ? <strong className="soon">{expiry}</strong> : expiry}
                </small>
              </span>
              <button
                type="button"
                className="button remove"
                aria-label={`${token.name}を止める`}
                onClick={() => {
                  setRevoking(token);
                }}
              >
                止める
              </button>
            </li>
          );
        })}
      </ul>
      {usable.length < TOKEN.perPerson ? (
        <Link to="/settings/agent" className="button">
          <Icon name="plus" />
          エージェントをつなぐ
        </Link>
      ) : (
        <small>
          つなげるのは {TOKEN.perPerson} つまでです。足すときは、使わないものを止めてください。
        </small>
      )}
      {revoking && (
        <Confirm
          label="エージェントを止める確認"
          title={`「${revoking.name}」を止めますか`}
          text="このエージェントは、すぐに作品を読めなくなります。もう一度つなぐには、新しいトークンを作ります。"
          action="止める"
          run={() => revokeToken(revoking.id)}
          onDone={() => {
            setRevoking(null);
            props.onRevoked(revoking.id);
          }}
          onClose={() => {
            setRevoking(null);
          }}
        />
      )}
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
        <Confirm
          label="パスキーを外す確認"
          title={`「${DEVICES[removing.device]}」を外しますか`}
          text="このパスキーではログインできなくなります。端末に残ったパスキーは、端末の設定から消せます。"
          action="外す"
          run={() => removePasskey(removing.id)}
          onDone={() => {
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

/** 取り消せない操作の前に、もう一度確かめる窓 */
function Confirm(props: {
  label: string;
  title: string;
  text: string;
  action: string;
  run: () => Promise<void>;
  onDone: () => void;
  onClose: () => void;
}) {
  const { onClose } = props;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const confirm = async () => {
    setBusy(true);
    setMessage('');
    try {
      await props.run();
      props.onDone();
    } catch (error) {
      setMessage(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <Sheet label={props.label} busy={busy} onClose={onClose}>
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      {message && <Alert>{message}</Alert>}
      <button
        type="button"
        className="button danger"
        disabled={busy}
        onClick={() => void confirm()}
      >
        {props.action}
      </button>
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
        やめる
      </button>
    </Sheet>
  );
}

/** なくした端末や、置いてきた端末のログインを切る */
function LogoutOthers() {
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <>
      <button
        type="button"
        className="button secondary"
        onClick={() => {
          setDone(false);
          setAsking(true);
        }}
      >
        ほかの端末をログアウト
      </button>
      {done && <small role="status">ほかの端末をログアウトしました。</small>}
      {asking && (
        <Confirm
          label="ほかの端末をログアウトする確認"
          title="ほかの端末をログアウトしますか"
          text="この端末のほかは、もう一度ログインするまで使えなくなります。つないでいるエージェントと、パスキーはそのままです。"
          action="ログアウトする"
          run={logoutOthers}
          onDone={() => {
            setAsking(false);
            setDone(true);
          }}
          onClose={() => {
            setAsking(false);
          }}
        />
      )}
    </>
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
