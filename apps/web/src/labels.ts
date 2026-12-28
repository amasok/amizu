import type { SourceKind, Status, Visibility } from '@amizu/contract';

export const SOURCE_KINDS: Record<SourceKind, string> = {
  crochet: '編み物作品',
  mascot: 'マスコット',
  other: 'その他',
};

export const STATUSES: Record<Status, string> = {
  waiting: '編み図案待ち',
  reviewing: '確認中',
  confirmed: '確定',
};

export const VISIBILITIES: Record<Visibility, string> = {
  private: '自分だけ',
  shared: '全員',
};

export const dateOf = (time: number) =>
  new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' }).format(time);
