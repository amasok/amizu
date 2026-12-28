import type { Op, Part, Pattern, StitchKind } from '../schema.ts';

export type Gauge = Pattern['gauge'];

/** 細編みを 1 としたときの、目の高さ */
export const STITCH_HEIGHTS: Record<StitchKind, number> = {
  ch: 0.4,
  sl: 0.4,
  sc: 1,
  hdc: 1.5,
  dc: 2,
  tr: 3,
  popcorn: 2,
};

/** 段の終わりの輪。輪に編む部品は、これを積んだ形になる */
export type Ring = {
  /** 編み始めの端からの高さ */
  y: number;
  /** 断面 (長円) の両端の丸みの半径 */
  radius: number;
  /** 断面のまっすぐな所の長さ。x の向き。鎖から始めない部品は 0 */
  straight: number;
};

/** 段の目数と、段の高さ */
export type RoundSize = { count: number; height: number };

const tallyHeights = (ops: readonly Op[]): { count: number; solid: number; total: number } => {
  const tally = { count: 0, solid: 0, total: 0 };
  const put = (st: StitchKind, n: number) => {
    tally.count += n;
    if (st === 'ch') return;
    tally.solid += n;
    tally.total += n * STITCH_HEIGHTS[st];
  };
  for (const op of ops) {
    if ('repeat' in op) {
      const once = tallyHeights(op.ops);
      tally.count += op.repeat * once.count;
      tally.solid += op.repeat * once.solid;
      tally.total += op.repeat * once.total;
    } else if ('same' in op) {
      for (const { st, n } of op.same) put(st, n);
    } else if ('together' in op) {
      put(op.st, 1);
    } else if (!('skip' in op)) {
      if (op.st === 'inc') put('sc', 2);
      else if (op.st === 'dec') put('sc', 1);
      else put(op.st, op.n);
    }
  }
  return tally;
};

/** 段の高さは、鎖編みを除いた目の高さの平均。展開せずに掛け算で数える */
export const roundSize = (ops: readonly Op[], gauge: Gauge): RoundSize => {
  const { count, solid, total } = tallyHeights(ops);
  const factor = solid > 0 ? total / solid : STITCH_HEIGHTS.ch;
  return { count, height: factor * gauge.roundMm };
};

/** 編み地が伸び縮みする割合。1 段に 6 目ずつ増やす円は、これで平らになる */
const GIVE = 0.95;
/** 輪郭を膨らませる計算の回数 */
const STEPS = 160;
/** 1 回に押し出す長さ (段の高さに対する割合) */
const PRESSURE = { firm: 0.055, light: 0.035, none: 0 } as const;
/** 目数どおりの半径に戻す強さ。編み地は、縮むより伸びにくい */
const HOLD = { stretched: 0.5, slack: 0.06 } as const;
/** 綿を入れると、鎖から離れるほど断面が円に近づく */
const ROUNDING = { firm: 1, light: 0.5, none: 0 } as const;

/**
 * 段ごとの半径を、隣の段とならす。大きな部品は「6 目増やす段」と「増やさない段」が交互に並ぶので、
 * そのまま積むと、平らな所と立った所の階段になる。段の少ない部品と両端は、目数どおりのままにする
 */
const smooth = (radii: readonly number[]): number[] => {
  let current = [...radii];
  const passes = Math.min(4, Math.floor(radii.length / 12));
  for (let pass = 0; pass < passes; pass += 1) {
    current = current.map((radius, i) => {
      const [before, after] = [current[i - 1], current[i + 1]];
      return before === undefined || after === undefined
        ? radius
        : (before + 2 * radius + after) / 4;
    });
  }
  return current;
};

type Solving = {
  y: number;
  radius: number;
  natural: number;
  length: number;
  moveRadius: number;
  moveY: number;
};
const still = { moveRadius: 0, moveY: 0 };

/**
 * 輪に編む部品の輪郭。`rings[0]` は編み始めの端、`rings[i]` は i 段目の終わり。
 * 段の間隔は、編み地に沿った長さが段の高さになるように決める
 */
export const solveRings = (
  { start, stuffing }: Pick<Part, 'start' | 'stuffing'>,
  rounds: readonly RoundSize[],
  { stitchMm }: Gauge,
  /** 鎖を輪にした穴の半径。なければ 0 */
  opening = 0,
): Ring[] => {
  const perimeter = (count: number) => count * stitchMm;
  const chain = start.type === 'chain' ? perimeter(start.count) : 0;
  const thin = stitchMm * 0.25;
  // 鎖の両側に編んだ 1 段目は、平らに広がる。その分、まっすぐな所は鎖より短い
  const turn = 2 * Math.PI * (rounds[0]?.height ?? 0);
  let along = 0;
  const sized = rounds.map(({ count, height }) => {
    along += height;
    const around = perimeter(count);
    const wanted = chain * Math.exp((-ROUNDING[stuffing] * along) / Math.max(chain, stitchMm));
    const straight = Math.max(0, Math.min(wanted, (around - turn) / 2));
    const natural = (around - 2 * straight) / (2 * Math.PI);
    return { straight, natural: chain > 0 ? Math.max(natural, thin) : natural, length: height };
  });

  const naturals = smooth(sized.map(({ natural }) => natural));
  const targets = sized.map((size, i) => ({ ...size, natural: naturals[i] ?? size.natural }));

  // わに編み入れる目が多いときは、真ん中に穴が開く
  const first = targets[0];
  const gap = first === undefined || chain > 0 ? 0 : first.natural - first.length;
  const hole = opening > 0 ? opening : Math.max(0, gap);
  const points: Solving[] = [{ y: 0, radius: hole, natural: hole, length: 0, ...still }];
  let below = { y: 0, radius: hole };
  for (const { natural, length } of targets) {
    const radius = Math.min(Math.max(natural, below.radius - length, 0), below.radius + length);
    const slope = Math.min(1, Math.abs(radius - below.radius) / (length * GIVE));
    below = { y: below.y + length * Math.sqrt(1 - slope * slope), radius };
    points.push({ ...below, natural, length, ...still });
  }
  inflate(points, PRESSURE[stuffing]);

  const base = points[0]?.y ?? 0;
  const straights = [Math.min(chain, targets[0]?.straight ?? 0), ...targets.map((t) => t.straight)];
  return points.map(({ y, radius }, i) => ({
    y: y - base,
    radius,
    straight: straights[i] ?? 0,
  }));
};

/** 中の綿で外へ押し、目数の半径と段の間隔に戻すことを、決まった回数くり返す */
const inflate = (points: Solving[], pressure: number) => {
  const first = points[0];
  if (pressure === 0 || first === undefined || points.length < 2) return;
  const closed = first.radius === 0;
  const mean = points.reduce((sum, { length }) => sum + length, 0) / (points.length - 1);
  const push = pressure * mean;
  const link = (a: Solving, b: Solving) => {
    const dr = b.radius - a.radius;
    const dy = b.y - a.y;
    const distance = Math.sqrt(dr * dr + dy * dy);
    if (distance < 1e-9) return;
    const k = (distance - b.length) / distance / 2;
    a.radius += dr * k;
    a.y += dy * k;
    b.radius -= dr * k;
    b.y -= dy * k;
  };
  for (let step = 0; step < STEPS; step += 1) {
    // 動かす前の位置から、全部の点の動きを決める
    for (let i = 0; i < points.length; i += 1) {
      const point = points[i];
      if (point === undefined) continue;
      const before = points[i - 1] ?? point;
      const after = points[i + 1] ?? point;
      const dr = after.radius - before.radius;
      const dy = after.y - before.y;
      const length = Math.sqrt(dr * dr + dy * dy);
      // 終わりの端は、糸で絞るか相手に縫い付けるので押さない
      const free = i < points.length - 1 && length > 1e-9;
      // 中心に近い目ほど面が狭いので、押す力も弱い。先がとがらない
      const force = free ? (push * Math.min(1, 0.5 + point.radius / (8 * mean))) / length : 0;
      point.moveRadius = dy * force;
      point.moveY = -dr * force;
    }
    for (const point of points) {
      point.radius += point.moveRadius;
      point.y += point.moveY;
      const gap = point.natural - point.radius;
      point.radius += gap * (gap < 0 ? HOLD.stretched : HOLD.slack);
    }
    for (let i = 1; i < points.length; i += 1) {
      const [a, b] = [points[i - 1], points[i]];
      if (a !== undefined && b !== undefined) link(a, b);
    }
    for (let i = points.length - 1; i > 0; i -= 1) {
      const [a, b] = [points[i - 1], points[i]];
      if (a !== undefined && b !== undefined) link(a, b);
    }
    let floor = -Infinity;
    for (const point of points) {
      point.radius = Math.max(0, point.radius);
      point.y = Math.max(point.y, floor);
      floor = point.y;
    }
    if (closed) first.radius = 0;
  }
};
