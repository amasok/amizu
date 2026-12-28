import type { Version, Work } from '@amizu/contract';
import { useState } from 'react';
import { getWork, listVersions } from './api.ts';
import { ConfirmSheet } from './confirm-sheet.tsx';
import { useOffline } from './offline/connection.ts';
import { Header, Link, LoadFailed, Loading, OfflineNote } from './parts.tsx';
import { goBackTo } from './path.ts';
import { momentText, writerText } from './pattern-text.ts';
import { useLoaded } from './use-loaded.ts';

const load = async (id: string) => {
  const [work, versions] = await Promise.all([getWork(id), listVersions(id)]);
  return { work, versions };
};

export function Versions({ id }: { id: string }) {
  const { result, retry } = useLoaded(load, id);
  const back = `/works/${id}/pattern`;
  if (result.state !== 'ready') {
    return (
      <>
        <Header title="版の履歴" back={back} />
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
  const { work, versions } = result.value;
  return (
    <>
      <Header title="版の履歴" note={work.name} back={back} />
      <main className="versions">
        {versions.length === 0 && <p>まだ編み図がありません。</p>}
        <ol>
          {versions.map((version, index) => (
            <Item key={version.number} workId={id} version={version} isLatest={index === 0} />
          ))}
        </ol>
      </main>
      <ConfirmLatest work={work} latest={versions[0]} onReload={retry} />
    </>
  );
}

function Item(props: { workId: string; version: Version; isLatest: boolean }) {
  const { version, isLatest } = props;
  const [now] = useState(Date.now);
  const number = String(version.number);
  return (
    <li>
      <span className="number">{number}</span>
      <div>
        <span className="written">
          <small>
            {writerText(version)}、{momentText(version.createdAt, now)}
          </small>
          {isLatest && <span className="badge current">いまの版</span>}
          {version.confirmedAt !== null && <span className="badge confirmed">確定</span>}
        </span>
        <p>{version.reason}</p>
        <Link
          to={
            isLatest
              ? `/works/${props.workId}/pattern`
              : `/works/${props.workId}/versions/${number}`
          }
          label={`版 ${number} を見る`}
        >
          この版を見る
        </Link>
      </div>
    </li>
  );
}

function ConfirmLatest(props: { work: Work; latest: Version | undefined; onReload: () => void }) {
  const { work, latest } = props;
  const [asking, setAsking] = useState(false);
  const isOffline = useOffline();
  if (latest?.confirmedAt !== null) return null;
  return (
    <>
      <footer>
        <OfflineNote>確定は、つながってからできます。</OfflineNote>
        <button
          type="button"
          className="button"
          disabled={isOffline}
          onClick={() => {
            setAsking(true);
          }}
        >
          版 {latest.number} を確定する
        </button>
      </footer>
      {asking && (
        <ConfirmSheet
          work={work}
          number={latest.number}
          onConfirmed={() => {
            // 前の版の画面から来ていても、確定した版を見せる
            goBackTo(`/works/${work.id}/pattern`);
          }}
          onReload={props.onReload}
          onClose={() => {
            setAsking(false);
          }}
        />
      )}
    </>
  );
}
