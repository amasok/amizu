import { useSyncExternalStore } from 'react';

/** つながり具合。`navigator.onLine` は当てにならないので、要求の結果で決める */
export interface Connection {
  isOffline: boolean;
  /** いま見せている控えの時刻。サーバーから読んだ画面なら null */
  copyAt: number | null;
  /** 控えを見せた後に、新しく読めるようになるたびに増える */
  round: number;
  /** 圏外ではないのに届かなかった、写真と裏の読み込みを、もう一度試すたびに増える */
  retry: number;
}

/** この間つながり続けたら、続けて切れたとは数えない (ミリ秒) */
const STEADY = 60_000;
/**
 * 続けて切れた回数ごとの、画面を読み直す間隔 (ミリ秒)。届かない要求と届く要求が混ざると、
 * 圏外と復帰をくり返す。読み直しがそのたびにサーバーに届くと、1 日の無料枠を使い切るため
 */
const RENEWALS = [0, 2_000, 5_000, 15_000, 30_000, 60_000, 300_000];

let state: Connection = { isOffline: false, copyAt: null, round: 0, retry: 0 };
const listeners = new Set<() => void>();

function change(changed: Partial<Connection>): void {
  const keys = Object.keys(changed) as (keyof Connection)[];
  if (keys.every((key) => state[key] === changed[key])) return;
  state = { ...state, ...changed };
  for (const listener of listeners) listener();
}

/** 間を置かずに、続けて切れた回数 */
let lapses = 0;
/** 最後につながった (か、つながって画面を読み直した) 時刻 */
let backAt = -Infinity;
let renewedAt = -Infinity;
let renewal: ReturnType<typeof setTimeout> | undefined;
let onDoubt: () => void = () => undefined;

function renewAfterBack(): void {
  backAt = renewedAt = performance.now();
  change({ copyAt: null, round: state.round + 1, isOffline: false });
}

export const connection = {
  get: () => state,
  lapses: () => lapses,
  /** 要求がサーバーに届いた。圏外から戻ったら、画面を読み直させる。戻ってばかりなら、間隔を空ける */
  reached: () => {
    if (!state.isOffline) return;
    backAt = performance.now();
    const wait = renewedAt + (RENEWALS[lapses] ?? 0) - backAt;
    if (wait <= 0) {
      renewAfterBack();
      return;
    }
    // 操作はすぐに使えるようにし、読み直しだけを待つ
    change({ isOffline: false });
    renewal = setTimeout(renewAfterBack, wait);
  },
  lost: () => {
    if (state.isOffline) return;
    clearTimeout(renewal);
    const isSteady = performance.now() - backAt >= STEADY;
    lapses = isSteady ? 0 : Math.min(lapses + 1, RENEWALS.length - 1);
    change({ isOffline: true });
  },
  /** 写真か裏の読み込みだけが届かなかった。本当に圏外かを確かめてもらう */
  doubt: () => {
    onDoubt();
  },
  /** 圏外ではなかった。写真と裏の読み込みだけを、もう一度試させる */
  retryMinor: () => {
    change({ retry: state.retry + 1 });
  },
  onDoubt: (listener: () => void) => {
    onDoubt = listener;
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
