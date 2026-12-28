import { PHOTO_LIMITS, photoViewSchema } from '@amizu/contract';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import { PHOTO_VIEWS } from './labels.ts';
import { Alert } from './parts.tsx';
import { Photo } from './photo.tsx';
import { type PhotoDraft, type PhotoDrafts, viewForNext } from './photo-drafts.ts';
import { shrink } from './shrink.ts';

export interface PhotoProblem {
  title: string;
  advice: string;
}

/** 写真を選んで並べる。送るのは、作品を保存するとき */
export function PhotoFields(props: {
  workId: string;
  value: PhotoDrafts;
  onChange: (update: (before: PhotoDrafts) => PhotoDrafts) => void;
  /** 選んだ写真を描き直している間は true */
  preparing: boolean;
  onChoose: (files: File[]) => void;
  problems: PhotoProblem[];
  disabled: boolean;
}) {
  const { value, onChange, preparing } = props;
  const { photos } = value;

  const change = (id: string, changed: Partial<PhotoDraft>) => {
    onChange((before) => ({
      ...before,
      photos: before.photos.map((photo) => (photo.id === id ? { ...photo, ...changed } : photo)),
    }));
  };
  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    // 同じファイルを、外した後にもう一度選べるようにする
    event.target.value = '';
    if (files.length > 0) props.onChoose(files);
  };

  return (
    <section className="photo-fields">
      <div className="heading">
        <h2>写真</h2>
        <small>
          {photos.length} 枚 / {PHOTO_LIMITS.perWork} 枚まで
        </small>
      </div>
      {photos.length > 0 && (
        <ul>
          {photos.map((photo, index) => {
            const name = `${String(index + 1)} 枚目`;
            return (
              <li key={photo.id}>
                {photo.url ? (
                  <img src={photo.url} alt={`${name}、${PHOTO_VIEWS[photo.view]}の写真`} />
                ) : (
                  <Photo
                    workId={props.workId}
                    id={photo.id}
                    alt={`${name}、${PHOTO_VIEWS[photo.view]}の写真`}
                  />
                )}
                <button
                  type="button"
                  aria-label={`${name}の写真を外す`}
                  disabled={props.disabled}
                  onClick={() => {
                    onChange((before) => ({
                      photos: before.photos.filter(({ id }) => id !== photo.id),
                      // 送ろうとして失敗した写真も、サーバーには届いていることがある
                      removed: photo.isNew ? before.removed : [...before.removed, photo.id],
                    }));
                  }}
                >
                  <Icon name="close" size={16} />
                </button>
                <span className="select">
                  <select
                    aria-label={`${name}の方向`}
                    value={photo.view}
                    disabled={props.disabled}
                    onChange={(event) => {
                      change(photo.id, { view: photoViewSchema.parse(event.target.value) });
                    }}
                  >
                    {photoViewSchema.options.map((view) => (
                      <option key={view} value={view}>
                        {PHOTO_VIEWS[view]}
                      </option>
                    ))}
                  </select>
                  <Icon name="down" size={18} />
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {props.problems.map(({ title, advice }, index) => (
        <Alert key={index} title={title}>
          <p>{advice}</p>
        </Alert>
      ))}
      {photos.length < PHOTO_LIMITS.perWork && (
        <label className="add-photos">
          <Icon name="camera" />
          {preparing ? '写真を読んでいます…' : '写真を足す（まとめて選べます）'}
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={preparing || props.disabled}
            onChange={choose}
          />
        </label>
      )}
      <small>
        正面・側面・上面があると、形を近づけやすくなります。定規やコインと一緒に写すと大きさの手がかりになります。
      </small>
    </section>
  );
}

/** 選んだファイルを描き直して、並べる写真に足す。「くわしく」へ移っても続くように、WorkForm が持つ */
export function usePhotoFiles(
  count: number,
  onChange: (update: (before: PhotoDrafts) => PhotoDrafts) => void,
) {
  const [preparing, setPreparing] = useState(false);
  const [problems, setProblems] = useState<PhotoProblem[]>([]);
  const urls = useRef<string[]>([]);
  useEffect(
    () => () => {
      for (const url of urls.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const choose = async (files: File[]) => {
    setPreparing(true);
    setProblems([]);
    const room = PHOTO_LIMITS.perWork - count;
    const found: PhotoProblem[] = [];
    // 大きな写真を同時に開くとメモリーが足りなくなるので、1 枚ずつ描き直す
    for (const file of files.slice(0, room)) {
      const content = await shrink(file);
      if (!content) {
        found.push(cannotOpen(file.name));
        continue;
      }
      const url = URL.createObjectURL(content);
      urls.current.push(url);
      const id = crypto.randomUUID();
      onChange((before) => {
        const view = viewForNext(before.photos);
        const added = { id, url, view, note: '', content, isNew: true, fileName: file.name };
        return { ...before, photos: [...before.photos, added] };
      });
    }
    const left = files.slice(room);
    if (left.length > 0) {
      found.push({
        title: `写真は ${String(PHOTO_LIMITS.perWork)} 枚までです`,
        advice: `足していない写真: ${left.map(({ name }) => name).join('、')}`,
      });
    }
    setProblems(found);
    setPreparing(false);
  };
  return { preparing, problems, choose };
}

const cannotOpen = (name: string): PhotoProblem => ({
  title: `${name} を開けませんでした`,
  advice: /\.hei[cf]$/i.test(name)
    ? 'このブラウザでは HEIC の写真を読めません。iPhone の Safari で選ぶか、JPEG にして選び直してください。'
    : 'このブラウザで読めない形式か、壊れたファイルです。JPEG にして選び直してください。',
});
