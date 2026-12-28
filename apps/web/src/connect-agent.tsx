import { type CreatedToken, type Scope, TOKEN, withoutInvisible } from '@amizu/contract';
import { type SubmitEvent, useState } from 'react';
import { ApiError, createToken, messageOf } from './api.ts';
import { Icon } from './icons.tsx';
import { SCOPES } from './labels.ts';
import { useOffline } from './offline/connection.ts';
import { Alert, Header, OfflineNote } from './parts.tsx';
import { goBack } from './path.ts';
import { useSignIn } from './sign-in-gate.tsx';
import { useCopy } from './use-copy.ts';

/** エージェントに渡すトークンを作り、つなぎ方を 1 回だけ見せる */
export function ConnectAgent() {
  const [created, setCreated] = useState<CreatedToken | null>(null);
  return created ? <Connection secret={created.secret} /> : <NewToken onCreated={setCreated} />;
}

const CHOICES: { value: Scope; label: string; note: string }[] = [
  { value: 'read', label: SCOPES.read, note: '作品と写真と編み図を読めます' },
  {
    value: 'write',
    label: SCOPES.write,
    note: '編み図の新しい版も書けます。確定と、作品や写真の変更はできません',
  },
];

function NewToken({ onCreated }: { onCreated: (token: CreatedToken) => void }) {
  const { loginAgain } = useSignIn();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('read');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const isOffline = useOffline();

  const create = async () => {
    const fields = { name: withoutInvisible(name), scope };
    try {
      return await createToken(fields);
    } catch (error) {
      const old = error instanceof ApiError && error.code === 'login_again';
      if (old && (await loginAgain())) return createToken(fields);
      throw error;
    }
  };
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    if (withoutInvisible(name).trim() === '') {
      setMessage('名前を入れてください。');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      onCreated(await create());
    } catch (error) {
      // 作った後に応答だけが届かなかったトークンは、だれにも値が分からないまま残る
      const unsure = error instanceof ApiError && error.code === 'offline';
      const left = '設定の一覧に同じ名前のものができていたら、止めてください。';
      setMessage(messageOf(error) + (unsure ? left : ''));
      setBusy(false);
    }
  };

  return (
    <>
      <Header title="エージェントをつなぐ" back="/settings" />
      <form onSubmit={(event) => void submit(event)} noValidate>
        <main className="connect">
          <label className="field">
            名前
            <input
              type="text"
              autoComplete="off"
              placeholder="チャットのエージェント"
              value={name}
              maxLength={TOKEN.name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </label>
          <fieldset className="scopes">
            <legend>できること</legend>
            {CHOICES.map(({ value, label, note }) => (
              <label key={value}>
                <input
                  type="radio"
                  name="scope"
                  checked={scope === value}
                  onChange={() => {
                    setScope(value);
                  }}
                />
                <span>
                  <strong>{label}</strong>
                  <small>{note}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="note">
            あなたに見えている作品がすべて対象です。編み図を書くと、版の履歴にこの名前が残り、「全員」の作品ではほかの人にも見えます。
            {TOKEN.days} 日で使えなくなります。
          </p>
        </main>
        <footer>
          {message && <Alert>{message}</Alert>}
          <OfflineNote>トークンは、つながってから作れます。</OfflineNote>
          <button type="submit" className="button" disabled={busy || isOffline}>
            {busy ? '作っています…' : 'トークンを作る'}
          </button>
        </footer>
      </form>
    </>
  );
}

function Connection({ secret }: { secret: string }) {
  const url = `${window.location.origin}/mcp`;
  const { message, copy } = useCopy();
  return (
    <>
      <Header title="つなぎ方" back="/settings" close />
      <main className="connect">
        <p>エージェントのコネクタの設定に、次の 2 つを貼ってください。</p>
        <h2>接続先</h2>
        <div className="value with-button">
          <span>{url}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="接続先をコピー"
            onClick={() => void copy(url)}
          >
            <Icon name="copy" />
          </button>
        </div>
        <h2>トークン</h2>
        <p className="value">{secret}</p>
        <button type="button" className="button" onClick={() => void copy(secret)}>
          <Icon name="copy" />
          トークンをコピー
        </button>
        <small role="status">{message}</small>
        <div className="alert once">
          <Icon name="lock" />
          <div>
            <strong>この画面を閉じると、もう見られません</strong>
            なくしたら止めて、新しく作ってください。
          </div>
        </div>
      </main>
      <footer>
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            goBack('/settings');
          }}
        >
          貼り終えた
        </button>
      </footer>
    </>
  );
}
