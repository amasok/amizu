import type { MouseEvent, ReactNode } from 'react';
import { goBack, goTo } from './path.ts';

/** アプリの中のリンク。新しいタブで開く操作は、ブラウザに任せる */
export function Link(props: { to: string; className?: string; children: ReactNode }) {
  const follow = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    goTo(props.to);
  };
  return (
    <a href={props.to} className={props.className} onClick={follow}>
      {props.children}
    </a>
  );
}

export const Header = ({ title, back }: { title: string; back?: string }) => (
  <header>
    {back !== undefined && (
      <button
        type="button"
        aria-label="戻る"
        onClick={() => {
          goBack(back);
        }}
      >
        ←
      </button>
    )}
    <h1>{title}</h1>
  </header>
);

export const Loading = () => <p role="status">読み込んでいます…</p>;

export const LoadFailed = ({ message, retry }: { message: string; retry: () => void }) => (
  <div role="alert">
    <p>{message}</p>
    <div className="row">
      <button type="button" onClick={retry}>
        もう一度読み込む
      </button>
      <Link to="/">一覧へ</Link>
    </div>
  </div>
);
