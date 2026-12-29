import type { SourceKind, Work, Yarn } from '@amizu/contract';
import { type ReactNode, useState } from 'react';
import { ConfirmSheet } from './confirm-sheet.tsx';
import { changeVisibility, deleteWork, getWork, messageOf } from './api.ts';
import { Icon } from './icons.tsx';
import { PHOTO_VIEWS, SOURCE_KINDS, VISIBILITIES } from './labels.ts';
import { useOffline } from './offline/connection.ts';
import { Alert, Header, Link, LoadFailed, Loading, OfflineNote } from './parts.tsx';
import { goTo } from './path.ts';
import { momentText } from './pattern-text.ts';
import { loadPattern, type LoadedPattern, patternKey } from './pattern-data.ts';
import { patternBase, type PatternPlace, PatternView, Unreadable } from './pattern-view.tsx';
import { photoToMark } from './photo-marks.ts';
import { Photo } from './photo.tsx';
import { Sheet } from './sheet.tsx';
import { useCopy } from './use-copy.ts';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';
import { useWide } from './use-wide.ts';
import { StatusBadge } from './work-list.tsx';
import { loadSolid, WithModule } from './with-module.tsx';
import { gaugeText, lacksHints, sizeText } from './work-text.ts';

type Tab = 'work' | 'pattern' | 'solid';

/**
 * 作品と、その編み図と立体。広い画面では並べ、狭い画面ではタブで切り替える
 * @param number 見る版。省くと、いちばん新しい版
 */
export function WorkDetail(props: { id: string; tab: Tab; number?: number | undefined }) {
  const { id, tab } = props;
  const { result, retry, setValue } = useLoaded(getWork, id);
  const [open, setOpen] = useState<'menu' | 'confirm' | null>(null);
  const [now] = useState(Date.now);
  const [place, setPlace] = useState<PatternPlace>({ part: null, view: 'table' });
  const isWide = useWide();
  const isOffline = useOffline();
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
  const latest = work.latestVersion;
  const shown = props.number ?? latest?.number;
  /** 前の版を見ている間は、見ていない最新の版を確定させない */
  const canConfirm = work.status === 'reviewing' && shown === latest?.number;
  const base =
    latest && shown !== undefined ? patternBase(id, shown, latest.number) : `/works/${id}`;
  const pathOfPattern = shown === latest?.number ? `${base}/pattern` : base;
  const hasPhotos = work.photos.length > 0;
  const close = () => {
    setOpen(null);
  };
  const showLatest = () => {
    close();
    goTo(`/works/${id}/pattern`, { replace: true });
    retry();
  };
  const showWork = () => (
    <>
      <Photos work={work} />
      <div className="status">
        {(!latest || !isWide) && <StatusBadge status={work.status} />}
        {canConfirm && (
          <span>{hasPhotos ? '見比べて' : '編み図を確かめて'}、よければ確定できます</span>
        )}
      </div>
      {!latest && !isOffline && <Suggestion work={work} />}
      {work.status === 'waiting' && <AskAgent name={work.name} />}
      {canConfirm && <OfflineNote>確定は、つながってからできます。</OfflineNote>}
      {latest && (
        <div className="columns">
          {hasPhotos && (isWide || canConfirm) ? (
            <Link
              to={`${base}/compare`}
              className={isWide && canConfirm ? 'button secondary' : 'button'}
            >
              写真と見比べる
            </Link>
          ) : (
            !isWide && (
              <Link to={pathOfPattern} replace className="button secondary">
                編み図を見る
              </Link>
            )
          )}
          {canConfirm && (isWide || !hasPhotos) && (
            <button
              type="button"
              className="button"
              disabled={isOffline}
              onClick={() => {
                setOpen('confirm');
              }}
            >
              これで確定
            </button>
          )}
        </div>
      )}
      <Facts work={work} />
    </>
  );
  const showPattern = (loaded: LoadedPattern, newest: number) => (
    <PatternView workId={id} loaded={loaded} latest={newest} place={place} onPlace={setPlace} />
  );
  const showSolid = ({ pattern }: LoadedPattern) =>
    pattern ? (
      <WithModule load={loadSolid}>
        {({ SolidPane }) => (
          <SolidPane
            work={work}
            pattern={pattern}
            compareTo={hasPhotos && !isWide ? `${base}/compare` : null}
            onOpen={(part, view) => {
              setPlace({ part, view });
              if (!isWide) goTo(pathOfPattern, { replace: true });
            }}
          />
        )}
      </WithModule>
    ) : (
      <Unreadable />
    );
  return (
    <>
      <Header title={work.name} note={noteOf(work, props.number, now)} back="/">
        {latest && isWide && (
          <>
            <StatusBadge status={work.status} />
            <Link to={`/works/${id}/versions`} className="version-link">
              <Icon name="clock" />
              版の履歴
            </Link>
            <Link to={`${base}/print`} className="version-link">
              <Icon name="print" />
              印刷
            </Link>
          </>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label="作品のメニュー"
          onClick={() => {
            setOpen('menu');
          }}
        >
          <Icon name="menu" />
        </button>
      </Header>
      {!latest || shown === undefined ? (
        <main>{showWork()}</main>
      ) : isWide ? (
        <main className="panes">
          <div>{showWork()}</div>
          <WithPattern key={shown} workId={id} number={shown}>
            {(loaded) => (
              <>
                {loaded.pattern && <div className="solid-pane">{showSolid(loaded)}</div>}
                <div>{showPattern(loaded, latest.number)}</div>
              </>
            )}
          </WithPattern>
        </main>
      ) : (
        <>
          <Tabs
            tab={tab}
            paths={{ work: `/works/${id}`, pattern: pathOfPattern, solid: `${base}/3d` }}
          />
          <main className={tab === 'solid' ? 'solid-pane' : undefined}>
            {tab === 'work' ? (
              showWork()
            ) : (
              <WithPattern key={shown} workId={id} number={shown}>
                {(loaded) =>
                  tab === 'solid' ? showSolid(loaded) : showPattern(loaded, latest.number)
                }
              </WithPattern>
            )}
          </main>
        </>
      )}
      {open === 'menu' && <Menu work={work} onChange={setValue} onClose={close} />}
      {open === 'confirm' && latest && (
        <ConfirmSheet
          work={work}
          number={latest.number}
          onConfirmed={showLatest}
          onReload={showLatest}
          onClose={close}
        />
      )}
    </>
  );
}

/** 編み図があれば版と日時を、なければ作品の種類を出す */
function noteOf({ latestVersion, ...work }: Work, number: number | undefined, now: number): string {
  const kind = SOURCE_KINDS[work.sourceKind];
  const about = !latestVersion
    ? kind
    : number !== undefined && number !== latestVersion.number
      ? `版 ${String(number)}`
      : `版 ${String(latestVersion.number)}・${momentText(latestVersion.createdAt, now)}`;
  return work.mine ? about : `${about}・ほかの人の作品`;
}

/** 戻るボタンで一覧に出られるように、行き来を履歴に残さない */
const Tabs = ({ tab, paths }: { tab: Tab; paths: Record<Tab, string> }) => (
  <nav className="tabs" aria-label="作品の中">
    {TABS.map(([one, name]) => (
      <Link key={one} to={paths[one]} replace current={tab === one}>
        {name}
      </Link>
    ))}
  </nav>
);
const TABS = [
  ['work', '作品'],
  ['pattern', '編み図'],
  ['solid', '3D'],
] as const;

/** 1 つの版を読む。編み図と立体で分け合う */
function WithPattern(props: {
  workId: string;
  number: number;
  children: (loaded: LoadedPattern) => ReactNode;
}) {
  const { result, retry } = useLoaded(loadPattern, patternKey(props.workId, props.number));
  if (result.state === 'loading') return <Loading />;
  if (result.state === 'failed') return <LoadFailed message={result.message} retry={retry} />;
  return props.children(result.value);
}

/** 初めの 2 枚だけを大きく見せる。残りは、写真を見る画面で */
function Photos({ work: { id, photos } }: { work: Work }) {
  const [first] = photos;
  if (!first) {
    return (
      <Link to={`/works/${id}/edit`} online className="add-photos">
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
            <Photo workId={id} id={photo.id} alt={`${PHOTO_VIEWS[photo.view]}の写真`} />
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

/** 頼む前に足せるもの。並べるとうるさいので、手がかりが何もなければそれを、あれば印を、1 つだけ勧める */
function Suggestion({ work }: { work: Work }) {
  if (lacksHints(work)) return <AddHints id={work.id} />;
  const photo = photoToMark(work);
  return photo ? <AddMarks workId={work.id} photoId={photo.id} /> : null;
}

const AddMarks = ({ workId, photoId }: { workId: string; photoId: string }) => (
  <Link to={`/works/${workId}/photos/${photoId}/marks`} online className="details-link">
    <Icon name="mark" />
    <span>
      <strong>正面の写真に印を付ける</strong>
      <small>印を付けると、比率が合いやすくなります。付けなくても頼めます。</small>
    </span>
  </Link>
);

const AddHints = ({ id }: { id: string }) => (
  <Link to={`/works/${id}/edit`} online className="details-link">
    <Icon name="edit" />
    <span>
      <strong>高さや糸の太さを足す</strong>
      <small>高さ、糸の太さ、かぎ針のどれかがわかると、編み図が実物に合いやすくなります。</small>
    </span>
  </Link>
);

function AskAgent({ name }: { name: string }) {
  const { message, copy } = useCopy();
  const text = `amizu の「${name}」の編み図を作って`;
  return (
    <section className="band">
      <h2>エージェントに頼む</h2>
      <p className="quote">{text}</p>
      <button type="button" className="button" onClick={() => void copy(text)}>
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
    <Fact name="目標の大きさ">{target && sizeText(target.size)}</Fact>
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
  const isOffline = useOffline();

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
    const lost = [
      work.photos.length > 0 && `写真 ${String(work.photos.length)} 枚`,
      work.latestVersion && `編み図の ${String(work.latestVersion.number)} つの版`,
    ].filter(Boolean);
    return (
      <Sheet key="delete" label="削除の確認" busy={busy} onClose={onClose}>
        <h2>「{work.name}」を削除しますか</h2>
        <p>{lost.length > 0 && `${lost.join('と、')}もすべて消えます。`}元に戻せません。</p>
        {message && <Alert>{message}</Alert>}
        <OfflineNote>削除は、つながってからできます。</OfflineNote>
        <button
          type="button"
          className="button danger"
          disabled={busy || isOffline}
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
      <OfflineNote>直すのは、つながってからできます。</OfflineNote>
      <Link to={`/works/${work.id}/edit`} online className="menu-item">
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
              disabled={busy || isOffline}
              onChange={(event) => void share(event.target.checked)}
            />
          </label>
          <button
            type="button"
            className="menu-item delete"
            disabled={isOffline}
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
      {work.latestVersion && (
        <Link to={`/works/${work.id}/versions`} className="menu-item">
          <Icon name="clock" />
          <strong>版の履歴</strong>
        </Link>
      )}
      {message && <Alert>{message}</Alert>}
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
        閉じる
      </button>
    </Sheet>
  );
}
