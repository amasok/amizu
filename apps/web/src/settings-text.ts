import type { Passkey } from '@amizu/contract';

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

/** 「12 月 20 日に登録、きのう使用」 */
export function passkeyText({ createdAt, lastUsedAt }: Passkey, now: number): string {
  const added = `${dateText(createdAt, now)}に登録`;
  if (lastUsedAt === null) return `${added}、未使用`;
  const days = dayOf(now) - dayOf(lastUsedAt);
  const used = days <= 0 ? '今日' : days === 1 ? 'きのう' : `${dateText(lastUsedAt, now)}に`;
  return `${added}、${used}使用`;
}

/** 写真の量。1 GB = 1,000 MB で数える */
export function bytesText(bytes: number): string {
  if (bytes > 0 && bytes < 1_000_000) return '1 MB 未満';
  const megabytes = Math.round(bytes / 1_000_000);
  return megabytes < 1_000 ? `${String(megabytes)} MB` : `${String(megabytes / 1_000)} GB`;
}
