import { useEffect, useRef, useState } from 'react';
import { ApiError, messageOf } from './api.ts';
import { useConnection } from './offline/connection.ts';

type Loaded<T> =
  { state: 'loading' } | { state: 'failed'; message: string } | { state: 'ready'; value: T };

/**
 * `load(key)` の結果。`load` は、描くたびに変わらない関数を渡す。
 * `key` が変わるときは、部品ごと作り直す (React の key を付ける)。
 * 圏外から戻ったら、出している画面を残したまま読み直す。`keep` なら読み直さない
 */
export function useLoaded<T>(
  load: (key: string) => Promise<T>,
  key = '',
  { keep = false }: { keep?: boolean } = {},
) {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const { round } = useConnection();
  const renewal = keep ? 0 : round;
  /** いちばん新しい読み込みか、画面での変更。それより前の読み込みの結果は使わない */
  const latest = useRef(0);

  useEffect(() => {
    latest.current += 1;
    const mine = latest.current;
    load(key).then(
      (value) => {
        if (latest.current !== mine) return;
        // 変わっていなければ、立体や記号図を描き直させない
        setResult((before) =>
          before.state === 'ready' && isSame(before.value, value)
            ? before
            : { state: 'ready', value },
        );
      },
      (error: unknown) => {
        if (latest.current !== mine) return;
        const isGone = error instanceof ApiError && error.code === 'not_found';
        // 読み直しの失敗では、出している画面を消さない
        const failed = { state: 'failed', message: messageOf(error) } as const;
        setResult((before) => (before.state === 'ready' && !isGone ? before : failed));
      },
    );
    return () => {
      latest.current += 1;
    };
  }, [load, key, attempt, renewal]);

  return {
    result,
    setValue: (value: T) => {
      latest.current += 1;
      setResult({ state: 'ready', value });
    },
    retry: () => {
      setResult({ state: 'loading' });
      setAttempt(attempt + 1);
    },
  };
}

const isSame = (before: unknown, after: unknown) =>
  before === after || JSON.stringify(before) === JSON.stringify(after);
