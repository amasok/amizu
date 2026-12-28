import type { Work } from '@amizu/contract';
import { useState } from 'react';
import { ConfirmSheet } from '../confirm-sheet.tsx';
import { Icon } from '../icons.tsx';
import { Header, Link, LoadFailed, Loading } from '../parts.tsx';
import { goTo } from '../path.ts';
import { type LoadedPattern, loadWorkAndPattern, patternKey } from '../pattern-data.ts';
import { patternBase, Unreadable } from '../pattern-view.tsx';
import { useLoaded } from '../use-loaded.ts';
import { Compare } from './compare.tsx';

/** 写真と立体を見比べて、よければ確定する。@param number 省くと、いちばん新しい版 */
export function ComparePage({ id, number }: { id: string; number: number | undefined }) {
  const { result, retry } = useLoaded(loadWorkAndPattern, patternKey(id, number));
  if (result.state === 'ready' && result.value.loaded) {
    return <Ready work={result.value.work} loaded={result.value.loaded} onReload={retry} />;
  }
  return (
    <>
      <Header title="見比べる" back={`/works/${id}`} />
      <main>
        {result.state === 'loading' ? (
          <Loading />
        ) : result.state === 'failed' ? (
          <LoadFailed message={result.message} retry={retry} />
        ) : (
          <p>まだ編み図がありません。</p>
        )}
      </main>
    </>
  );
}

function Ready(props: { work: Work; loaded: LoadedPattern; onReload: () => void }) {
  const { work, loaded } = props;
  const { version, pattern } = loaded;
  const { number } = version;
  const [isAsking, setAsking] = useState(false);
  const latest = work.latestVersion?.number ?? number;
  const base = patternBase(work.id, number, latest);
  const pathOfPattern = number === latest ? `${base}/pattern` : base;
  /** 前の版を見ている間と、読めない編み図では、確定させない */
  const canConfirm = work.status === 'reviewing' && number === latest && pattern !== null;
  return (
    <>
      <Header title="見比べる" note={work.name} back={`${base}/3d`}>
        <Link to={`/works/${work.id}/versions`} className="version-link">
          <Icon name="clock" size={18} />版 {number}
        </Link>
      </Header>
      <main className="comparing">
        {pattern ? <Compare work={work} pattern={pattern} /> : <Unreadable />}
      </main>
      <footer>
        {canConfirm ? (
          <button
            type="button"
            className="button"
            onClick={() => {
              setAsking(true);
            }}
          >
            これで確定
          </button>
        ) : (
          <Link to={pathOfPattern} className="button secondary">
            編み図を見る
          </Link>
        )}
      </footer>
      {isAsking && (
        <ConfirmSheet
          work={work}
          number={number}
          cancel="まだ見比べる"
          onConfirmed={() => {
            goTo(`/works/${work.id}/pattern`, { replace: true });
          }}
          onReload={() => {
            setAsking(false);
            props.onReload();
          }}
          onClose={() => {
            setAsking(false);
          }}
        />
      )}
    </>
  );
}
