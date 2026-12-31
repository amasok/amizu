import { PATTERN_LIMITS as LIMITS } from '../limits.ts';
import { idSchema, type Op, type Part, type PatternData } from '../schema.ts';
import { roundSize, solveRings } from '../shape3d/profile.ts';

type Rounds = Part['rounds'];

/** 作りたい形と寸法 (mm)。高さは、編み始めから編み終わりまで */
export type ShapeRequest =
  | { shape: 'sphere'; diameter: number }
  /** 縦だけを伸び縮みさせた球 */
  | { shape: 'ellipsoid'; diameter: number; height: number }
  /** 底は平らで、編み終わりは開いている */
  | { shape: 'cylinder'; diameter: number; height: number }
  /** 先から編み始めて、広い側で終わる。底は開いている */
  | { shape: 'cone'; diameter: number; height: number }
  /** 平らな円 */
  | { shape: 'disc'; diameter: number };

export type GenerateInput = ShapeRequest & {
  gauge: PatternData['gauge'];
  /** 段に使う糸の ID */
  yarn: string;
  /** 綿の量。省くと、円は `none`、ほかは `firm` */
  stuffing?: Part['stuffing'];
};

export type GenerateIssue = {
  code: 'invalid_value' | 'too_small' | 'too_many_stitches' | 'too_many_rounds';
  /** 直す欄 */
  field: 'shape' | 'diameter' | 'height' | 'gauge' | 'yarn' | 'stuffing';
  /** 日本語の文 */
  message: string;
  expected: number | null;
  actual: number | null;
};

type Dimensions = { diameter: number; height: number | null };
export type GenerateResult =
  | {
      ok: true;
      /** 部品に写して使える形。どの形も、わから編み始めて、`spiral` で編む */
      part: Pick<Part, 'start' | 'mode' | 'stuffing' | 'rounds'>;
      /** できた段から計算した寸法 (mm)。円の `height` は null */
      size: Dimensions;
      /** できた寸法 - 頼まれた寸法 (mm) */
      difference: Dimensions;
    }
  | { ok: false; issues: GenerateIssue[] };

const SHAPES = ['sphere', 'ellipsoid', 'cylinder', 'cone', 'disc'];
const STUFFINGS = ['firm', 'light', 'none'];
/** わの初めの目。少ないと編みにくいので、これより減らさない */
const FIRST = { min: 4, max: 12 } as const;
/** 寸法を合わせるために、作り直す回数 */
const TRIES = 5;
/**
 * 形を計算する段の合計が、ここに届いたら作り直しをやめる。段の多い部品で、Workers の Free プランの
 * CPU 時間を使い切らないため。段が多いほど 1 段のずれが小さいので、少ない回数で足りる
 */
const ROUNDS_TO_SOLVE = 240;

const issue = (
  code: GenerateIssue['code'],
  field: GenerateIssue['field'],
  message: string,
  expected: number | null = null,
  actual: number | null = null,
): GenerateIssue => ({ code, field, message, expected, actual });

const heightWanted = (input: ShapeRequest): number | null =>
  input.shape === 'disc' ? null : input.shape === 'sphere' ? input.diameter : input.height;

const check = (input: GenerateInput): GenerateIssue[] => {
  const issues: GenerateIssue[] = [];
  const isLength = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= LIMITS.sizeMm.max;
  const range = `0 より大きく ${String(LIMITS.sizeMm.max)} 以下の数 (mm)`;
  if (!SHAPES.includes(input.shape)) {
    return [issue('invalid_value', 'shape', `shape は次のどれかです: ${SHAPES.join(' / ')}`)];
  }
  if (!isLength(input.diameter)) {
    issues.push(issue('invalid_value', 'diameter', `diameter は、${range}で書きます`));
  }
  if (input.shape !== 'sphere' && input.shape !== 'disc' && !isLength(input.height)) {
    issues.push(issue('invalid_value', 'height', `height は、${range}で書きます`));
  }
  const { min, max } = LIMITS.gauge;
  // 型の外から呼ばれても、例外にしない
  const gauge = input.gauge as Partial<Record<string, unknown>> | null | undefined;
  const isGauge = (value: unknown) => typeof value === 'number' && value >= min && value <= max;
  if (!isGauge(gauge?.['stitchMm']) || !isGauge(gauge?.['roundMm'])) {
    const text = `gauge の stitchMm と roundMm は、${String(min)} 以上 ${String(max)} 以下の数で書きます`;
    issues.push(issue('invalid_value', 'gauge', text));
  }
  if (!idSchema.safeParse(input.yarn).success) {
    issues.push(issue('invalid_value', 'yarn', 'yarn は、yarns にある糸の ID で書きます'));
  }
  if (input.stuffing !== undefined && !STUFFINGS.includes(input.stuffing)) {
    const text = `stuffing は次のどれかです: ${STUFFINGS.join(' / ')}`;
    issues.push(issue('invalid_value', 'stuffing', text));
  }
  return issues;
};

type Point = readonly [radius: number, y: number];
const ELLIPSE_POINTS = 256;
/** 編み始めから編み終わりまでの輪郭。糸で絞る端は、中心まで続ける */
const outline = (shape: ShapeRequest['shape'], radius: number, height: number): Point[] => {
  switch (shape) {
    case 'disc':
      return [
        [0, 0],
        [radius, 0],
      ];
    case 'cone':
      return [
        [0, 0],
        [radius, height],
      ];
    case 'cylinder':
      return [
        [0, 0],
        [radius, 0],
        [radius, height],
      ];
    default:
      return Array.from({ length: ELLIPSE_POINTS + 1 }, (_, i): Point => {
        const angle = (Math.PI * i) / ELLIPSE_POINTS;
        return [radius * Math.sin(angle), (height / 2) * (1 - Math.cos(angle))];
      });
  }
};

/** 輪郭に沿って等しい間隔で区切った、段ごとの半径。長さは `rounds` + 1 */
const sample = (points: readonly Point[], length: number, rounds: number): number[] => {
  const radii: number[] = [];
  let index = 1;
  let passed = 0;
  for (let i = 0; i <= rounds; i += 1) {
    const target = (length * i) / rounds;
    for (;;) {
      const [from, to] = [points[index - 1], points[index]];
      if (from === undefined || to === undefined) break;
      const step = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (passed + step >= target || index === points.length - 1) {
        const t = step > 0 ? Math.min(1, (target - passed) / step) : 1;
        radii.push(from[0] + (to[0] - from[0]) * t);
        break;
      }
      passed += step;
      index += 1;
    }
  }
  return radii;
};

const lengthOf = (points: readonly Point[]) =>
  points.reduce((sum, [r, y], i) => {
    const [pr, py] = points[i - 1] ?? [r, y];
    return sum + Math.hypot(r - pr, y - py);
  }, 0);

/** 平らな円になるように、1 段で増やす目 */
const flatStep = ({ stitchMm, roundMm }: GenerateInput['gauge']) =>
  Math.max(FIRST.min, Math.round((2 * Math.PI * roundMm) / stitchMm));

type Counted = { ok: true; counts: number[] } | { ok: false; issue: GenerateIssue };
/** 段ごとの目数 */
const countStitches = (input: GenerateInput, radius: number, height: number): Counted => {
  const { shape, gauge } = input;
  const points = outline(shape, radius, height);
  const length = lengthOf(points);
  const total = Math.max(1, Math.round(length / gauge.roundMm));
  const closes = shape === 'sphere' || shape === 'ellipsoid';
  const rounds = closes ? total - 1 : total;
  const longer: GenerateIssue['field'] =
    heightWanted(input) !== null && height > radius * 2 ? 'height' : 'diameter';
  if (rounds > LIMITS.rounds) {
    const text = `${String(rounds)} 段になり、上限の ${String(LIMITS.rounds)} 段を超えます。小さくするか、ゲージを見直してください`;
    return {
      ok: false,
      issue: issue('too_many_rounds', longer, text, LIMITS.rounds, rounds),
    };
  }
  const most = flatStep(gauge);
  const step = Math.min(FIRST.max, most);
  const widest = Math.round((2 * Math.PI * radius) / gauge.stitchMm);
  if (widest > LIMITS.stitches) {
    const text = `1 段が ${String(widest)} 目になり、上限の ${String(LIMITS.stitches)} 目を超えます。小さくするか、ゲージを見直してください`;
    return {
      ok: false,
      issue: issue('too_many_stitches', 'diameter', text, LIMITS.stitches, widest),
    };
  }
  if (widest < FIRST.min || rounds < (closes ? 3 : 1)) {
    const small = widest < FIRST.min;
    const text = 'このゲージでは小さすぎて編めません。大きくするか、細い糸のゲージにしてください';
    return {
      ok: false,
      issue: issue(
        'too_small',
        small ? 'diameter' : longer,
        text,
        small ? FIRST.min : null,
        small ? widest : null,
      ),
    };
  }
  // 円すいは少しずつ増やす。ほかは、くり返しが分かりやすいように、基準の倍数にそろえる
  const unit = shape === 'cone' ? 1 : widest < 3 * step ? Math.ceil(step / 2) : step;
  // 円柱の側面は、増し目がないので、寸法に合う数でよい
  const limit = shape === 'cylinder' ? widest : LIMITS.stitches;
  const snap = (radiusAt: number) => {
    const exact = (2 * Math.PI * radiusAt) / gauge.stitchMm;
    const near = Math.round(exact / unit) * unit;
    return Math.max(
      FIRST.min,
      shape === 'cylinder' && exact >= widest - 0.5 ? widest : Math.min(limit, near),
    );
  };
  const counts: number[] = [];
  for (const radiusAt of sample(points, length, total).slice(1, rounds + 1)) {
    const before = counts.at(-1);
    const wanted = snap(radiusAt);
    // 1 段で増やすのは平らになる数か 2 倍まで、減らすのは同じ数か半分まで
    counts.push(
      before === undefined
        ? Math.min(wanted, Math.max(step, FIRST.min))
        : Math.min(
            before + Math.min(before, most),
            Math.max(before - Math.min(Math.floor(before / 2), most), wanted),
          ),
    );
  }
  return { ok: true, counts };
};

/** 増し目か減らし目を、段に均等に置く。`shifted` なら半分ずらす */
const writeRound = (before: number | undefined, count: number, shifted: boolean): Op[] => {
  if (before === undefined || before === count) return [{ st: 'sc', n: count }];
  const grows = count > before;
  const changes = Math.abs(count - before);
  // 増し目は前の段の 1 目、減らし目は 2 目を使う
  const own = grows ? 1 : 2;
  const group = (size: number, times: number): Op[] => {
    if (times === 0) return [];
    const plain = size - own;
    const first = shifted ? Math.floor(plain / 2) : plain;
    const ops: Op[] = [
      ...(first > 0 ? [{ st: 'sc' as const, n: first }] : []),
      { st: grows ? 'inc' : 'dec' },
      ...(plain > first ? [{ st: 'sc' as const, n: plain - first }] : []),
    ];
    return times === 1 ? ops : [{ repeat: times, ops }];
  };
  const size = Math.floor(before / changes);
  const larger = before - size * changes;
  const ops: Op[] = [];
  for (const op of [...group(size + 1, larger), ...group(size, changes - larger)]) {
    const last = ops.at(-1);
    // 続く細編みは 1 つに書く
    if (last !== undefined && 'n' in last && 'n' in op)
      ops[ops.length - 1] = { ...op, n: last.n + op.n };
    else ops.push(op);
  }
  return ops;
};

/** 形と寸法とゲージから、標準の段を作る。寸法は、綿で膨らんだ後の形で合わせる。例外は投げない */
export const generateRounds = (input: GenerateInput): GenerateResult => {
  const issues = check(input);
  if (issues.length > 0) return { ok: false, issues };
  const { shape, gauge, yarn } = input;
  const stuffing = input.stuffing ?? (shape === 'disc' ? 'none' : 'firm');
  const start = { type: 'ring' } as const;
  const height = heightWanted(input);

  const build = (counts: readonly number[]) => {
    // 増減のある段が、間に平らな段を挟んでも縦に並ばないように、増減のたびに交互にずらす
    let changes = 0;
    const rounds: Rounds = counts.map((count, i) => {
      const before = counts[i - 1];
      if (before !== undefined && before !== count) changes += 1;
      return { yarn, ops: writeRound(before, count, changes % 2 === 1) };
    });
    const rings = solveRings(
      { start, stuffing },
      rounds.map(({ ops }) => roundSize(ops, gauge)),
      gauge,
    );
    const size = {
      diameter: 2 * Math.max(...rings.map(({ radius }) => radius)),
      height: height === null ? null : (rings.at(-1)?.y ?? 0),
    };
    const difference = {
      diameter: size.diameter - input.diameter,
      height: size.height === null || height === null ? null : size.height - height,
    };
    const error =
      Math.abs(difference.diameter) / input.diameter +
      Math.abs(difference.height ?? 0) / (height ?? 1);
    return { part: { start, mode: 'spiral' as const, stuffing, rounds }, size, difference, error };
  };

  // 綿で膨らむ分を見込んで、差を戻しながら作り直し、いちばん近いものを選ぶ
  let radius = input.diameter / 2;
  let tall = height ?? 0;
  let best: ReturnType<typeof build> | null = null;
  let failure: GenerateIssue | null = null;
  // 目数の丸めで、前と同じ段になることが多い
  const known = new Map<string, ReturnType<typeof build>>();
  let solved = 0;
  // 低すぎた高さと高すぎた高さのうち、いちばん新しいもの
  let low: { tall: number; off: number } | null = null;
  let high: { tall: number; off: number } | null = null;
  for (let i = 0; i < TRIES && solved < ROUNDS_TO_SOLVE; i += 1) {
    const counted = countStitches(input, radius, tall);
    if (!counted.ok) {
      failure ??= counted.issue;
      break;
    }
    const key = counted.counts.join();
    let made = known.get(key);
    if (made === undefined) {
      made = build(counted.counts);
      known.set(key, made);
      solved += counted.counts.length;
    }
    if (best === null || made.error < best.error) best = made;
    // 目数の丸めを越えられるように、差をそのまま足し引きする
    radius = Math.max(radius - made.difference.diameter / 2, input.diameter / 4);
    const off = made.difference.height ?? 0;
    if (off < 0) low = { tall, off };
    else if (off > 0) high = { tall, off };
    if (low !== null && high !== null && low.tall < high.tall) {
      // 浅い円すいは、1 段の違いで高さが大きく動く。差をそのまま引くと行き過ぎるので、間をとる
      const share = low.off / (low.off - high.off);
      tall = low.tall + (high.tall - low.tall) * Math.min(0.8, Math.max(0.2, share));
    } else {
      tall = Math.max(tall - off, (height ?? 0) / 4);
    }
  }
  if (best === null) return { ok: false, issues: failure === null ? [] : [failure] };
  const { part, size, difference } = best;
  return { ok: true, part, size, difference };
};
