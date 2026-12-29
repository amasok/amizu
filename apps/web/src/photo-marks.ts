import {
  type ChangeMarks,
  MARK_KINDS,
  type MarkKind,
  type MarkPoint,
  type Photo,
  type PhotoMarks,
  type PhotoView,
  type Work,
} from '@amizu/contract';
import type { Point } from './chart-frame.ts';
import type { Box } from './chart-layout.ts';
import type { Zoom } from './zoom.ts';

export const MARKS: Record<MarkKind, { name: string; hint: string }> = {
  top: { name: 'てっぺん', hint: '本体のいちばん上。飾りやひも、金具は入れません。' },
  bottom: { name: 'いちばん下', hint: '本体のいちばん下。ぶら下がる飾りは入れません。' },
  left: { name: '左の端', hint: 'いちばん太い所の、左の端。飾りは入れません。' },
  right: { name: '右の端', hint: 'いちばん太い所の、右の端。飾りは入れません。' },
  leftEye: { name: '左の目', hint: '写真で見て、左にある目の真ん中。なければ付けません。' },
  rightEye: { name: '右の目', hint: '写真で見て、右にある目の真ん中。なければ付けません。' },
  neck: { name: '首・くびれ', hint: '首か、細くくびれた所。なければ付けません。' },
};

export const markedKinds = (marks: PhotoMarks): MarkKind[] =>
  MARK_KINDS.filter((kind) => marks[kind]);

/** 印から比率を求められる向き。上と下からの写真では、作品の高さが写らない */
const UPRIGHT: readonly PhotoView[] = ['front', 'side', 'back'];
/** 印を付ける入口を出す写真か。方向を変えた後も、付いている印は直せるようにする */
export const canMark = ({ view, marks }: Photo): boolean =>
  UPRIGHT.includes(view) || markedKinds(marks).length > 0;

/** 印を勧める写真。正面の写真のどれかに印があれば、勧めない */
export function photoToMark({ photos }: Pick<Work, 'photos'>): Photo | undefined {
  const fronts = photos.filter(({ view }) => view === 'front');
  return fronts.some(({ marks }) => markedKinds(marks).length > 0) ? undefined : fronts[0];
}

/** `kind` の次に付ける種類。まだ付けていないものを、順に、終わりまで行ったら初めから探す */
export function nextKind(marks: PhotoMarks, kind?: MarkKind): MarkKind | undefined {
  const from = kind ? MARK_KINDS.indexOf(kind) + 1 : 0;
  return [...MARK_KINDS.slice(from), ...MARK_KINDS.slice(0, from)].find((one) => !marks[one]);
}

/** 直した種類だけを送る。開いている間に、ほかの人が付けた別の印を消さないため */
export function marksToSend(before: PhotoMarks, after: PhotoMarks): ChangeMarks {
  const changes: ChangeMarks = {};
  for (const kind of MARK_KINDS) {
    const [from, to] = [before[kind], after[kind]];
    if (from?.x !== to?.x || from?.y !== to?.y) changes[kind] = to ?? null;
  }
  return changes;
}

interface Extent {
  width: number;
  height: number;
}
/** 枠の中の、写真の見え方。長さの単位は、写真の長い辺を 1 とする */
export interface Stage {
  frame: Extent;
  box: Box;
  /** 全体を出したときの、写真の長い辺の長さ (px) */
  unit: number;
}

/** 縦横の比を保って、枠の真ん中に収める */
export function stageOf(photo: Extent, frame: Extent): Stage {
  const long = Math.max(photo.width, photo.height);
  const box = { x: 0, y: 0, width: photo.width / long, height: photo.height / long };
  return { frame, box, unit: Math.min(frame.width / box.width, frame.height / box.height) };
}

/** 印の、枠の中での場所 (px) */
export function toFrame({ x, y }: Point, { frame, box, unit }: Stage, zoom: Zoom): Point {
  const scale = unit * zoom.scale;
  return {
    x: frame.width / 2 + (x * box.width - zoom.x) * scale,
    y: frame.height / 2 + (y * box.height - zoom.y) * scale,
  };
}

/** 枠の中の場所を、写真の中の位置に直す。写真の外なら、0〜1 を外れる */
export function toPhoto(at: Point, { frame, box, unit }: Stage, zoom: Zoom): Point {
  const scale = unit * zoom.scale;
  return {
    x: ((at.x - frame.width / 2) / scale + zoom.x) / box.width,
    y: ((at.y - frame.height / 2) / scale + zoom.y) / box.height,
  };
}

export const isInside = ({ x, y }: Point): boolean => x >= 0 && x <= 1 && y >= 0 && y <= 1;

/** 保存する桁に丸め、写真の中に収める */
export function toMark({ x, y }: Point): MarkPoint {
  const fit = (value: number) => Math.round(Math.min(Math.max(value, 0), 1) * 10_000) / 10_000;
  return { x: fit(x), y: fit(y) };
}

const percent = (value: number) => `${String(Math.round(value * 100))}%`;
export const placeText = ({ x, y }: MarkPoint): string =>
  `左から ${percent(x)}、上から ${percent(y)}`;
