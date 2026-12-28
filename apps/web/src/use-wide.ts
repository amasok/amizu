import { useSyncExternalStore } from 'react';

/** 作品と編み図を並べて出せる幅 */
const wide = window.matchMedia('(min-width: 60rem)');

const subscribe = (listener: () => void) => {
  wide.addEventListener('change', listener);
  return () => {
    wide.removeEventListener('change', listener);
  };
};

export const useWide = () => useSyncExternalStore(subscribe, () => wide.matches);
