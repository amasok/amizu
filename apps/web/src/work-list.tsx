import type { WorkSummary } from '@amizu/contract';
import { listWorks } from './api.ts';
import { dateOf, SOURCE_KINDS, STATUSES } from './labels.ts';
import { Header, Link, LoadFailed, Loading } from './parts.tsx';
import { useLoaded } from './use-loaded.ts';

export function WorkList() {
  const { result, retry } = useLoaded(listWorks);
  return (
    <>
      <Header title="作品" />
      <main>
        {result.state === 'loading' && <Loading />}
        {result.state === 'failed' && <LoadFailed message={result.message} retry={retry} />}
        {result.state === 'ready' && <Works works={result.value} />}
      </main>
      <div className="actions">
        <Link to="/works/new" className="primary">
          作品を登録
        </Link>
      </div>
    </>
  );
}

const Works = ({ works }: { works: WorkSummary[] }) =>
  works.length === 0 ? (
    <p>まだ作品がありません。編みたいものの名前を入れて、最初の 1 つを登録しましょう。</p>
  ) : (
    <ul className="works">
      {works.map((work) => (
        <li key={work.id}>
          <Link to={`/works/${work.id}`} className="card">
            <strong>{work.name}</strong>
            <span>{STATUSES[work.status]}</span>
            <small>
              {SOURCE_KINDS[work.sourceKind]}・{dateOf(work.updatedAt)}
              {work.visibility === 'shared' && (work.mine ? '・全員に公開' : '・ほかの人の作品')}
            </small>
          </Link>
        </li>
      ))}
    </ul>
  );
