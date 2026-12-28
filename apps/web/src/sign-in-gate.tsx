import type { Session } from '@amizu/contract';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { checkSession, getSession, logout, type Lost, onLoggedOut } from './api.ts';
import { Login } from './login.tsx';
import { isWriting, OfflineBand } from './offline-band.tsx';
import { useConnection } from './offline/connection.ts';
import { keepCopies } from './offline/keep.ts';
import { watchConnection } from './offline/watch.ts';
import { Alert, Loading } from './parts.tsx';
import { useLoaded } from './use-loaded.ts';

/** ログインの画面を、いまの画面に重ねて出すわけ */
type Reason = Lost | 'old';

const NOTICES: Record<Reason, { title: string; text: string }> = {
  unauthorized: {
    title: 'ログインが切れました',
    text: '入力したものは残っています。',
  },
  other_user: {
    title: 'ほかの人に替わっています',
    text: '別のタブで、ほかの人がログインしました。ここからは保存していません。入力したものは残っています。',
  },
  old: {
    title: 'もう一度ログインしてください',
    text: 'パスキーを足すのと、エージェントをつなぐのは、ログインしてから 10 分までです。',
  },
};

interface SignIn {
  logout: () => Promise<void>;
  /** ログインし直してもらう。同じ人でログインできたら true */
  loginAgain: () => Promise<boolean>;
}
const SignInContext = createContext<SignIn | null>(null);
export function useSignIn(): SignIn {
  const value = useContext(SignInContext);
  if (!value) throw new Error('SignInGate の外');
  return value;
}

// 圏外では、別のタブはサーバーから断られないので、ログアウトをタブの間で伝える
const LOGOUT = 'amizu-logout';
function tellLogout(): void {
  const channel = new BroadcastChannel(LOGOUT);
  channel.postMessage(LOGOUT);
  channel.close();
}
function onLogoutElsewhere(listener: () => void): () => void {
  const channel = new BroadcastChannel(LOGOUT);
  channel.onmessage = listener;
  return () => {
    channel.close();
  };
}

/** ログインしていなければ、どのパスでもログインの画面を出す */
export function SignInGate({ children }: { children: ReactNode }) {
  const { result, retry, setValue } = useLoaded(getSession, '', { keep: true });
  const { round } = useConnection();
  const isSignedIn = result.state === 'ready' && result.value !== null;
  // ログインの前は、圏外で押されたログアウトを、つながったときに伝えるためにも確かめる
  useEffect(() => watchConnection(isSignedIn ? checkSession : getSession), [isSignedIn]);
  // 確かめられずに止まっていたら、つながったときに始め直す
  const start = useEffectEvent(() => {
    if (result.state === 'failed') retry();
  });
  useEffect(() => {
    if (round > 0) start();
  }, [round]);
  if (result.state === 'loading') {
    return (
      <main>
        <Loading />
      </main>
    );
  }
  if (result.state === 'failed') {
    return (
      <>
        <OfflineBand />
        <main>
          <Alert>{result.message}</Alert>
          <button type="button" className="button secondary" onClick={retry}>
            もう一度読み込む
          </button>
        </main>
      </>
    );
  }
  if (!result.value) {
    return (
      <>
        <OfflineBand />
        <Login onLogin={setValue} />
      </>
    );
  }
  return (
    <SignedIn session={result.value} onChange={setValue}>
      {children}
    </SignedIn>
  );
}

function SignedIn(props: {
  session: Session;
  onChange: (session: Session) => void;
  children: ReactNode;
}) {
  const { session, onChange } = props;
  const [reason, setReason] = useState<Reason | null>(null);
  const waiting = useRef<PromiseWithResolvers<boolean> | null>(null);

  /** 同時にいくつ切れても、画面は 1 つだけ出して、みんなで結果を待つ */
  const ask = useCallback((why: Reason) => {
    waiting.current ??= Promise.withResolvers<boolean>();
    setReason((before) => before ?? why);
    return waiting.current.promise;
  }, []);
  useEffect(() => onLoggedOut(ask), [ask]);
  useEffect(keepCopies, []);
  useEffect(
    () =>
      onLogoutElsewhere(() => {
        // 書きかけの入力だけは残し、上にログインの画面を重ねる
        if (isWriting(window.location.pathname)) void ask('unauthorized');
        else window.location.replace('/');
      }),
    [ask],
  );

  const finish = (next: Session | null) => {
    const same = next?.userId === session.userId;
    waiting.current?.resolve(same);
    waiting.current = null;
    if (next && !same) {
      // 別の人なら、前の人の画面も、途中の操作も残さない
      window.location.reload();
      return;
    }
    setReason(null);
    if (next) onChange(next);
  };

  return (
    <SignInContext
      value={{
        logout: async () => {
          await logout(tellLogout);
          tellLogout();
          // 途中の操作も残さないように、画面ごと読み込み直す
          window.location.replace('/');
        },
        loginAgain: () => ask('old'),
      }}
    >
      <OfflineBand />
      {props.children}
      {reason && <LoginOver reason={reason} email={session.email} onFinish={finish} />}
    </SignInContext>
  );
}

/** 下の画面を残したまま、全体を覆って出す。開いている窓よりも上に出すために dialog にする */
function LoginOver(props: {
  reason: Reason;
  /** いま下に残している画面の人 */
  email: string;
  onFinish: (session: Session | null) => void;
}) {
  const { email, onFinish } = props;
  const { title, text } = NOTICES[props.reason];
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="login-over"
      aria-label="ログイン"
      onCancel={(event) => {
        event.preventDefault();
        onFinish(null);
      }}
    >
      <div>
        <Login
          onLogin={onFinish}
          email={email}
          notice={
            <Alert title={title}>
              <p>
                {text}
                {email}{' '}
                でログインすると、続きから使えます。ほかのアドレスで入ると、入力したものは消えます。
              </p>
            </Alert>
          }
        />
        <footer>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              onFinish(null);
            }}
          >
            ログインせずに戻る
          </button>
        </footer>
      </div>
    </dialog>
  );
}
