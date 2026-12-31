import { MARK_KINDS, type MarkPoint, type Photo, type Work } from '@amizu/contract';

const digits = (scale: number) => (value: number) => Math.round(value * scale) / scale;
const thousandth = digits(1_000);
const tenth = digits(10);

/** 作品の高さが、写真の縦に写る向き */
const UPRIGHT = ['front', 'side', 'back'];

type MarkedPhoto = Pick<Photo, 'view' | 'marks'>;

const NOTE = '印は人が目で付けたもの。斜めから撮った写真では、比率は正確でない';
const NO_RATIOS =
  '比率は、縦に写した正面・側面・背面の写真で、要る印がそろい、写真の画素数が分かるときだけ出す';

/**
 * 作品の高さを 1 とした長さと、幅を 1 とした目の間隔。印が足りないものは入れない。
 * `FromBottom` は、いちばん下からの高さ
 */
function ratiosOf({ view, marks }: MarkedPhoto) {
  const { size, top, bottom, left, right, leftEye, rightEye, neck } = marks;
  const toHeight: Record<string, number> = {};
  if (!size || !UPRIGHT.includes(view)) return { toHeight, eyeGapToWidth: null };
  // 縦と横で 1 の長さが違うので、画素に直してから比べる
  const width = left && right ? Math.abs(left.x - right.x) * size.width : 0;
  const eyeGap =
    leftEye && rightEye
      ? Math.hypot((leftEye.x - rightEye.x) * size.width, (leftEye.y - rightEye.y) * size.height)
      : 0;
  const eyeGapToWidth = width > 0 && eyeGap > 0 ? thousandth(eyeGap / width) : null;

  const height = top && bottom ? (bottom.y - top.y) * size.height : 0;
  // 上下が逆か、横倒しに写っていれば、高さとして使わない
  if (!top || !bottom || height <= Math.abs(top.x - bottom.x) * size.width) {
    return { toHeight, eyeGapToWidth };
  }
  const length = (name: string, pixels: number) => {
    if (pixels > 0) toHeight[name] = thousandth(pixels / height);
  };
  const fromBottom = (name: string, points: (MarkPoint | undefined)[]) => {
    const ys = points.flatMap((point) => (point ? [point.y] : []));
    if (ys.length === 0) return;
    const y = ys.reduce((sum, one) => sum + one, 0) / ys.length;
    const ratio = ((bottom.y - y) * size.height) / height;
    // 本体の外にあるなら、押し間違いか、本体の印のほうが違う
    if (ratio >= 0 && ratio <= 1) toHeight[name] = thousandth(ratio);
  };
  length('width', width);
  if (left && right) fromBottom('widestFromBottom', [left, right]);
  fromBottom('eyesFromBottom', [leftEye, rightEye]);
  length('eyeGap', eyeGap);
  fromBottom('neckFromBottom', [neck]);
  return { toHeight, eyeGapToWidth };
}

/** 比べるもとにする高さ (mm)。編むのは目標の大きさなので、あれば先に使う */
export function registeredHeight(heights: { target: number | null; size: number | null }) {
  const { target, size } = heights;
  const height = target ?? size;
  return height === null
    ? null
    : { heightFrom: target === null ? ('size' as const) : ('target' as const), height };
}

/**
 * 写真の印と、そこから計算した比率。印がなければ null。
 * @param work 作品の高さが分かれば、比率を mm にも直す
 */
export function describeMarks(photo: MarkedPhoto, work?: Pick<Work, 'size' | 'target'>) {
  const points = MARK_KINDS.flatMap((kind) => {
    const point = photo.marks[kind];
    return point ? [[kind, point] as const] : [];
  });
  if (points.length === 0) return null;
  const { toHeight, eyeGapToWidth } = ratiosOf(photo);
  const lengths = Object.entries(toHeight);
  const hasLengths = lengths.length > 0;
  const registered = registeredHeight({
    target: work?.target?.size.heightMm ?? null,
    size: work?.size.heightMm ?? null,
  });
  return {
    points: Object.fromEntries(points),
    ...(hasLengths && { ratiosToHeight: toHeight }),
    ...(eyeGapToWidth !== null && { eyeGapToWidth }),
    ...(hasLengths &&
      registered !== null && {
        mm: {
          ...registered,
          ...Object.fromEntries(
            lengths.map(([name, ratio]) => [name, tenth(ratio * registered.height)]),
          ),
        },
      }),
    note: hasLengths || eyeGapToWidth !== null ? NOTE : `${NOTE}。${NO_RATIOS}`,
  };
}
