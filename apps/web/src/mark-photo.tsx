import {
  MARK_KINDS,
  type MarkKind,
  type MarkPoint,
  type Photo,
  type PhotoMarks,
} from '@amizu/contract';
import { useId, useRef, useState } from 'react';
import { changeMarks, getFreshWork, messageOf } from './api.ts';
import { Icon } from './icons.tsx';
import { PHOTO_VIEWS } from './labels.ts';
import { MarkStage } from './mark-stage.tsx';
import { useOffline } from './offline/connection.ts';
import { Alert, Header, LoadFailed, Loading, OfflineNote } from './parts.tsx';
import { goBack } from './path.ts';
import { marksToSend, MARKS, nextKind, placeText } from './photo-marks.ts';
import { Photo as Picture } from './photo.tsx';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';

const TITLE = '印を付ける';

/** 写真の上に印を付けて、比率をエージェントに数字で渡せるようにする */
export function MarkPhoto({ workId, photoId }: { workId: string; photoId: string }) {
  const { result, retry } = useLoaded(getFreshWork, workId, { keep: true });
  const back = `/works/${workId}/photos/${photoId}`;
  const photo =
    result.state === 'ready' ? result.value.photos.find(({ id }) => id === photoId) : undefined;
  if (photo) return <Editor workId={workId} photo={photo} back={back} />;
  return (
    <div className="viewer">
      <Header title={TITLE} back={back} close />
      <main>
        {result.state === 'loading' ? (
          <Loading />
        ) : result.state === 'failed' ? (
          <LoadFailed message={result.message} retry={retry} />
        ) : (
          <Alert>写真が見つかりません。外された可能性があります。</Alert>
        )}
      </main>
    </div>
  );
}

function Editor({ workId, photo, back }: { workId: string; photo: Photo; back: string }) {
  const [marks, setMarks] = useState<PhotoMarks>(photo.marks);
  const [kind, setKind] = useState<MarkKind>(() => nextKind(photo.marks) ?? 'top');
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  /** 目で見なくても、付いた所と次に付けるものが分かるように読み上げる文 */
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const isOffline = useOffline();
  const isMounted = useMounted();
  const id = useId();
  /** 送ろうとした種類。応答が届かなければ、サーバーに書けたか分からないので、次も送る */
  const tried = useRef(new Set<MarkKind>());

  const goNext = (after: PhotoMarks, from: MarkKind, done: string) => {
    const next = nextKind(after, from);
    if (next) setKind(next);
    setSaid(
      next
        ? `${done}次は、${MARKS[next].name}。${MARKS[next].hint}`
        : `${done}印は、全部付いています。`,
    );
  };
  const place = (placed: MarkKind, point: MarkPoint, isDone: boolean) => {
    const isNew = !marks[placed];
    const after = { ...marks, [placed]: point };
    setMarks(after);
    const { name } = MARKS[placed];
    if (isDone && isNew) {
      goNext(after, placed, `${name}に付けました。`);
      return;
    }
    // ほかの印をつかんで直した後も、まだ付けていない種類を選んだままにする。次に押して、直した印を飛ばさないため
    if (marks[kind]) setKind(placed);
    setSaid(`${name}、${placeText(point)}。`);
  };
  const erase = () => {
    if (!marks[kind]) return;
    setMarks({ ...marks, [kind]: undefined });
    setSaid(`${MARKS[kind].name}の印を消しました。`);
  };
  const save = async () => {
    const changes = marksToSend(photo.marks, marks);
    for (const one of tried.current) changes[one] = marks[one] ?? null;
    if (Object.keys(changes).length === 0) {
      goBack(back);
      return;
    }
    setBusy(true);
    setMessage('');
    for (const one of MARK_KINDS) if (one in changes) tried.current.add(one);
    try {
      await changeMarks(workId, photo.id, changes);
      if (isMounted()) goBack(back);
    } catch (error) {
      setMessage(messageOf(error));
      setBusy(false);
    }
  };

  const picture = (alt: string, onSize?: typeof setSize) => (
    <Picture workId={workId} id={photo.id} alt={alt} {...(onSize && { onSize })} />
  );
  return (
    <div className="viewer marking">
      <Header title={TITLE} back={back} close />
      <main inert={busy}>
        <MarkStage
          marks={marks}
          kind={kind}
          label={`${PHOTO_VIEWS[photo.view]}の写真。${MARKS[kind].name}の印を付ける所`}
          describedBy={`${id}-keys`}
          size={size}
          photo={picture(`${PHOTO_VIEWS[photo.view]}の写真`, setSize)}
          closeUp={picture('')}
          onSelect={setKind}
          onPlace={place}
          onNext={() => {
            goNext(marks, kind, '');
          }}
          onErase={erase}
        />
        <p id={`${id}-keys`} className="visually-hidden">
          矢印キーで印を付けて動かします。Shift を押しながらだと、細かく動きます。Enter
          で次の印へ、Delete で消します。+ と - で写真の大きさを変え、0 で全体に戻します。
        </p>
        <p className="visually-hidden" role="status">
          {said}
        </p>
      </main>
      <div className="viewer-actions">
        <p className="mark-guide">
          <strong>{MARKS[kind].name}</strong>
          <span>{MARKS[kind].hint}</span>
        </p>
        <fieldset className="mark-kinds">
          <legend className="visually-hidden">付ける印</legend>
          {MARK_KINDS.map((one, index) => {
            const point = marks[one];
            return (
              <label key={one}>
                <input
                  type="radio"
                  name={`${id}-kind`}
                  aria-label={`${MARKS[one].name}、${point ? placeText(point) : 'まだ'}`}
                  checked={one === kind}
                  onChange={() => {
                    setKind(one);
                  }}
                />
                <span className="mark-number">
                  {index + 1}
                  {point && <Icon name="check" size={16} />}
                </span>
                {MARKS[one].name}
              </label>
            );
          })}
        </fieldset>
        {message && <Alert>{message}</Alert>}
        <OfflineNote>保存は、つながってからできます。</OfflineNote>
        <div className="columns">
          <button type="button" className="button" disabled={busy || !marks[kind]} onClick={erase}>
            この印を消す
          </button>
          <button
            type="button"
            className="button save"
            disabled={busy || isOffline}
            onClick={() => void save()}
          >
            保存する
          </button>
        </div>
      </div>
    </div>
  );
}
