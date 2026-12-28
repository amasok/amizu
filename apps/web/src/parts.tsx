import type { MouseEvent, ReactNode } from 'react';
import { Icon } from './icons.tsx';
import { useOffline } from './offline/connection.ts';
import { goBack, goTo } from './path.ts';

/** アプリの中のリンク。新しいタブで開く操作は、ブラウザに任せる */
export function Link(props: {
  to: string;
  replace?: boolean;
  className?: string;
  label?: string;
  current?: boolean;
  /** 行き先の画面で通信が要る。圏外では押せなくする */
  online?: boolean;
  children: ReactNode;
}) {
  const isStopped = useOffline() && props.online === true;
  const follow = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    goTo(props.to, { replace: props.replace ?? false });
  };
  if (isStopped) {
    return (
      <a role="link" aria-disabled="true" className={props.className} aria-label={props.label}>
        {props.children}
      </a>
    );
  }
  return (
    <a
      href={props.to}
      className={props.className}
      aria-label={props.label}
      aria-current={props.current}
      onClick={follow}
    >
      {props.children}
    </a>
  );
}

export const Header = (props: {
  title: string;
  note?: string;
  back: string;
  /** 途中でやめる画面では、矢印ではなく × にする */
  close?: boolean;
  children?: ReactNode;
}) => (
  <header className="bar">
    <button
      type="button"
      className="icon-button"
      aria-label={props.close ? '閉じる' : '戻る'}
      onClick={() => {
        goBack(props.back);
      }}
    >
      <Icon name={props.close ? 'close' : 'back'} />
    </button>
    <div>
      <h1>{props.title}</h1>
      {props.note && <small>{props.note}</small>}
    </div>
    {props.children}
  </header>
);

/** 圏外の間だけ出す、操作を押せないわけ */
export const OfflineNote = ({ children }: { children: ReactNode }) =>
  useOffline() ? <small className="offline-note">{children}</small> : null;

export const Loading = () => <p role="status">読み込んでいます…</p>;

/** 知らせ。`title` で何が起きたか、中身でどうすればよいかを書く */
export const Alert = ({ title, children }: { title?: string; children: ReactNode }) => (
  <div className="alert" role="alert">
    <Icon name="warning" />
    <div>
      {title && <strong>{title}</strong>}
      {children}
    </div>
  </div>
);

export const LoadFailed = ({ message, retry }: { message: string; retry: () => void }) => (
  <>
    <Alert>{message}</Alert>
    <button type="button" className="button secondary" onClick={retry}>
      もう一度読み込む
    </button>
    <Link to="/">一覧へ</Link>
  </>
);

/** 編み目の飾り */
const STITCHES = Array.from(
  { length: 22 },
  (_, index) => `M${(2 + index * 16.27).toFixed(1)} 2l6.1 11l6.2 -11`,
).join('');
export const Stitches = () => (
  <svg className="stitches" aria-hidden="true" viewBox="0 0 358 16">
    <path d={STITCHES} />
  </svg>
);
