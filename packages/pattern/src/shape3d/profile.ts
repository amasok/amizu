import type { Op, Part, Pattern, StitchKind } from '../schema.ts';
import { center, type Lobes, lobesOf, sampleAt, smoothstep, type Uneven } from './uneven.ts';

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
  /** 場所ごとのずれ。`y` と `radius` は、その平均になる。なければ、どこも同じ高さと丸さ */
  lobes?: Lobes;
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

/** 編み地が伸び縮みする割合。幅と高さが同じ目なら、1 段に 6 目ずつ増やす円は、これで平らになる */
const GIVE = 0.95;
/**
 * 縦長の目で平らな円を編むと、段が目の幅まで縮んで、同じ 6 目ずつで平らになる。
 * 傾きは、平らになる増し方に対する割合で表す
 */
const SQUEEZE = {
  /** ここまでの傾きなら縮まない。1 段に 4 目ずつ (約 0.67) の円すいは、目の高さのまま立つ */
  from: 0.7,
  /**
   * 縮む下限。細編みの目安のゲージは、いちばん縦長でも幅の 1.2 倍ほど。1.33 倍 (この逆数) を超えるのは
   * 測り違いのことが多く、編み地もそこまでは縮まないので、平らにせず円すいのまま見せる
   */
  least: 0.75,
} as const;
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

/** 山や張り出しの付け方 */
const LOBE = {
  /** 近くの目が 1 つ増えるごとに、編み地が外へ折れる角度と、その上限。隣の低い所に引かれるので、真横までは折れない */
  turn: (35 * Math.PI) / 180,
  most: (60 * Math.PI) / 180,
  /** 平らに編んだ角は、辺より √2 倍まで外へ出る */
  corner: Math.SQRT2 - 1,
  /** いちばん低い所の、段の高さ (細編みを 1 とする) */
  least: 0.2,
  /** 立った編み地で、細編み 1 段ごとに残るずれの割合。平らな編み地では、そのまま残る */
  keep: 0.75,
  /** これより小さいずれ (細編みの高さに対する割合) は、なくす */
  least_seen: 0.02,
} as const;

/** 1 段の中のずれ。`angle` は、平均の進む向き (真上が 0、外が 90 度) */
type Swing = {
  out: Float64Array;
  up: Float64Array;
  angle: number;
  /** むらの大きさ。0 から 1 */
  weight: number;
};

/** 前の段までのずれを、いまの段へ運ぶ。立った編み地は、丸い形に戻っていく */
const carry = (
  before: Float64Array,
  below: Float64Array | undefined,
  angle: number,
  rows: number,
  /** 前の輪に対する、いまの輪の半径 */
  growth: number,
): Float64Array => {
  const kept = 1 - (1 - LOBE.keep) * Math.cos(angle) ** 2;
  // 輪がすぼまると、山も一緒に小さくなる。中心まで閉じれば、ずれは残らない
  const rate = kept ** rows * Math.min(1, growth);
  const samples = before.length;
  const values = before.map(
    (value, j) => rate * (below ? sampleAt(before, below[j] ?? j / samples) : value),
  );
  // 編み入れる場所が偏ると、運んだ後の平均が 0 からずれる
  center(values);
  return values;
};

/** 円に近い輪が、ずれのために長くなる割合 */
const stretch = (radius: number, out: Float64Array, up: Float64Array): number => {
  const samples = out.length;
  const step = (2 * Math.PI) / samples;
  let length = 0;
  for (let j = 0; j < samples; j += 1) {
    const next = (j + 1) % samples;
    const [a, b] = [out[j] ?? 0, out[next] ?? 0];
    const across = step * Math.max(0, radius + (a + b) / 2);
    const rise = (up[next] ?? 0) - (up[j] ?? 0);
    length += Math.sqrt(across * across + (b - a) ** 2 + rise * rise);
  }
  return radius > 1e-9 ? length / (2 * Math.PI * radius) : 1;
};

type Target = { straight: number; natural: number; length: number };

/** 隣の輪の半径が決まっているときの、次の輪の半径。広がりも縮みも、段の高さまで */
const reachable = (natural: number, length: number, below: number) =>
  Math.min(Math.max(natural, below - length, 0), below + length);

/**
 * 半径が `spread` だけ変わる段の、編み地に沿った長さ。平らに近い段だけ、目の幅まで縮める。
 * 増減が平らになる数を超えれば、縮まずに広がる
 */
const settledLength = (length: number, spread: number, { stitchMm, roundMm }: Gauge): number => {
  const flat = Math.min(1, Math.max(SQUEEZE.least, stitchMm / roundMm));
  const slope = Math.abs(spread) / (length * GIVE);
  if (slope >= flat) return length * Math.min(1, slope);
  return length * (1 - (1 - flat) * smoothstep(SQUEEZE.from, 1, slope / flat));
};

/**
 * むらのある段の、場所ごとの進む向きと長さを決める。平均の半径と段の高さは `targets` に戻すので、
 * この後の計算は、むらのない部品と同じ
 */
const swingRounds = (
  targets: Target[],
  uneven: readonly (Uneven | null)[],
  hole: number,
  gauge: Gauge,
): (Swing | null)[] => {
  const { roundMm } = gauge;
  let below = hole;
  let before = 0;
  let out: Float64Array | null = null;
  let up: Float64Array | null = null;
  return targets.map((target, i) => {
    const { length, straight } = target;
    const mark = uneven[i];
    let { natural } = target;
    if (out !== null && up !== null) {
      // 輪郭が波打つ分、同じ目数でも平均の半径は小さい。平らな編み地では、目数の余りとして残す
      natural /= 1 + (stretch(below, out, up) - 1) * Math.cos(before) ** 2;
      target.natural = natural;
    }
    let radius = reachable(natural, length, below);
    const settled = settledLength(length, radius - below, gauge);
    const slope = Math.min(1, Math.max(-1, (radius - below) / (settled * GIVE)));
    const angle = Math.asin(slope);
    let swing: Swing | null = null;
    if (mark?.raises) {
      const way = { angle, before, length: settled, roundMm, first: i === 0 };
      swing = swingRound(mark, way, straight, below);
      const [dr, dy] = [center(swing.out), center(swing.up)];
      swing.angle = Math.atan2(dr, dy);
      // 目数どおりの半径に届かない段でも、むらが小さければ、むらのない段と同じに扱う
      const rest = natural - radius;
      radius = Math.max(0, radius + dr - settled * slope);
      target.natural = radius + rest * (1 - swing.weight);
      target.length = Math.max(LOBE.least * roundMm, Math.sqrt(dr * dr + dy * dy));
    }
    const last = swing?.angle ?? angle;
    if (out !== null && up !== null) {
      const rows = length / roundMm;
      const growth = radius / Math.max(below, 1e-9);
      out = carry(out, mark?.below, last, rows, growth);
      up = carry(up, mark?.below, last, rows, growth);
    }
    if (swing !== null) {
      out = out === null ? swing.out : sum(out, swing.out);
      up = up === null ? swing.up : sum(up, swing.up);
    }
    below = radius;
    before = last;
    return swing;
  });
};
const sum = (a: Float64Array, b: Float64Array) => a.map((value, j) => value + (b[j] ?? 0));

const swingRound = (
  { tall, extra, gathered, corner }: Uneven,
  {
    angle,
    before,
    length,
    roundMm,
    first,
  }: { angle: number; before: number; length: number; roundMm: number; first: boolean },
  straight: number,
  below: number,
): Swing => {
  // わに編み入れる段は、増減を持たない。長円の両端の増し目は、断面の丸みとして数えてある
  const local = first ? 0 : gathered * Math.max(0, 1 - straight / Math.max(below, 1e-9));
  const samples = tall.length;
  const [out, up] = [new Float64Array(samples), new Float64Array(samples)];
  let range = 0;
  for (const value of tall) range = Math.max(range, Math.abs(value));
  // 高い目で作った角は、もう外へ出ている
  const point = LOBE.corner * local * Math.max(0, 1 - 2 * range);
  for (let j = 0; j < samples; j += 1) {
    const own = before + LOBE.most * Math.tanh((LOBE.turn * (extra[j] ?? 0)) / LOBE.most);
    const turned = Math.min(Math.PI / 2, Math.max(-Math.PI / 2, own));
    const way = angle + local * (turned - angle);
    const sin = Math.sin(way);
    const reach =
      Math.max(LOBE.least * roundMm, length + (tall[j] ?? 0) * roundMm) *
      (1 + point * (corner[j] ?? 0) * sin * sin);
    out[j] = reach * sin;
    up[j] = reach * Math.cos(way);
  }
  return { out, up, angle, weight: Math.min(1, local + range) };
};

/** 膨らませた後の輪に、段ごとのずれを足していく */
const addLobes = (
  rings: readonly Ring[],
  swings: readonly (Swing | null)[],
  uneven: readonly (Uneven | null)[],
  heights: readonly number[],
  roundMm: number,
): Ring[] => {
  let out: Float64Array | null = null;
  let up: Float64Array | null = null;
  return rings.map((ring, i) => {
    const below = rings[i - 1];
    if (below === undefined) return ring;
    const [dr, dy] = [ring.radius - below.radius, ring.y - below.y];
    const swing = swings[i - 1];
    const angle = Math.hypot(dr, dy) > 1e-6 ? Math.atan2(dr, dy) : (swing?.angle ?? 0);
    if (out !== null && up !== null) {
      const from = uneven[i - 1]?.below;
      const rows = (heights[i - 1] ?? 0) / roundMm;
      const growth = ring.radius / Math.max(below.radius, 1e-9);
      out = carry(out, from, angle, rows, growth);
      up = carry(up, from, angle, rows, growth);
    }
    if (swing) {
      const turn = angle - swing.angle;
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      const own = {
        out: swing.out.map((value, j) => value * cos + (swing.up[j] ?? 0) * sin),
        up: swing.up.map((value, j) => value * cos - (swing.out[j] ?? 0) * sin),
      };
      out = out === null ? own.out : sum(out, own.out);
      up = up === null ? own.up : sum(up, own.up);
    }
    if (out === null || up === null) return ring;
    // 中心を越えて、反対の側へ出ないようにする
    const lobes = lobesOf(
      out.map((value) => Math.max(value, -0.9 * ring.radius)),
      up,
    );
    const seen = Math.max(...lobes.out.map(Math.abs), -lobes.low, lobes.high);
    if (seen < LOBE.least_seen * roundMm) {
      out = null;
      up = null;
      return ring;
    }
    return { ...ring, lobes };
  });
};

type Solving = {
  y: number;
  radius: number;
  natural: number;
  length: number;
};

/**
 * 輪に編む部品の輪郭。`rings[0]` は編み始めの端、`rings[i]` は i 段目の終わり。
 * 段の間隔は、編み地に沿った長さが段の高さになるように決める
 */
export const solveRings = (
  { start, stuffing }: Pick<Part, 'start' | 'stuffing'>,
  rounds: readonly RoundSize[],
  gauge: Gauge,
  /** 鎖を輪にした穴の半径。なければ 0 */
  opening = 0,
  /** 段ごとの、高さと増減のむら。どの段にもなければ省く */
  uneven?: readonly (Uneven | null)[],
): Ring[] => {
  const { stitchMm, roundMm } = gauge;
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

  // わに編み入れる目が多いときは、真ん中に穴が開く
  const inner = sized[0];
  const gap = inner === undefined || chain > 0 ? 0 : inner.natural - inner.length;
  const hole = opening > 0 ? opening : Math.max(0, gap);
  const swings = uneven && swingRounds(sized, uneven, hole, gauge);

  const naturals = smooth(sized.map(({ natural }) => natural));
  const targets = sized.map((size, i) => ({ ...size, natural: naturals[i] ?? size.natural }));

  const points: Solving[] = [{ y: 0, radius: hole, natural: hole, length: 0 }];
  let below = { y: 0, radius: hole };
  targets.forEach(({ natural, length: full }, i) => {
    const radius = reachable(natural, full, below.radius);
    // 山のある段の長さは、縮めた後の平均になっている
    const length = swings?.[i] ? full : settledLength(full, radius - below.radius, gauge);
    const slope = Math.min(1, Math.abs(radius - below.radius) / (length * GIVE));
    below = { y: below.y + length * Math.sqrt(1 - slope * slope), radius };
    points.push({ ...below, natural, length });
  });
  inflate(points, PRESSURE[stuffing]);

  const base = points[0]?.y ?? 0;
  const straights = [Math.min(chain, targets[0]?.straight ?? 0), ...targets.map((t) => t.straight)];
  const rings = points.map(({ y, radius }, i) => ({
    y: y - base,
    radius,
    straight: straights[i] ?? 0,
  }));
  if (!uneven || !swings) return rings;
  return addLobes(
    rings,
    swings,
    uneven,
    rounds.map(({ height }) => height),
    roundMm,
  );
};

/**
 * 中の綿で外へ押し、目数の半径と段の間隔に戻すことを、決まった回数くり返す。
 * Workers の Free プランの CPU 時間に収めるため、点ごとのオブジェクトを使わず、数の配列だけで計算する
 */
const inflate = (points: Solving[], pressure: number) => {
  const last = points.length - 1;
  if (pressure === 0 || last < 1) return;
  const radii = Float64Array.from(points, ({ radius }) => radius);
  const ys = Float64Array.from(points, ({ y }) => y);
  const naturals = Float64Array.from(points, ({ natural }) => natural);
  const lengths = Float64Array.from(points, ({ length }) => length);
  const mean = lengths.reduce((sum, length) => sum + length, 0) / last;
  const closed = radii[0] === 0;
  for (let step = 0; step < STEPS; step += 1) {
    push(radii, ys, naturals, pressure * mean, mean);
    link(radii, ys, lengths);
    settle(radii, ys);
    if (closed) radii[0] = 0;
  }
  points.forEach((point, i) => {
    point.radius = at(radii, i);
    point.y = at(ys, i);
  });
};

/** 番号は、いつも配列の中にある */
const at = (values: Float64Array, i: number) => values[i] as number;

/** 動かす前の位置から全部の点の動きを決めて、外へ押し、目数の半径へ戻す */
const push = (
  radii: Float64Array,
  ys: Float64Array,
  naturals: Float64Array,
  strength: number,
  mean: number,
) => {
  const last = radii.length - 1;
  let [beforeRadius, beforeY] = [at(radii, 0), at(ys, 0)];
  let [radius, y] = [beforeRadius, beforeY];
  for (let i = 0; i <= last; i += 1) {
    const afterRadius = i < last ? at(radii, i + 1) : radius;
    const afterY = i < last ? at(ys, i + 1) : y;
    const dr = afterRadius - beforeRadius;
    const dy = afterY - beforeY;
    const length = Math.sqrt(dr * dr + dy * dy);
    // 終わりの端は、糸で絞るか相手に縫い付けるので押さない
    const free = i < last && length > 1e-9;
    // 中心に近い目ほど面が狭いので、押す力も弱い。先がとがらない
    const force = free ? (strength * Math.min(1, 0.5 + radius / (8 * mean))) / length : 0;
    const moved = radius + dy * force;
    const gap = at(naturals, i) - moved;
    radii[i] = moved + gap * (gap < 0 ? HOLD.stretched : HOLD.slack);
    ys[i] = y - dr * force;
    beforeRadius = radius;
    beforeY = y;
    radius = afterRadius;
    y = afterY;
  }
};

/** 隣の点との間を、編み始めから終わりへ、終わりから編み始めへと、段の高さに戻す */
const link = (radii: Float64Array, ys: Float64Array, lengths: Float64Array) => {
  const last = radii.length - 1;
  for (let turn = 1; turn <= 2 * last; turn += 1) {
    const i = turn <= last ? turn : 2 * last + 1 - turn;
    const dr = at(radii, i) - at(radii, i - 1);
    const dy = at(ys, i) - at(ys, i - 1);
    const distance = Math.sqrt(dr * dr + dy * dy);
    if (distance < 1e-9) continue;
    const k = (distance - at(lengths, i)) / distance / 2;
    radii[i - 1] = at(radii, i - 1) + dr * k;
    ys[i - 1] = at(ys, i - 1) + dy * k;
    radii[i] = at(radii, i) - dr * k;
    ys[i] = at(ys, i) - dy * k;
  }
};

/** 半径は 0 以上、高さは編み始めの側の点より下げない */
const settle = (radii: Float64Array, ys: Float64Array) => {
  let floor = -Infinity;
  for (let i = 0; i < radii.length; i += 1) {
    radii[i] = Math.max(0, at(radii, i));
    floor = Math.max(at(ys, i), floor);
    ys[i] = floor;
  }
};
