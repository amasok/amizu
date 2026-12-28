import type { Passkey, Token } from '@amizu/contract';

/** 0 時からの日数。端末の時刻で数える */
export const dayOf = (time: number) => {
  const date = new Date(time);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / (24 * 60 * 60 * 1000);
};

export function dateText(time: number, now: number): string {
  const date = new Date(time);
  const day = `${String(date.getMonth() + 1)} 月 ${String(date.getDate())} 日`;
  const year = date.getFullYear();
  return year === new Date(now).getFullYear() ? day : `${String(year)} 年 ${day}`;
}

/** 「今日」「きのう」か、日付と `suffix` */
function lastDayText(time: number, now: number, suffix = ''): string {
  const days = dayOf(now) - dayOf(time);
  return days <= 0 ? '今日' : days === 1 ? 'きのう' : dateText(time, now) + suffix;
}

/** 「12 月 20 日に登録、きのう使用」 */
export function passkeyText({ createdAt, lastUsedAt }: Passkey, now: number): string {
  const added = `${dateText(createdAt, now)}に登録`;
  if (lastUsedAt === null) return `${added}、未使用`;
  return `${added}、${lastDayText(lastUsedAt, now, 'に')}使用`;
}

/** 残りがこの日数より少なくなったら、目立たせる */
const SOON = 7;

/** 「最後に使った日 きのう」と「あと 82 日」。`soon` なら、期限を目立たせる */
export function tokenText({ lastUsedAt, expiresAt }: Token, now: number) {
  const used =
    lastUsedAt === null ? 'まだ使っていません' : `最後に使った日 ${lastDayText(lastUsedAt, now)}`;
  const left = Math.ceil((expiresAt - now) / (24 * 60 * 60 * 1000));
  const expiry = left > 0 ? `あと ${String(left)} 日` : '期限が切れました';
  return { used, expiry, soon: left <= SOON };
}

/** 写真の量。1 GB = 1,000 MB で数える */
export function bytesText(bytes: number): string {
  if (bytes > 0 && bytes < 1_000_000) return '1 MB 未満';
  const megabytes = Math.round(bytes / 1_000_000);
  return megabytes < 1_000 ? `${String(megabytes)} MB` : `${String(megabytes / 1_000)} GB`;
}
