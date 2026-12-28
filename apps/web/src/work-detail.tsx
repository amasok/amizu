import type { Gauge, Size, Visibility, Work, Yarn } from '@amizu/contract';
import { type ReactNode, useState } from 'react';
import { changeVisibility, deleteWork, getWork, messageOf } from './api.ts';
import { dateOf, SOURCE_KINDS, STATUSES, VISIBILITIES } from './labels.ts';
import { Header, Link, LoadFailed, Loading } from './parts.tsx';
import { goTo } from './path.ts';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';

export function WorkDetail({ id }: { id: string }) {
  const { result, retry, setValue } = useLoaded(getWork, id);
  if (result.state !== 'ready') {
    return (
      <>
        <Header title="作品" back="/" />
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
  const work = result.value;
  return (
    <>
      <Header title={work.name} back="/" />
      <main>
        <p>
          {STATUSES[work.status]} <small>{dateOf(work.updatedAt)} に更新</small>
        </p>
        <Facts work={work} />
        {work.mine ? (
          <OwnerActions work={work} onChange={setValue} />
        ) : (
          <p>ほかの人が公開している作品です。内容を直すことができます。</p>
        )}
      </main>
      <div className="actions">
        <Link to={`/works/${work.id}/edit`} className="primary">
          編集
        </Link>
      </div>
    </>
  );
}

const Facts = ({ work: { target, ...work } }: { work: Work }) => (
  <dl>
    <Fact name="元にするもの">{SOURCE_KINDS[work.sourceKind]}</Fact>
    <Fact name="実寸">{sizeText(work.size)}</Fact>
    <Fact name="糸">{yarnList(work.yarns)}</Fact>
    <Fact name="かぎ針">{work.hookSize}</Fact>
    <Fact name="ゲージ">{gaugeText(work.gauge)}</Fact>
    <Fact name="目標の寸法">{target && sizeText(target.size)}</Fact>
    <Fact name="使いたい糸">{target && yarnList(target.yarns)}</Fact>
    <Fact name="メモ">{work.memo && <span className="memo">{work.memo}</span>}</Fact>
  </dl>
);

/** 空の欄は出さない */
const Fact = ({ name, children }: { name: string; children: ReactNode }) =>
  children ? (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  ) : null;

const measures = (pairs: [string, number | null][]) =>
  pairs
    .filter(([, value]) => value !== null)
    .map(([label, value]) => `${label} ${String(value)} mm`)
    .join('、');
const sizeText = ({ heightMm, widthMm, depthMm }: Size) =>
  measures([
    ['高さ', heightMm],
    ['幅', widthMm],
    ['奥行き', depthMm],
  ]);
const gaugeText = ({ stitchMm, roundMm }: Gauge) =>
  measures([
    ['1 目の幅', stitchMm],
    ['1 段の高さ', roundMm],
  ]);
const yarnList = (yarns: Yarn[]) =>
  yarns.length > 0 && (
    <ul>
      {yarns.map((yarn, index) => (
        <li key={index}>{[yarn.name, yarn.color, yarn.weight].filter(Boolean).join('・')}</li>
      ))}
    </ul>
  );

/** 作った人だけができること */
function OwnerActions({ work, onChange }: { work: Work; onChange: (work: Work) => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState('');
  const isMounted = useMounted();

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(messageOf(error));
    }
    setBusy(false);
  };
  const show = (visibility: Visibility) =>
    run(async () => {
      onChange(await changeVisibility(work.id, visibility));
    });
  const remove = () =>
    run(async () => {
      await deleteWork(work.id);
      if (isMounted()) goTo('/', { replace: true });
    });

  return (
    <>
      <fieldset disabled={busy}>
        <legend>見られる人</legend>
        <div className="row">
          {(['private', 'shared'] as const).map((visibility) => (
            <label key={visibility} className="choice">
              <input
                type="radio"
                name="visibility"
                checked={work.visibility === visibility}
                onChange={() => void show(visibility)}
              />
              {VISIBILITIES[visibility]}
            </label>
          ))}
        </div>
        <small>「全員」にすると、このアプリを使える人みんなが、見て直せます。</small>
      </fieldset>
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
      {asking ? (
        <div role="group" aria-label="削除の確認">
          <p>「{work.name}」を削除しますか？ 元に戻せません。</p>
          <div className="row">
            <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
              削除する
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setAsking(false);
              }}
            >
              やめる
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setAsking(true);
          }}
        >
          作品を削除
        </button>
      )}
    </>
  );
}
