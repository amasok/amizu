import type { Work } from '@amizu/contract';
import { type ReactNode, useState } from 'react';
import { ApiError, confirmVersion, messageOf } from './api.ts';
import { useOffline } from './offline/connection.ts';
import { Alert, OfflineNote } from './parts.tsx';
import { loadPattern, patternKey } from './pattern-data.ts';
import { Photo } from './photo.tsx';
import { Sheet } from './sheet.tsx';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';
import { usePicture } from './use-picture.ts';

/** いま見ている版を確定するかを聞く */
export function ConfirmSheet(props: {
  work: Work;
  number: number;
  /** やめるボタンの文 */
  cancel?: string;
  onConfirmed: () => void;
  /** 開いた後に新しい版ができていたので、読み込み直す */
  onReload: () => void;
  onClose: () => void;
}) {
  const { work, number, onClose } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const isMounted = useMounted();
  const isOffline = useOffline();
  const [cover] = work.photos;
  const isOld = error instanceof ApiError && error.code === 'newer_version';

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await confirmVersion(work.id, number);
      if (isMounted()) props.onConfirmed();
    } catch (reason) {
      setError(reason);
    }
    setBusy(false);
  };
  return (
    <Sheet label="確定の確認" busy={busy} onClose={onClose}>
      <div className="confirm-title">
        <Portrait workId={work.id} number={number}>
          {cover && <Photo workId={work.id} id={cover.id} alt="" />}
        </Portrait>
        <h2>
          版 {number} を<br />
          確定しますか
        </h2>
      </div>
      <p>「確定」の印が付きます。あとでエージェントが直しても、この版は残ります。</p>
      {error !== null && <Alert>{messageOf(error)}</Alert>}
      <OfflineNote>確定は、つながってからできます。</OfflineNote>
      {isOld ? (
        <button type="button" className="button" onClick={props.onReload}>
          新しい版を見る
        </button>
      ) : (
        <button
          type="button"
          className="button"
          disabled={busy || isOffline}
          onClick={() => void confirm()}
        >
          確定する
        </button>
      )}
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
        {props.cancel ?? 'まだ確定しない'}
      </button>
    </Sheet>
  );
}

/** 確定する版の立体。描けなければ `children` を出す */
function Portrait(props: { workId: string; number: number; children: ReactNode }) {
  const { result } = useLoaded(loadPattern, patternKey(props.workId, props.number));
  const pattern = result.state === 'ready' ? result.value.pattern : null;
  const picture = usePicture(pattern, 336);
  if (picture.state === 'ready') return <img className="portrait" src={picture.url} alt="" />;
  const isWaiting = result.state === 'loading' || (pattern && picture.state === 'drawing');
  return isWaiting ? <span className="portrait" /> : props.children;
}
