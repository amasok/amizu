import {
  type Photo,
  type PhotoDetails,
  PHOTO_LIMITS,
  photoDetailsSchema,
  photoViewSchema,
  withoutInvisible,
  type Work,
} from '@amizu/contract';
import { type SubmitEvent, useState } from 'react';
import { changePhoto, getWork, messageOf, removePhoto } from './api.ts';
import { TextField } from './fields.tsx';
import { Icon } from './icons.tsx';
import { PHOTO_VIEWS } from './labels.ts';
import { useOffline } from './offline/connection.ts';
import { Alert, Link, LoadFailed, Loading, OfflineNote } from './parts.tsx';
import { goBack, goTo } from './path.ts';
import { canMark, MARKS, markedKinds } from './photo-marks.ts';
import { Photo as Picture } from './photo.tsx';
import { Sheet } from './sheet.tsx';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';

export function PhotoViewer({ workId, photoId }: { workId: string; photoId: string }) {
  const { result, retry, setValue } = useLoaded(getWork, workId);
  if (result.state === 'ready') {
    return <Viewer work={result.value} photoId={photoId} onChange={setValue} />;
  }
  return (
    <div className="viewer">
      <Bar workId={workId} title="写真" />
      <main>
        {result.state === 'loading' ? (
          <Loading />
        ) : (
          <LoadFailed message={result.message} retry={retry} />
        )}
      </main>
    </div>
  );
}

const Bar = ({ workId, title }: { workId: string; title: string }) => (
  <header className="bar">
    <button
      type="button"
      className="icon-button"
      aria-label="閉じる"
      onClick={() => {
        goBack(`/works/${workId}`);
      }}
    >
      <Icon name="close" />
    </button>
    <h1>{title}</h1>
  </header>
);

function Viewer(props: { work: Work; photoId: string; onChange: (work: Work) => void }) {
  const { work, onChange } = props;
  const isOffline = useOffline();
  const [open, setOpen] = useState<'details' | 'remove' | null>(null);
  const index = work.photos.findIndex(({ id }) => id === props.photoId);
  const photo = work.photos[index];
  if (!photo) {
    return (
      <div className="viewer">
        <Bar workId={work.id} title="写真" />
        <main>
          <Alert>写真が見つかりません。外された可能性があります。</Alert>
        </main>
      </div>
    );
  }
  const view = PHOTO_VIEWS[photo.view];
  const marked = markedKinds(photo.marks).length;
  const pathOf = ({ id }: Photo) => `/works/${work.id}/photos/${id}`;
  const close = () => {
    setOpen(null);
  };
  return (
    <div className="viewer">
      <Bar
        workId={work.id}
        title={`${view}（${String(index + 1)} / ${String(work.photos.length)}）`}
      />
      <main>
        <MarkedPhoto workId={work.id} photo={photo} alt={`${work.name}の${view}の写真`} />
        {photo.note && <p>{photo.note}</p>}
      </main>
      <div className="viewer-actions">
        <nav aria-label="写真を選ぶ">
          {work.photos.map((one, at) => (
            <Link
              key={one.id}
              to={pathOf(one)}
              replace
              label={`${String(at + 1)} 枚目、${PHOTO_VIEWS[one.view]}`}
              current={one.id === photo.id}
            >
              <Picture workId={work.id} id={one.id} alt="" />
            </Link>
          ))}
        </nav>
        {canMark(photo) && (
          <Link to={`${pathOf(photo)}/marks`} online className="button">
            <Icon name="mark" />
            {marked > 0 ? `印を直す（${String(marked)} か所）` : '印を付ける'}
          </Link>
        )}
        <OfflineNote>直すのは、つながってからできます。</OfflineNote>
        <div className="columns">
          <button
            type="button"
            className="button"
            disabled={isOffline}
            onClick={() => {
              setOpen('details');
            }}
          >
            方向を変える
          </button>
          <button
            type="button"
            className="button"
            disabled={isOffline}
            onClick={() => {
              setOpen('remove');
            }}
          >
            写真を外す
          </button>
        </div>
      </div>
      {open === 'details' && (
        <DetailsSheet
          photo={photo}
          onClose={close}
          save={async (details) => {
            const changed = await changePhoto(work.id, photo.id, details);
            onChange({
              ...work,
              photos: work.photos.map((one) => (one.id === changed.id ? changed : one)),
            });
          }}
        />
      )}
      {open === 'remove' && (
        <RemoveSheet
          onClose={close}
          remove={() => removePhoto(work.id, photo.id)}
          onRemoved={() => {
            const photos = work.photos.filter(({ id }) => id !== photo.id);
            const next = photos[index] ?? photos.at(-1);
            if (!next) {
              goBack(`/works/${work.id}`);
              return;
            }
            close();
            onChange({ ...work, photos });
            goTo(pathOf(next), { replace: true });
          }}
        />
      )}
    </div>
  );
}

/** 写真と、付けてある印。写真と同じ収め方をする SVG を重ねるので、場所を計算しなくても合う */
function MarkedPhoto({ workId, photo, alt }: { workId: string; photo: Photo; alt: string }) {
  const [shown, setShown] = useState<{ id: string; width: number; height: number } | null>(null);
  const kinds = markedKinds(photo.marks);
  const { width, height } = shown?.id === photo.id ? shown : { width: 0, height: 0 };
  const dots = kinds
    .map((kind) => {
      const { x, y } = photo.marks[kind] ?? { x: 0, y: 0 };
      return `M${String(x * width)} ${String(y * height)}h0`;
    })
    .join('');
  return (
    <div className="marked-photo">
      <Picture
        workId={workId}
        id={photo.id}
        alt={alt}
        onSize={(size) => {
          setShown({ id: photo.id, ...size });
        }}
      />
      {kinds.length > 0 && width > 0 && (
        <svg
          role="img"
          aria-label={`付けてある印: ${kinds.map((kind) => MARKS[kind].name).join('、')}`}
          viewBox={`0 0 ${String(width)} ${String(height)}`}
        >
          <path d={dots} />
          <path d={dots} />
        </svg>
      )}
    </div>
  );
}

function DetailsSheet(props: {
  photo: Photo;
  save: (details: PhotoDetails) => Promise<void>;
  onClose: () => void;
}) {
  const [view, setView] = useState(props.photo.view);
  const [note, setNote] = useState(props.photo.note);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const isOffline = useOffline();
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    const details = photoDetailsSchema.safeParse({ view, note: withoutInvisible(note) });
    if (!details.success) {
      setMessage('メモに使えない文字があります。');
      return;
    }
    setBusy(true);
    try {
      await props.save(details.data);
      props.onClose();
    } catch (error) {
      setMessage(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <Sheet label="写真の方向とメモ" busy={busy} onClose={props.onClose}>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset>
          <legend>写真の方向</legend>
          <div className="views">
            {photoViewSchema.options.map((option) => (
              <label key={option}>
                <input
                  type="radio"
                  name="view"
                  checked={view === option}
                  onChange={() => {
                    setView(option);
                  }}
                />
                {PHOTO_VIEWS[option]}
              </label>
            ))}
          </div>
        </fieldset>
        <TextField
          label="写真のメモ"
          value={note}
          maxLength={PHOTO_LIMITS.note}
          onChange={setNote}
        />
        {message && <Alert>{message}</Alert>}
        <OfflineNote>保存は、つながってからできます。</OfflineNote>
        <button type="submit" className="button" disabled={busy || isOffline}>
          保存する
        </button>
        <button type="button" className="button secondary" disabled={busy} onClick={props.onClose}>
          やめる
        </button>
      </form>
    </Sheet>
  );
}

function RemoveSheet(props: {
  remove: () => Promise<void>;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const isMounted = useMounted();
  const isOffline = useOffline();
  const remove = async () => {
    setBusy(true);
    setMessage('');
    try {
      await props.remove();
      if (isMounted()) props.onRemoved();
    } catch (error) {
      setMessage(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <Sheet label="写真を外す確認" busy={busy} onClose={props.onClose}>
      <h2>この写真を外しますか</h2>
      <p>元に戻せません。</p>
      {message && <Alert>{message}</Alert>}
      <button
        type="button"
        className="button danger"
        disabled={busy || isOffline}
        onClick={() => void remove()}
      >
        外す
      </button>
      <button type="button" className="button secondary" disabled={busy} onClick={props.onClose}>
        やめる
      </button>
    </Sheet>
  );
}
