import type { ReactNode } from 'react';
import { Alert, Header, Loading } from './parts.tsx';
import { useLoaded } from './use-loaded.ts';

// 最初の画面を軽くするために、開いたときに初めて読み込むもの
/** 立体の画面。Three.js が入るので大きい */
export const loadSolid = () => import('./solid/index.ts');
export const loadPrint = () => import('./print.tsx');

/** `load` を読み込んでから、`children` を出す */
export function WithModule<T>(props: {
  load: () => Promise<T>;
  /** 画面の全部を読み込むときの、待っている間の見出しと戻る先 */
  page?: { title: string; back: string };
  children: (module: T) => ReactNode;
}) {
  const { result, retry } = useLoaded(props.load);
  if (result.state === 'ready') return props.children(result.value);
  const waiting = result.state === 'loading' ? <Loading /> : <Failed retry={retry} />;
  if (!props.page) return waiting;
  return (
    <>
      <Header {...props.page} />
      <main>{waiting}</main>
    </>
  );
}

const Failed = ({ retry }: { retry: () => void }) => (
  <>
    <Alert title="画面を読み込めませんでした">
      通信を確かめてください。直らなければ、画面を読み込み直してください。
    </Alert>
    <button type="button" className="button secondary" onClick={retry}>
      もう一度読み込む
    </button>
  </>
);
