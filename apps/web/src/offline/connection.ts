import { useSyncExternalStore } from 'react';

/** つながり具合。`navigator.onLine` は当てにならないので、要求の結果で決める */
export interface Connection {
  isOffline: boolean;
  /** いま見せている控えの時刻。サーバーから読んだ画面なら null */
  copyAt: number | null;
  /** 控えを見せた後に、新しく読めるようになるたびに増える */
  round: number;
}

let state: Connection = { isOffline: false, copyAt: null, round: 0 };
const listeners = new Set<() => void>();

function change(changed: Partial<Connection>): void {
  const keys = Object.keys(changed) as (keyof Connection)[];
  if (keys.every((key) => state[key] === changed[key])) return;
  state = { ...state, ...changed };
  for (const listener of listeners) listener();
}

export const connection = {
  get: () => state,
  /** 要求がサーバーに届いた */
  reached: () => {
    if (state.isOffline) change({ isOffline: false, copyAt: null, round: state.round + 1 });
  },
  lost: () => {
    change({ isOffline: true });
  },
  /** 控えを見せた (時刻) か、サーバーから読めた (null) */
  showCopy: (copyAt: number | null) => {
    change({ copyAt });
  },
  /** 遅れて届いた応答で、画面を新しくする */
  renew: () => {
    change({ round: state.round + 1 });
  },
};

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useConnection = () => useSyncExternalStore(subscribeConnection, connection.get);
/** 通信の要る操作を止めるか */
export const useOffline = () => useConnection().isOffline;
