import { emailSchema, LOGIN } from '@amizu/contract';

/** 番号を送ったアドレスと時刻。番号そのものは持たない */
export interface SentCode {
  email: string;
  sentAt: number;
}

const KEY = 'amizu-sent-code';

/** このタブで送って、まだ使える番号。覚えられないブラウザでは null */
export function readSentCode(): SentCode | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Partial<SentCode>;
    const email = emailSchema.parse(value.email);
    const sentAt = Number(value.sentAt);
    const age = Date.now() - sentAt;
    return age >= 0 && age < LOGIN.codeMinutes * 60 * 1000 ? { email, sentAt } : null;
  } catch {
    return null;
  }
}

export function writeSentCode(value: SentCode | null): void {
  try {
    if (value) sessionStorage.setItem(KEY, JSON.stringify(value));
    else sessionStorage.removeItem(KEY);
  } catch {
    // 覚えられなくても、画面を読み直さなければ困らない
  }
}
