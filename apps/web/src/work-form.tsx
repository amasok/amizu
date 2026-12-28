import type { SourceKind, Work, WorkFields } from '@amizu/contract';
import { LIMITS } from '@amizu/contract';
import { type SubmitEvent, useState } from 'react';
import {
  addPhoto,
  ApiError,
  changePhoto,
  createWork,
  getFreshWork,
  messageOf,
  removePhoto,
  updateWork,
} from './api.ts';
import { NumberField, SizeFields, TextField, YarnFields } from './fields.tsx';
import {
  EMPTY_FORM,
  FormError,
  type FormValues,
  hasYarn,
  isSaved,
  toFields,
  toForm,
} from './form-values.ts';
import { Icon } from './icons.tsx';
import { useOffline } from './offline/connection.ts';
import { Alert, Header, Link, LoadFailed, Loading, OfflineNote } from './parts.tsx';
import { goBack, goTo } from './path.ts';
import { draftsOf, type PhotoDrafts, savePhotos } from './photo-drafts.ts';
import { PhotoFields, usePhotoFiles } from './photo-fields.tsx';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';

export function NewWork({ details }: { details: boolean }) {
  // 送り直しても、同じ作品として登録する
  const [id] = useState(() => crypto.randomUUID());
  return (
    <WorkForm
      workId={id}
      title="作品を登録"
      path="/works/new"
      back="/"
      details={details}
      initial={EMPTY_FORM}
      initialPhotos={{ photos: [], removed: [] }}
      submitLabel="登録する"
      savedText="作品は登録しました。"
      save={(fields) => createWork({ ...fields, id })}
      onSaved={() => {
        goTo(`/works/${id}`, { replace: true });
      }}
    />
  );
}

export function EditWork({ id, details }: { id: string; details: boolean }) {
  const { result, retry } = useLoaded(getFreshWork, id, { keep: true });
  if (result.state === 'ready') return <EditForm work={result.value} details={details} />;
  return (
    <>
      <Header title="作品を直す" back={`/works/${id}`} close />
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

function EditForm({ work, details }: { work: Work; details: boolean }) {
  /** 最後に保存できた中身。写真だけを送り直すときに、作品を二重に書かないために持つ */
  const [saved, setSaved] = useState(work);
  const detail = `/works/${work.id}`;
  return (
    <WorkForm
      workId={work.id}
      title="作品を直す"
      path={`${detail}/edit`}
      back={detail}
      details={details}
      initial={toForm(work)}
      initialPhotos={draftsOf(work.photos)}
      submitLabel="保存する"
      savedText="写真のほかは保存しました。"
      save={async (fields) => {
        if (isSaved(saved, fields)) return;
        try {
          setSaved(await updateWork(work.id, { ...fields, version: saved.version }));
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'conflict')) throw error;
          // 前の保存が済んで、応答だけが届かなかったのなら、そのまま続ける
          const now = await getFreshWork(work.id);
          if (!isSaved(now, fields)) throw error;
          setSaved(now);
        }
      }}
      onSaved={() => {
        goBack(detail);
      }}
    />
  );
}

function WorkForm(props: {
  workId: string;
  title: string;
  /** この画面のパス。「くわしく」は、この下に置く */
  path: string;
  back: string;
  details: boolean;
  initial: FormValues;
  initialPhotos: PhotoDrafts;
  submitLabel: string;
  /** 作品は保存できて、写真だけが残ったときの文 */
  savedText: string;
  save: (fields: WorkFields) => Promise<unknown>;
  onSaved: () => void;
}) {
  const { workId, submitLabel } = props;
  const [values, setValues] = useState(props.initial);
  const [drafts, setDrafts] = useState(props.initialPhotos);
  const files = usePhotoFiles(drafts.photos.length, setDrafts);
  /** 保存している間だけ、進み具合が入る */
  const [progress, setProgress] = useState('');
  const [message, setMessage] = useState('');
  const [failures, setFailures] = useState<string[]>([]);
  const isMounted = useMounted();
  const isOffline = useOffline();
  /** 1 つの欄を書き換える関数 */
  const set =
    <K extends keyof FormValues>(key: K) =>
    (value: FormValues[K]) => {
      setValues((before) => ({ ...before, [key]: value }));
    };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (progress || files.preparing) return;
    setProgress('保存しています…');
    setMessage('');
    setFailures([]);
    try {
      await props.save(toFields(values));
      const saved = await savePhotos(
        drafts,
        {
          add: (photo) => addPhoto(workId, photo),
          change: (id, details) => changePhoto(workId, id, details),
          remove: (id) => removePhoto(workId, id),
        },
        (sent, total) => {
          setProgress(`写真を送っています (${String(sent)} / ${String(total)})…`);
        },
      );
      setDrafts(saved.drafts);
      setFailures(saved.failures);
      // 待つ間に戻っていたら、いま見ている画面を動かさない
      if (saved.failures.length === 0 && isMounted()) {
        props.onSaved();
        return;
      }
    } catch (error) {
      setMessage(error instanceof FormError ? error.message : messageOf(error));
    }
    setProgress('');
  };

  if (props.details) return <Details values={values} set={set} path={props.path} />;
  return (
    <>
      <Header title={props.title} back={props.back} close />
      <form onSubmit={(event) => void submit(event)} noValidate>
        <main>
          <PhotoFields
            workId={workId}
            value={drafts}
            onChange={setDrafts}
            preparing={files.preparing}
            problems={files.problems}
            onChoose={(chosen) => void files.choose(chosen)}
            disabled={progress !== ''}
          />
          <TextField
            label="名前"
            value={values.name}
            maxLength={LIMITS.name}
            onChange={set('name')}
          />
          {/* 保存している間に移ると、戻る先がずれる */}
          {!progress && (
            <Link to={`${props.path}/details`} className="details-link">
              <span>
                <strong>くわしく</strong>
                <small>種類、寸法、糸、かぎ針、ゲージ、メモ</small>
              </span>
              <Icon name="down" />
            </Link>
          )}
        </main>
        <footer>
          {message && <Alert>{message}</Alert>}
          {failures.length > 0 && (
            <Alert title="終わっていない写真があります">
              <ul>
                {failures.map((failure, index) => (
                  <li key={index}>{failure}</li>
                ))}
              </ul>
              <p>
                {props.savedText}もう一度「{submitLabel}」を押すと、残りだけを送ります。
              </p>
            </Alert>
          )}
          <OfflineNote>
            保存は、つながってからできます。この画面を閉じなければ、入力は残ります。
          </OfflineNote>
          <button
            type="submit"
            className="button"
            disabled={progress !== '' || files.preparing || isOffline}
          >
            {progress || submitLabel}
          </button>
        </footer>
      </form>
    </>
  );
}

const KINDS: [SourceKind, string][] = [
  ['crochet', '編み物'],
  ['mascot', 'マスコット'],
  ['other', 'その他'],
];

/** 後から足せる欄。入力は WorkForm が持ち、ここでは保存しない */
function Details(props: {
  values: FormValues;
  set: <K extends keyof FormValues>(key: K) => (value: FormValues[K]) => void;
  path: string;
}) {
  const { values, set, path } = props;
  const [message, setMessage] = useState('');
  const isMascot = values.sourceKind === 'mascot';
  const finish = (event: SubmitEvent) => {
    event.preventDefault();
    try {
      // 名前は前の画面で確かめる
      toFields({ ...values, name: 'a' });
      goBack(path);
    } catch (error) {
      setMessage(error instanceof FormError ? error.message : messageOf(error));
    }
  };
  return (
    <>
      <Header title="くわしく" back={path} />
      <form onSubmit={finish} noValidate>
        <main>
          <fieldset>
            <legend>もとになるもの</legend>
            <div className="segments">
              {KINDS.map(([kind, label]) => (
                <label key={kind}>
                  <input
                    type="radio"
                    name="source-kind"
                    checked={values.sourceKind === kind}
                    onChange={() => {
                      set('sourceKind')(kind);
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <SizeFields value={values.size} onChange={set('size')} />
          {isMascot && (
            <section className="band">
              <h2>どう編みたいか</h2>
              <NumberField
                label="できあがりの高さ"
                value={values.targetSize.heightMm}
                onChange={(heightMm) => {
                  set('targetSize')({ ...values.targetSize, heightMm });
                }}
              />
              <YarnFields
                legend="使いたい糸"
                value={values.targetYarns}
                onChange={set('targetYarns')}
              />
            </section>
          )}
          {/* マスコットには要らないが、もう入っている糸は、隠さずに直せるようにする */}
          {(!isMascot || hasYarn(values.yarns)) && (
            <YarnFields legend="糸" value={values.yarns} onChange={set('yarns')} />
          )}
          <div className="columns">
            <TextField
              label="かぎ針"
              value={values.hookSize}
              maxLength={LIMITS.hookSize}
              onChange={set('hookSize')}
            />
            <NumberField label="1 目の幅" value={values.stitchMm} onChange={set('stitchMm')} />
            <NumberField label="1 段の高さ" value={values.roundMm} onChange={set('roundMm')} />
          </div>
          <small>ゲージが分からないときは空のままで大丈夫です。糸の太さから見当をつけます。</small>
          <label className="field">
            メモ
            <textarea
              rows={3}
              value={values.memo}
              maxLength={LIMITS.memo}
              onChange={(event) => {
                set('memo')(event.target.value);
              }}
            />
          </label>
        </main>
        <footer>
          {message && <Alert>{message}</Alert>}
          <button type="submit" className="button">
            入力を終える
          </button>
        </footer>
      </form>
    </>
  );
}
