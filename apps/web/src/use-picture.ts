import type { Pattern } from '@amizu/pattern';
import { useEffect, useState } from 'react';
import { loadSolid } from './with-module.tsx';

export type Picture = { state: 'drawing' } | { state: 'failed' } | { state: 'ready'; url: string };

/** 編み図から描いた、正面の絵。`pattern` が null の間は描かない */
export function usePicture(pattern: Pattern | null, pixels: number): Picture {
  const [picture, setPicture] = useState<Picture>({ state: 'drawing' });
  useEffect(() => {
    if (!pattern) return;
    let url: string | null = null;
    let current = true;
    loadSolid()
      .then(({ drawPicture }) => (current ? drawPicture(pattern, pixels) : null))
      .then(
        (blob) => {
          if (!current || !blob) return;
          url = URL.createObjectURL(blob);
          setPicture({ state: 'ready', url });
        },
        () => {
          if (current) setPicture({ state: 'failed' });
        },
      );
    return () => {
      current = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [pattern, pixels]);
  return picture;
}
