import { useEffect, useState } from 'react';
import { messageOf } from './api.ts';

type Loaded<T> =
  { state: 'loading' } | { state: 'failed'; message: string } | { state: 'ready'; value: T };

/**
 * `load(key)` の結果。`load` は、描くたびに変わらない関数を渡す。
 * `key` が変わるときは、部品ごと作り直す (React の key を付ける)
 */
export function useLoaded<T>(load: (key: string) => Promise<T>, key = '') {
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    load(key).then(
      (value) => {
        if (current) setResult({ state: 'ready', value });
      },
      (error: unknown) => {
        if (current) setResult({ state: 'failed', message: messageOf(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [load, key, attempt]);

  return {
    result,
    setValue: (value: T) => {
      setResult({ state: 'ready', value });
    },
    retry: () => {
      setResult({ state: 'loading' });
      setAttempt(attempt + 1);
    },
  };
}
