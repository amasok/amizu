import type { Status, WorkSummary } from '@amizu/contract';
import { useState } from 'react';
import { listWorks, photoUrl } from './api.ts';
import { Icon } from './icons.tsx';
import { SOURCE_KINDS, STATUSES } from './labels.ts';
import { Link, LoadFailed, Loading } from './parts.tsx';
import { useLoaded } from './use-loaded.ts';

const FILTERS: [Status | null, string][] = [
  [null, 'すべて'],
  ['waiting', '案待ち'],
  ['reviewing', '確認中'],
  ['confirmed', '確定'],
];

export function WorkList() {
  const { result, retry } = useLoaded(listWorks);
  const [filter, setFilter] = useState<Status | null>(null);
  const works = result.state === 'ready' ? result.value : [];
  const matching = (status: Status | null) =>
    status === null ? works : works.filter((work) => work.status === status);
  return (
    <>
      <header className="top">
        <h1>作品</h1>
        {works.length > 0 && (
          <div className="filters" role="group" aria-label="状態でしぼり込む">
            {FILTERS.map(([status, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={filter === status}
                onClick={() => {
                  setFilter(status);
                }}
              >
                {label} {matching(status).length}
              </button>
            ))}
          </div>
        )}
        <Stitches />
      </header>
      {result.state === 'ready' && works.length === 0 ? (
        <Welcome />
      ) : (
        <main>
          {result.state === 'loading' && <Loading />}
          {result.state === 'failed' && <LoadFailed message={result.message} retry={retry} />}
          {result.state === 'ready' && <Works works={matching(filter)} />}
        </main>
      )}
      <footer>
        <Link to="/works/new" className="button">
          <Icon name="plus" />
          作品を登録
        </Link>
      </footer>
    </>
  );
}

const Works = ({ works }: { works: WorkSummary[] }) =>
  works.length === 0 ? (
    <p>この状態の作品はありません。</p>
  ) : (
    <ul className="works">
      {works.map((work) => (
        <li key={work.id}>
          <Link to={`/works/${work.id}`}>
            <Cover work={work} />
            <span>
              <strong>{work.name}</strong>
              <small>{summaryOf(work)}</small>
              <StatusBadge status={work.status} />
            </span>
            <Icon name="next" size={20} />
          </Link>
        </li>
      ))}
    </ul>
  );

const Cover = ({ work: { id, cover } }: { work: WorkSummary }) =>
  cover === null ? (
    <span className="cover">
      <Icon name="camera" size={32} />
    </span>
  ) : (
    <img className="cover" src={photoUrl(id, cover)} alt="" loading="lazy" />
  );

export const StatusBadge = ({ status }: { status: Status }) => (
  <span className={`badge ${status}`}>{STATUSES[status]}</span>
);

const summaryOf = ({ sourceKind, heightMm, targetHeightMm, mine }: WorkSummary) =>
  [
    SOURCE_KINDS[sourceKind],
    targetHeightMm !== null
      ? `目標 ${String(targetHeightMm)} mm`
      : heightMm !== null && `高さ ${String(heightMm)} mm`,
    !mine && 'ほかの人の作品',
  ]
    .filter(Boolean)
    .join('、');

const Welcome = () => (
  <main className="welcome">
    <img src="/bear.svg" alt="" width={240} height={240} />
    <h2>最初の作品を登録しましょう</h2>
    <p>
      写真と名前だけで始められます。
      <br />
      寸法や糸は後から足せます。
    </p>
  </main>
);

/** 編み目の飾り */
const STITCHES = Array.from(
  { length: 22 },
  (_, index) => `M${(2 + index * 16.27).toFixed(1)} 2l6.1 11l6.2 -11`,
).join('');
const Stitches = () => (
  <svg className="stitches" aria-hidden="true" viewBox="0 0 358 16">
    <path d={STITCHES} />
  </svg>
);
