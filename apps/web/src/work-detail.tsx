import type { Gauge, Size, SourceKind, Work, Yarn } from '@amizu/contract';
import { type ReactNode, useState } from 'react';
import { changeVisibility, deleteWork, getWork, messageOf, photoUrl } from './api.ts';
import { Icon } from './icons.tsx';
import { PHOTO_VIEWS, SOURCE_KINDS, VISIBILITIES } from './labels.ts';
import { Alert, Header, Link, LoadFailed, Loading } from './parts.tsx';
import { goTo } from './path.ts';
import { Sheet } from './sheet.tsx';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';
import { StatusBadge } from './work-list.tsx';

export function WorkDetail({ id }: { id: string }) {
  const { result, retry, setValue } = useLoaded(getWork, id);
  const [menu, setMenu] = useState(false);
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
  const kind = SOURCE_KINDS[work.sourceKind];
  return (
    <>
      <Header title={work.name} note={work.mine ? kind : `${kind}・ほかの人の作品`} back="/">
        <button
          type="button"
          className="icon-button"
          aria-label="作品のメニュー"
          onClick={() => {
            setMenu(true);
          }}
        >
          <Icon name="menu" />
        </button>
      </Header>
      <main>
        <Photos work={work} />
        <div>
          <StatusBadge status={work.status} />
        </div>
        {work.status === 'waiting' && <AskAgent name={work.name} />}
        <Facts work={work} />
      </main>
      {menu && (
        <Menu
          work={work}
          onChange={setValue}
          onClose={() => {
            setMenu(false);
          }}
        />
      )}
    </>
  );
}

/** 初めの 2 枚だけを大きく見せる。残りは、写真を見る画面で */
function Photos({ work: { id, photos } }: { work: Work }) {
  const [first] = photos;
  if (!first) {
    return (
      <Link to={`/works/${id}/edit`} className="add-photos">
        <Icon name="camera" />
        写真を足す
      </Link>
    );
  }
  return (
    <>
      <div className="photos">
        {photos.slice(0, 2).map((photo) => (
          <Link key={photo.id} to={`/works/${id}/photos/${photo.id}`}>
            <img src={photoUrl(id, photo.id)} alt={`${PHOTO_VIEWS[photo.view]}の写真`} />
          </Link>
        ))}
      </div>
      {photos.length > 2 && (
        <Link to={`/works/${id}/photos/${first.id}`} className="all-photos">
          写真 {photos.length} 枚をすべて見る
        </Link>
      )}
    </>
  );
}

function AskAgent({ name }: { name: string }) {
  const [message, setMessage] = useState('');
  const text = `amizu の「${name}」の編み図を作って`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('コピーしました。');
    } catch {
      setMessage('コピーできませんでした。上の文を選んでコピーしてください。');
    }
  };
  return (
    <section className="band">
      <h2>エージェントに頼む</h2>
      <p className="quote">{text}</p>
      <button type="button" className="button" onClick={() => void copy()}>
        <Icon name="copy" />
        頼む文をコピー
      </button>
      <small role="status">
        {message || 'エージェントのチャットに貼ると、この作品の編み図案を書きに来ます。'}
      </small>
    </section>
  );
}

const SIZE_NAMES: Record<SourceKind, string> = {
  crochet: '実寸',
  mascot: 'もとの大きさ',
  other: 'もとの大きさ',
};

const Facts = ({ work: { target, ...work } }: { work: Work }) => (
  <dl>
    <Fact name={SIZE_NAMES[work.sourceKind]}>{sizeText(work.size)}</Fact>
    <Fact name="目標">{target && sizeText(target.size)}</Fact>
    <Fact name="使いたい糸">{target && yarnList(target.yarns)}</Fact>
    <Fact name="糸">{yarnList(work.yarns)}</Fact>
    <Fact name="かぎ針">{work.hookSize}</Fact>
    <Fact name="ゲージ">{gaugeText(work.gauge)}</Fact>
    <Fact name="公開範囲">{VISIBILITIES[work.visibility]}</Fact>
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

const sizeText = ({ heightMm, widthMm, depthMm }: Size) => {
  const parts = [
    heightMm !== null && `高さ ${String(heightMm)}`,
    widthMm !== null && `幅 ${String(widthMm)}`,
    depthMm !== null && `奥行き ${String(depthMm)}`,
  ].filter(Boolean);
  return parts.length > 0 && `${parts.join('、')} mm`;
};
const gaugeText = ({ stitchMm, roundMm }: Gauge) =>
  [
    stitchMm !== null && `1 目 ${String(stitchMm)} mm`,
    roundMm !== null && `1 段 ${String(roundMm)} mm`,
  ]
    .filter(Boolean)
    .join('、');
const yarnList = (yarns: Yarn[]) =>
  yarns.length > 0 && (
    <ul>
      {yarns.map((yarn, index) => (
        <li key={index}>{[yarn.name, yarn.color, yarn.weight].filter(Boolean).join('、')}</li>
      ))}
    </ul>
  );

/** 公開範囲と削除は、作った人だけに出す */
function Menu(props: { work: Work; onChange: (work: Work) => void; onClose: () => void }) {
  const { work, onChange, onClose } = props;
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
  const share = (shared: boolean) =>
    run(async () => {
      onChange(await changeVisibility(work.id, shared ? 'shared' : 'private'));
    });
  const remove = () =>
    run(async () => {
      await deleteWork(work.id);
      if (isMounted()) goTo('/', { replace: true });
    });

  if (asking) {
    const count = work.photos.length;
    return (
      <Sheet key="delete" label="削除の確認" busy={busy} onClose={onClose}>
        <h2>「{work.name}」を削除しますか</h2>
        <p>{count > 0 && `写真 ${String(count)} 枚もすべて消えます。`}元に戻せません。</p>
        {message && <Alert>{message}</Alert>}
        <button
          type="button"
          className="button danger"
          disabled={busy}
          onClick={() => void remove()}
        >
          削除する
        </button>
        <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
          やめる
        </button>
      </Sheet>
    );
  }
  return (
    <Sheet key="menu" label="作品のメニュー" busy={busy} onClose={onClose}>
      <Link to={`/works/${work.id}/edit`} className="menu-item">
        <Icon name="edit" />
        <span>
          <strong>作品を直す</strong>
          <small>名前、写真、寸法、糸など</small>
        </span>
      </Link>
      {work.mine && (
        <>
          <label className="menu-item">
            <Icon name="people" />
            <span>
              <strong>全員に見せる</strong>
              <small>
                {work.visibility === 'shared'
                  ? '切ると自分だけになります'
                  : '入れると、みんなが見て直せます'}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="全員に見せる"
              checked={work.visibility === 'shared'}
              disabled={busy}
              onChange={(event) => void share(event.target.checked)}
            />
          </label>
          <button
            type="button"
            className="menu-item delete"
            onClick={() => {
              setMessage('');
              setAsking(true);
            }}
          >
            <Icon name="close" />
            <strong>作品を削除</strong>
          </button>
        </>
      )}
      {message && <Alert>{message}</Alert>}
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
        閉じる
      </button>
    </Sheet>
  );
}
