import { emailSchema, LOGIN, type Session } from '@amizu/contract';
import { type ReactNode, type SubmitEvent, useEffect, useRef, useState } from 'react';
import { AddPasskey } from './add-passkey.tsx';
import { checkCode, messageOf, requestCode } from './api.ts';
import { Icon } from './icons.tsx';
import { Alert, Stitches } from './parts.tsx';
import { cancelPasskey, canUsePasskeys, loginWithPasskey, PasskeyError } from './passkey.ts';
import { readSentCode, type SentCode, writeSentCode } from './sent-code.ts';

/** もう一度送れるようになるまでの時間 (秒) */
const RESEND_AFTER = 60;

/**
 * ログインの画面。番号を送った後は、メールのアプリへ移る間に画面が読み直されても、番号の入力に戻る
 */
export function Login(props: {
  onLogin: (session: Session) => void;
  /** 使っている途中で出すときの説明。出したときは、終わったらすぐに元の画面へ戻す */
  notice?: ReactNode;
  /** メールアドレスの欄に、初めから入れておくもの */
  email?: string;
}) {
  const { onLogin, notice, email = '' } = props;
  const [sent, setSent] = useState(readSentCode);
  /** 番号で入れて、パスキーを勧めている人 */
  const [entered, setEntered] = useState<Session | null>(null);

  if (entered) {
    return (
      <AddPasskey
        onDone={() => {
          onLogin({ ...entered, hasPasskey: true });
        }}
        onLater={() => {
          onLogin(entered);
        }}
      />
    );
  }
  const remember = (next: SentCode | null) => {
    writeSentCode(next);
    setSent(next);
  };
  if (sent) {
    return (
      <EnterCode
        sent={sent}
        onResend={remember}
        onBack={() => {
          remember(null);
        }}
        onLogin={(session) => {
          writeSentCode(null);
          if (!notice && canUsePasskeys && !session.hasPasskey) setEntered(session);
          else onLogin(session);
        }}
      />
    );
  }
  return (
    <Start
      notice={notice}
      email={email}
      onSent={remember}
      onLogin={(session) => {
        writeSentCode(null);
        onLogin(session);
      }}
    />
  );
}

function Start(props: {
  notice: ReactNode;
  email: string;
  onSent: (sent: SentCode) => void;
  onLogin: (session: Session) => void;
}) {
  const [email, setEmail] = useState(props.email);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  /** 何回目のパスキーの操作か。端末の窓が閉じたことに気づけなくても、ほかの操作を止めない */
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current = -1;
      cancelPasskey();
    },
    [],
  );

  const enterByPasskey = async () => {
    const attempt = ++latest.current;
    setMessage('');
    try {
      const session = await loginWithPasskey(() => attempt === latest.current);
      if (attempt === latest.current) props.onLogin(session);
    } catch (error) {
      if (attempt !== latest.current) return;
      setMessage(error instanceof PasskeyError ? error.message : messageOf(error));
    }
  };
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (sending) return;
    latest.current += 1;
    cancelPasskey();
    const address = emailSchema.safeParse(email);
    if (!address.success) {
      setMessage('メールアドレスを確かめてください。');
      return;
    }
    setMessage('');
    setSending(true);
    try {
      await requestCode(address.data);
      props.onSent({ email: address.data, sentAt: Date.now() });
    } catch (error) {
      setMessage(messageOf(error));
      setSending(false);
    }
  };

  return (
    <>
      <header className="top hero">
        {!props.notice && <img src="/bear.svg" alt="" width={190} height={190} />}
        <h1>amizu</h1>
        <p>写真から、編み図をつくる</p>
        <Stitches />
      </header>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <main className="login">
          {props.notice}
          {message && <Alert>{message}</Alert>}
          {canUsePasskeys && (
            <>
              <button type="button" className="button" onClick={() => void enterByPasskey()}>
                <Icon name="key" />
                パスキーでログイン
              </button>
              <p className="or">または、メールに届く番号で</p>
            </>
          )}
          <label className="field">
            メールアドレス
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
          </label>
          <button type="submit" className="button secondary" disabled={sending}>
            <Icon name="mail" />
            {sending ? '送っています…' : '番号を送る'}
          </button>
        </main>
      </form>
    </>
  );
}

/** 全角の数字と、間の空白も受け付ける */
const digitsOf = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[^0-9]/g, '')
    .slice(0, LOGIN.codeDigits);
const grouped = (digits: string) => digits.replace(/^(.{3})(.+)$/, '$1 $2');

function EnterCode(props: {
  sent: SentCode;
  onResend: (sent: SentCode) => void;
  onBack: () => void;
  onLogin: (session: Session) => void;
}) {
  const { sent } = props;
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const left = useCountdown(sent.sentAt + RESEND_AFTER * 1000);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(messageOf(error));
    }
    setBusy(false);
  };
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (code.length < LOGIN.codeDigits) {
      setMessage(`${String(LOGIN.codeDigits)} 桁の番号を入れてください。`);
      return;
    }
    void run(async () => {
      props.onLogin(await checkCode(sent.email, code));
    });
  };
  const resend = () =>
    run(async () => {
      await requestCode(sent.email);
      setCode('');
      props.onResend({ ...sent, sentAt: Date.now() });
    });

  return (
    <>
      <header className="bar">
        <button type="button" className="icon-button" aria-label="戻る" onClick={props.onBack}>
          <Icon name="back" />
        </button>
        <h1>番号を入力</h1>
      </header>
      <form onSubmit={submit} noValidate>
        <main>
          <p className="address">
            <strong>{sent.email}</strong> に {LOGIN.codeDigits} 桁の番号を送りました。
            {LOGIN.codeMinutes} 分のあいだ、このブラウザでだけ使えます。
          </p>
          <label className="field code">
            番号
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              value={grouped(code)}
              onChange={(event) => {
                setCode(digitsOf(event.target.value));
              }}
            />
          </label>
          {message && <Alert>{message}</Alert>}
          <button type="submit" className="button" disabled={busy}>
            ログイン
          </button>
          <small className="help">
            届かないときは、迷惑メールのフォルダを見るか、入力したアドレスを確かめてください。続けて何度も送ると、しばらく届かなくなります。
          </small>
          <button
            type="button"
            className="button secondary"
            disabled={busy || left > 0}
            onClick={() => void resend()}
          >
            もう一度送る{left > 0 && `（あと ${String(left)} 秒）`}
          </button>
        </main>
      </form>
    </>
  );
}

/** `end` までの残りの秒 */
function useCountdown(end: number): number {
  const [now, setNow] = useState(Date.now);
  const left = Math.min(RESEND_AFTER, Math.max(0, Math.ceil((end - now) / 1000)));
  const running = left > 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [running, end]);
  return left;
}
