import { useEffect, useRef, useState } from 'react';
import { useConnection } from './offline/connection.ts';
import { photoUrl } from './offline/photos.ts';

/** 登録してある写真。端末の控えか、サーバーから読む。どちらもなければ、そう書いた枠を出す */
export function Photo(props: {
  workId: string;
  id: string;
  alt: string;
  className?: string;
  /** 見える所に近づいてから読む */
  lazy?: boolean;
}) {
  const { workId, id, lazy = false } = props;
  const { round, retry, isOffline } = useConnection();
  const [shown, setShown] = useState<{ id: string; url: string | null } | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const broken = useRef('');
  const isReady = shown?.id === id && shown.url !== null;
  useEffect(() => {
    if (isReady) return;
    let current = true;
    const load = () => {
      photoUrl(workId, id).then(
        (url) => {
          if (current) setShown({ id, url });
        },
        () => {
          if (current) setShown({ id, url: null });
        },
      );
    };
    const element = image.current;
    let observer: IntersectionObserver | undefined;
    if (lazy && element) {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
          observer?.disconnect();
          load();
        },
        { rootMargin: '400px' },
      );
      observer.observe(element);
    } else {
      load();
    }
    return () => {
      current = false;
      observer?.disconnect();
    };
    // `round` か `retry` が進んだら (つながったら)、読めなかった写真を読み直す
  }, [workId, id, lazy, round, retry, isReady]);

  if (shown?.id === id && shown.url === null) {
    const why = isOffline ? '控えなし' : '読めません';
    const label = props.alt && `${props.alt}（${why}）`;
    return (
      <span
        className={`no-photo ${props.className ?? ''}`}
        {...(label && { role: 'img', 'aria-label': label })}
      >
        {why}
      </span>
    );
  }
  return (
    <img
      ref={image}
      className={props.className}
      alt={props.alt}
      {...(isReady && { src: shown.url ?? '' })}
      onError={() => {
        const show = (url: string | null) => {
          setShown({ id, url });
        };
        // 壊れた控えなら、1 回だけサーバーから読み直す
        if (broken.current === id) show(null);
        else {
          photoUrl(workId, id, true).then(show, () => {
            show(null);
          });
        }
        broken.current = id;
      }}
    />
  );
}
