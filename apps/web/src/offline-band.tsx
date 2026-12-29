import { useState } from 'react';
import { useConnection } from './offline/connection.ts';
import { usePath } from './path.ts';
import { momentText } from './pattern-text.ts';
import { swapVersion, useNewVersion } from './offline/version.ts';

/** 画面の上に出す、つながり具合と新しい版の知らせ。いつもは何も出さない */
export function OfflineBand() {
  const { isOffline, copyAt } = useConnection();
  if (!isOffline && copyAt === null) return <NewVersion />;
  return (
    <p className="offline-band" role="status">
      {isOffline ? '圏外です。' : 'サーバーからまだ読めていません。'}
      {copyAt !== null && <CopyTime key={copyAt} at={copyAt} />}
    </p>
  );
}

function CopyTime({ at }: { at: number }) {
  const [now] = useState(Date.now);
  return `${momentText(at, now)} の控えを見ています。`;
}

/** 書きかけの入力が消えないように、登録と編集と、印を付ける間は出さない */
export const isWriting = (path: string) => /\/(?:(?:new|edit)(?:\/details)?|marks)$/.test(path);

function NewVersion() {
  const hasNew = useNewVersion();
  const path = usePath();
  const [isSwapping, setSwapping] = useState(false);
  if (!hasNew || isWriting(path) || path === '/settings/agent') return null;
  return (
    <p className="offline-band" role="status">
      新しい版の画面があります。
      <button
        type="button"
        disabled={isSwapping}
        onClick={() => {
          setSwapping(true);
          void swapVersion().then(() => {
            window.location.reload();
          });
        }}
      >
        入れ替える
      </button>
    </p>
  );
}
