import type { Work } from '@amizu/contract';
import { useState } from 'react';
import { ConfirmSheet } from './confirm-sheet.tsx';
import { Icon } from './icons.tsx';
import { useOffline } from './offline/connection.ts';
import { Header, Link, LoadFailed, Loading, OfflineNote } from './parts.tsx';
import { goTo } from './path.ts';
import { type LoadedPattern, loadWorkAndPattern, patternKey } from './pattern-data.ts';
import { patternBase, Unreadable } from './pattern-view.tsx';
import { useLoaded } from './use-loaded.ts';
import { loadSolid, WithModule } from './with-module.tsx';

/** 写真と立体を見比べて、違えば直しを頼み、よければ確定する。@param number 省くと、いちばん新しい版 */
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
  const isOffline = useOffline();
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
        {pattern ? (
          <WithModule
            load={loadSolid}
            failed={
              <>
                <p>3D がなくても、写真と編み図を見て確定できます。</p>
                <Link to={pathOfPattern}>編み図を見る</Link>
              </>
            }
          >
            {({ Compare }) => <Compare work={work} pattern={pattern} />}
          </WithModule>
        ) : (
          <Unreadable />
        )}
      </main>
      <footer>
        {canConfirm && <OfflineNote>確定は、つながってからできます。</OfflineNote>}
        <div className="columns">
          <Link
            to={`/works/${work.id}/versions/${String(number)}/fix`}
            className="button secondary"
          >
            直してほしい
          </Link>
          {canConfirm ? (
            <button
              type="button"
              className="button"
              disabled={isOffline}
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
        </div>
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
