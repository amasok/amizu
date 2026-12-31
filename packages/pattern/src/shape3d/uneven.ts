import type { Op, StitchKind } from '../schema.ts';
import { STITCH_HEIGHTS } from './profile.ts';

/**
 * 段の終わりの輪の、まわりの場所ごとのずれ (mm)。山や張り出しのある部品だけが持つ。
 * 断面を一回りする長さを同じ数ずつに分けた点の値で、間は直線でつなぐ
 */
export type Lobes = {
  /** 輪の外の向き */
  out: Float64Array;
  /** 編み進む向き */
  up: Float64Array;
  /** `out` のいちばん大きい値 */
  most: number;
  /** `up` の範囲 */
  low: number;
  high: number;
};

/** 高さか増減にむらのある段を、輪を分けた点ごとに読んだもの */
export type Uneven = {
  /** 山を作るか。false なら、増減が片寄って、前の段との並びがずれるだけの段 */
  raises: boolean;
  /** その場所の目の高さと、段の平均との差 (細編みを 1 とする) */
  tall: Float64Array;
  /** 近くの目のうち、増えた数。減れば負 */
  extra: Float64Array;
  /** 真下になる、前の段の場所 (一回りを 1 とする) */
  below: Float64Array;
  /** 増減が何か所かに集まっている度合い。0 なら、均等に散らばっている */
  gathered: number;
  /** 平らに編んだときに、角になる度合い。0 から 1 */
  corner: Float64Array;
};

/**
 * 輪を分ける数。目が多ければ細かく分ける。ただし、山のある段とその後の段が、編み図の全部で
 * `rounds` を超えれば粗くして、計算の量 (点の数) に上限を置く
 */
const SAMPLES = { few: 24, usual: 48, many: 96, stitches: 72, rounds: 32 } as const;
export const samplesFor = (stitches: number, rounds: number): number => {
  if (rounds > SAMPLES.rounds) return SAMPLES.few;
  return stitches > SAMPLES.stitches ? SAMPLES.many : SAMPLES.usual;
};

/** 高さをならす幅。隣り合う目は、頭がつながっている */
const HEIGHT_WINDOW = 2;
/** 増減が集まっているかを見る幅 */
const EXTRA_WINDOW = 5;
/**
 * 増減の集まり方。どの `EXTRA_WINDOW` にも増し目が 1 つまでなら、均等に散らした段とみなす。
 * `from` から `to` まで、少しずつ効かせる
 */
const GATHERED = { from: 1.1, to: 2 } as const;

/** `from` から `to` まで、0 から 1 へなだらかに増える */
export const smoothstep = (from: number, to: number, value: number) => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * 山になりえない段を、目を並べずに見分ける。高さがそろい、増減がないか、
 * 1 目の増減を 3 か所以上に同じ間隔で置いた段
 */
const isEven = (ops: readonly Op[]): boolean => {
  let height = 0;
  let changes = 0;
  const level = (st: StitchKind) => {
    if (!standing(st)) return true;
    height ||= STITCH_HEIGHTS[st];
    return height === STITCH_HEIGHTS[st];
  };
  const read = (list: readonly Op[], isInner: boolean): boolean =>
    list.every((op) => {
      if ('repeat' in op) {
        if (isInner) return false;
        const before = changes;
        if (!read(op.ops, true)) return false;
        const once = changes - before;
        // 繰り返しのほかにも増減があるか、1 回に 2 つ以上なら、並べて調べる
        if (once > 0 && (once > 1 || before > 0 || op.repeat < 3 || list.length > 1)) return false;
        return true;
      }
      if ('same' in op || 'skip' in op || 'together' in op) return false;
      if (op.st === 'inc' || op.st === 'dec') {
        changes += 1;
        return isInner && level('sc');
      }
      return op.st !== 'ch' && level(op.st);
    });
  return read(ops, false);
};

/** 編み地の縁を押し上げる目。鎖編みは隣の目の頭に渡り、玉編みは手前へふくらむ */
const standing = (st: StitchKind) => st !== 'ch' && st !== 'popcorn';

/** できる目ごとの、高さと、使う前の段の目の数。飛ばした目は、両隣に半分ずつ分ける */
const layOut = (ops: readonly Op[]) => {
  const heights: number[] = [];
  const uses: number[] = [];
  let skipped = 0;
  /** 段の初めに飛ばした目のうち、段の終わりの目に付ける分 */
  let wrapped = 0;
  const put = (st: StitchKind, from: number) => {
    heights.push(standing(st) ? STITCH_HEIGHTS[st] : 0);
    uses.push(from + skipped);
    skipped = 0;
  };
  const read = (list: readonly Op[]) => {
    for (const op of list) {
      if ('repeat' in op) {
        for (let i = 0; i < op.repeat; i += 1) read(op.ops);
      } else if ('same' in op) {
        const total = op.same.reduce((sum, { n }) => sum + n, 0);
        for (const { st, n } of op.same) {
          for (let i = 0; i < n; i += 1) put(st, 1 / total);
        }
      } else if ('skip' in op) {
        const last = uses.length - 1;
        if (last < 0) wrapped += op.skip / 2;
        else uses[last] = (uses[last] ?? 0) + op.skip / 2;
        skipped += op.skip / 2;
      } else if ('together' in op) {
        put(op.st, op.together);
      } else if (op.st === 'inc') {
        put('sc', 0.5);
        put('sc', 0.5);
      } else if (op.st === 'dec') {
        put('sc', 2);
      } else {
        for (let i = 0; i < op.n; i += 1) put(op.st, op.st === 'ch' ? 0 : 1);
      }
    }
  };
  read(ops);
  const last = uses.length - 1;
  if (last >= 0) uses[last] = (uses[last] ?? 0) + skipped + wrapped;
  return { heights, uses };
};

/** 輪に並んだ数の、先頭からの合計。`at(s)` は、`s` 番目 (端数も負も可) までの合計 */
const summing = (values: ArrayLike<number>) => {
  const count = values.length;
  const sums = new Float64Array(count + 1);
  for (let i = 0; i < count; i += 1) sums[i + 1] = (sums[i] ?? 0) + (values[i] ?? 0);
  const whole = sums[count] ?? 0;
  const at = (s: number) => {
    const lap = Math.floor(s / count);
    const left = s - lap * count;
    const i = Math.min(count - 1, Math.floor(left));
    return lap * whole + (sums[i] ?? 0) + (left - i) * (values[i] ?? 0);
  };
  return {
    count,
    whole,
    at,
    around: (s: number, width: number) => at(s + width / 2) - at(s - width / 2),
  };
};

/** 編み入れる場所が、均等に並べた場所から 1 目より多くずれるか */
const drifts = ({ count, whole, at }: ReturnType<typeof summing>): boolean => {
  for (let i = 1; i < count; i += 1) {
    if (Math.abs(at(i) - (i * whole) / count) > 1) return true;
  }
  return false;
};

const WIDE_STEPS = 6;
/**
 * `s` 番目の近くで増えた目の数。離れるほど軽く数え、一回りの 1 / 8 より先は数えない。
 * 幅が 1 / 8 の枠を、少しずつずらした平均で出す
 */
const widely = ({ count, around }: ReturnType<typeof summing>, s: number): number => {
  const width = count / 8;
  let sum = 0;
  for (let k = 0; k < WIDE_STEPS; k += 1) {
    sum += width - around(s + ((k + 0.5) / WIDE_STEPS - 0.5) * width, width);
  }
  return sum / WIDE_STEPS;
};

/**
 * 段のむらを読む。むらのない段は null で、輪は今までどおりの丸い形になる。
 * `seam` は、断面を一回りする長さに対する、段の編み始めの位置
 */
export const readUneven = (ops: readonly Op[], samples: number, seam: number): Uneven | null => {
  if (isEven(ops)) return null;
  const { heights, uses } = layOut(ops);
  const total = heights.length;
  if (total < 3) return null;

  const solid = summing(heights.map((height) => (height > 0 ? 1 : 0)));
  const height = summing(heights);
  const used = summing(uses);
  const first = heights.find((one) => one > 0);
  const isLevel = heights.every((one) => one === 0 || one === first);
  const mean = solid.whole > 0 ? height.whole / solid.whole : 0;

  // どの目も前の段を使わない (鎖だけの) 段と、わに編み入れる段は、増減を数えない
  const window = Math.min(EXTRA_WINDOW, total / 2);
  let [least, greatest] = [Infinity, -Infinity];
  for (let i = 0; i < total; i += 1) {
    const extra = window - used.around(i + 0.5, window);
    least = Math.min(least, extra);
    greatest = Math.max(greatest, extra);
  }
  // 貝殻編みのように、すぐ隣で増減が打ち消し合う段は、広く見るとむらがない
  let gathered = smoothstep(GATHERED.from, GATHERED.to, greatest - least);
  if (gathered > 0) {
    let wide = 0;
    for (let i = 0; i < total; i += 1) wide = Math.max(wide, Math.abs(widely(used, i + 0.5)));
    gathered *= Math.min(1, wide / Math.max(Math.abs(least), Math.abs(greatest)));
  }
  const raises = !isLevel || gathered > 0;
  if (!raises && !drifts(used)) return null;

  const [tall, extra, below, corner] = [1, 2, 3, 4].map(() => new Float64Array(samples)) as [
    Float64Array,
    Float64Array,
    Float64Array,
    Float64Array,
  ];
  // 目が点より細かいときは、点の間の分もならす
  const span = Math.max(HEIGHT_WINDOW, (2 * total) / samples);
  /** 立つ目が近くにない所で、平均に寄せる重み */
  const pull = 0.05;
  for (let j = 0; j < samples; j += 1) {
    const s = (j / samples - seam) * total;
    const [sum, count] = [height.around(s, span), solid.around(s, span)];
    tall[j] = (sum + pull * mean) / (count + pull) - mean;
    extra[j] = window - used.around(s, window);
    below[j] = used.whole > 0 ? used.at(s) / used.whole + seam : j / samples;
  }
  center(tall);
  if (gathered > 0) {
    let greatest = 1e-9;
    for (let j = 0; j < samples; j += 1) {
      corner[j] = Math.max(0, widely(used, (j / samples - seam) * total));
      greatest = Math.max(greatest, corner[j] ?? 0);
    }
    for (let j = 0; j < samples; j += 1) corner[j] = ((corner[j] ?? 0) / greatest) ** 2;
  }
  return { raises, tall, extra, below, gathered, corner };
};

/** 平均を 0 にする */
export const center = (values: Float64Array): number => {
  let sum = 0;
  for (const value of values) sum += value;
  const mean = sum / values.length;
  for (let j = 0; j < values.length; j += 1) values[j] = (values[j] ?? 0) - mean;
  return mean;
};

/** 一回りの `u` の所の値。`u` は、負でも 1 を超えてもよい */
export const sampleAt = (values: Float64Array, u: number): number => {
  const count = values.length;
  const place = (u - Math.floor(u)) * count;
  const j = Math.floor(place);
  const from = values[j % count] ?? 0;
  return from + (place - j) * ((values[(j + 1) % count] ?? 0) - from);
};

export const lobesOf = (out: Float64Array, up: Float64Array): Lobes => {
  let [most, low, high] = [-Infinity, Infinity, -Infinity];
  for (let j = 0; j < out.length; j += 1) {
    most = Math.max(most, out[j] ?? 0);
    low = Math.min(low, up[j] ?? 0);
    high = Math.max(high, up[j] ?? 0);
  }
  return { out, up, most, low, high };
};

/** 2 つの輪のずれの間。ずれのない輪は 0 とみなす */
export const mixLobes = (a: Lobes | undefined, b: Lobes | undefined, t: number) => {
  const samples = (a ?? b)?.out.length;
  if (samples === undefined) return undefined;
  const blend = (key: 'out' | 'up') =>
    Float64Array.from(
      { length: samples },
      (_, j) => (a?.[key][j] ?? 0) * (1 - t) + (b?.[key][j] ?? 0) * t,
    );
  return lobesOf(blend('out'), blend('up'));
};
