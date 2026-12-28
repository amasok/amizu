import type { Device, PhotoView, Scope, SourceKind, Status, Visibility } from '@amizu/contract';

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
  shared: '全員（見て直せます）',
};

export const PHOTO_VIEWS: Record<PhotoView, string> = {
  front: '正面',
  side: '側面',
  back: '背面',
  top: '上面',
  bottom: '底面',
  other: 'その他',
};

export const SCOPES: Record<Scope, string> = {
  read: '見るだけ',
  write: '見る、編み図を書く',
};

export const DEVICES: Record<Device, string> = {
  phone: 'スマートフォンのパスキー',
  tablet: 'タブレットのパスキー',
  computer: 'パソコンのパスキー',
  key: '別の端末かキーのパスキー',
};
