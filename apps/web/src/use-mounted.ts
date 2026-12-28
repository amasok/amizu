import { useCallback, useEffect, useRef } from 'react';

/** その部品が、まだ画面にあるか。待った後に画面を移る前に確かめる */
export function useMounted(): () => boolean {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => mounted.current, []);
}
