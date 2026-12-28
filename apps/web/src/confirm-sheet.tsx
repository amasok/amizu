import type { Work } from '@amizu/contract';
import { useState } from 'react';
import { ApiError, confirmVersion, messageOf, photoUrl } from './api.ts';
import { Alert } from './parts.tsx';
import { Sheet } from './sheet.tsx';
import { useMounted } from './use-mounted.ts';

/** いま見ている版を確定するかを聞く */
export function ConfirmSheet(props: {
  work: Work;
  number: number;
  onConfirmed: () => void;
  /** 開いた後に新しい版ができていたので、読み込み直す */
  onReload: () => void;
  onClose: () => void;
}) {
  const { work, number, onClose } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const isMounted = useMounted();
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
        {cover && <img src={photoUrl(work.id, cover.id)} alt="" />}
        <h2>
          版 {number} を<br />
          確定しますか
        </h2>
      </div>
      <p>「確定」の印が付きます。あとでエージェントが直しても、この版は残ります。</p>
      {error !== null && <Alert>{messageOf(error)}</Alert>}
      {isOld ? (
        <button type="button" className="button" onClick={props.onReload}>
          新しい版を見る
        </button>
      ) : (
        <button type="button" className="button" disabled={busy} onClick={() => void confirm()}>
          確定する
        </button>
      )}
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
        まだ確定しない
      </button>
    </Sheet>
  );
}
