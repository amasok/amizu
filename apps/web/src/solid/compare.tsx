import type { Work } from '@amizu/contract';
import { assemblePattern, type Pattern } from '@amizu/pattern';
import { useMemo, useState } from 'react';
import { Photo } from '../photo.tsx';
import { noticesOf, photoNames, sortPhotos } from './labels.ts';
import { SolidView } from './solid-view.tsx';
import { DIRECTIONS } from './views.ts';

const LEFT = { ...DIRECTIONS.side, yaw: -DIRECTIONS.side.yaw };

/** 写真と、同じ向きの立体を並べる */
export function Compare({ work, pattern }: { work: Work; pattern: Pattern }) {
  const assembly = useMemo(() => assemblePattern(pattern), [pattern]);
  const photos = sortPhotos(work.photos);
  const names = photoNames(photos);
  const [index, setIndex] = useState(0);
  const [isFlipped, setFlipped] = useState(false);
  const photo = photos[index];
  const view = photo?.view ?? 'front';
  // 同じ方向の別の写真に替えたときも、向きを合わせ直す
  const homes = useMemo(
    () =>
      sortPhotos(work.photos).map(({ view }) => ({
        ...(view === 'side' && isFlipped ? LEFT : DIRECTIONS[view === 'other' ? 'front' : view]),
      })),
    [work.photos, isFlipped],
  );
  const home = homes[index] ?? DIRECTIONS.front;
  return (
    <>
      <div className="compare">
        <div className="compare-photo">
          {photo ? (
            <Photo
              workId={work.id}
              id={photo.id}
              alt={`${work.name}の${names[index] ?? ''}の写真`}
            />
          ) : (
            <p>写真がありません</p>
          )}
          <span>写真</span>
        </div>
        <div className="compare-solid">
          <SolidView
            name={work.name}
            pattern={pattern}
            assembly={assembly}
            mode="yarn"
            home={home}
            tools={
              view === 'side' ? (
                <div>
                  <button
                    type="button"
                    aria-pressed={isFlipped}
                    onClick={() => {
                      setFlipped(!isFlipped);
                    }}
                  >
                    左右を逆に
                  </button>
                </div>
              ) : (
                <div />
              )
            }
            instead={null}
          />
          <span>3D</span>
        </div>
      </div>
      {photos.length > 0 && (
        <div className="view-switch many" role="group" aria-label="写真の方向">
          {photos.map(({ id }, i) => (
            <button
              key={id}
              type="button"
              aria-pressed={i === index}
              onClick={() => {
                setIndex(i);
              }}
            >
              {names[i]}
            </button>
          ))}
        </div>
      )}
      {photo?.note && <p className="solid-text">{photo.note}</p>}
      {view === 'other' && (
        <p className="solid-text">
          方向を決めていない写真です。立体を回して、向きを合わせてください。
        </p>
      )}
      {noticesOf(assembly).map((notice) => (
        <p key={notice} className="old-version">
          {notice}
        </p>
      ))}
    </>
  );
}
