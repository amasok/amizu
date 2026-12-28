import type { ExpandedPart, ExpandedRound, ExpandedStitch, Mark, StitchKind } from '@amizu/pattern';
import { flatFrame, type Frame, ovalFrame, type Point, spread } from './chart-frame.ts';

/** 記号 1 つ。長さの単位は、細編み 1 目の幅 */
export interface Glyph {
  mark: Mark;
  /** 表している目の数。増し目は 2 つ以上、目数に入れない鎖と引き抜きは 0 */
  stitches: number;
  /** 記号の真ん中。背の高い目では、頭 */
  at: Point;
  /** 記号の上の向き。左回りの角度で、0 が画面の上 */
  turn: number;
  /** 背の高い目の足。2 つ以上なら、まとめて 1 目にする */
  feet: Point[];
  /** 鎖の長さか、増し目と減らし目の枝の数 */
  size: number;
}
/** 糸を替えた所の帯 */
export interface Strip {
  yarn: string;
  points: Point[];
}
export interface ChartRound {
  /** 1 から数える */
  round: number;
  /** できる目 */
  stitches: number;
  reversed: boolean;
  /** 段の内側と外側の `r` */
  inner: number;
  outer: number;
  /** 記号が届く、いちばん遠い `r`。広く開いた扇は、段の外側に出る */
  reach: number;
  /** 横の広がり。往復の図だけで使う */
  left: number;
  right: number;
  glyphs: Glyph[];
  /** 立ち上がりの鎖と、段の終わりの引き抜き。目数に入れない */
  turning: Glyph[];
  strips: Strip[];
  label: Point;
}
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ChartLayout {
  frame: Frame;
  /**
   * `rings`: 細編みだけの編みぐるみ。段の帯の上に、目を等しい間隔で並べる。
   * `motif`: 前の段のどこに編み入れるかを、足の向きで見せる。`rows`: 往復編み
   */
  kind: 'rings' | 'motif' | 'rows';
  start: ExpandedPart['start']['type'] | 'middle';
  /** 作り目の鎖 */
  chains: Glyph[];
  /** 部品でいちばん目の多い糸。ほかの糸の所に帯を付ける */
  main: string;
  rounds: ChartRound[];
  box: Box;
}
/** 1 から数える段。両方の端を含む */
export interface Range {
  from: number;
  to: number;
}

type Head = { q: number; r: number };
/** 同じ目に編み入れる、続いた目 */
type Cluster = { stitches: ExpandedStitch[]; into: number[] };

const HEIGHTS: Record<StitchKind, number> = {
  ch: 0.6,
  sl: 0.6,
  sc: 1,
  hdc: 1.5,
  dc: 2,
  tr: 2.8,
  popcorn: 2,
};
/** 立ち上がりの鎖の数 */
const TURNING: Record<StitchKind, number> = {
  ch: 1,
  sl: 0,
  sc: 1,
  hdc: 2,
  dc: 3,
  tr: 4,
  popcorn: 3,
};
/** 段の番号と、つなぐ所の記号を置くために空ける幅 */
const SEAM = { spiral: 1.5, joined: 3.1, flat: 0 } as const;
const RING = 0.6;
/** 足が前の段の内側へ伸びてよい長さ */
const REACH = 0.8;

const widthOf = ({ stitches }: Cluster, rings: boolean) => {
  if (rings) return stitches.length;
  const [first] = stitches;
  const isSmall = stitches.length === 1 && (first?.st === 'sc' || first?.st === 'popcorn');
  return isSmall ? 0.95 : stitches.length * 0.85;
};

/** 鎖は、同じ目に編み入れる目に挟まれているときだけ、その組に入れる */
export function clustersOf(stitches: readonly ExpandedStitch[]): Cluster[] {
  const clusters: Cluster[] = [];
  let chains: ExpandedStitch[] = [];
  const flush = () => {
    for (const chain of chains) clusters.push({ stitches: [chain], into: [] });
    chains = [];
  };
  for (const stitch of stitches) {
    const last = clusters.at(-1);
    const [into] = stitch.into;
    if (stitch.st === 'ch') {
      chains.push(stitch);
    } else if (last && into !== undefined && last.into.length === 1 && last.into[0] === into) {
      last.stitches.push(...chains, stitch);
      chains = [];
    } else {
      flush();
      clusters.push({ stitches: [stitch], into: stitch.into });
    }
  }
  flush();
  return clusters;
}

const startCount = ({ start }: ExpandedPart) =>
  start.type === 'chain' ? start.places.length : null;

/** 細編みだけで、前の段の目をすべて拾うか */
const isPlain = (part: ExpandedPart, rounds: readonly ExpandedRound[]) =>
  rounds.every(({ round, stitches }) => {
    const before = round === 1 ? startCount(part) : part.rounds[round - 2]?.stitches.length;
    const used = new Set(stitches.flatMap(({ into }) => into)).size;
    return stitches.every(({ st }) => st === 'sc') && (before === null || used === before);
  });

const turnOf = (x: number, y: number) => Math.atan2(-x, -y);
const move = ({ x, y }: Point, turn: number, up: number): Point => ({
  x: x - Math.sin(turn) * up,
  y: y - Math.cos(turn) * up,
});

/** 作り目か、途中から描くときの 1 つ前の段 */
function beginning(part: ExpandedPart, range: Range) {
  const { start } = part;
  const flat = part.mode === 'flat';
  const chain = (at: Point, turn: number): Glyph => ({
    mark: 'ch',
    stitches: 0,
    at,
    turn,
    feet: [],
    size: 0.8,
  });
  if (range.from > 1) {
    const before = part.rounds[range.from - 2]?.stitches.length ?? 0;
    const frame = flat ? flatFrame : ovalFrame(0);
    const r = flat ? 0 : Math.max(RING, frame.radiusFor(before + SEAM[part.mode]) - 0.5);
    // 偶数段から描くときは、1 つ前の奇数段が右から左へ編んである
    const isLeftward = range.from % 2 === 0;
    const heads = Array.from({ length: before }, (_, i): Head => {
      const at = i + 0.5 - before / 2;
      return flat ? { q: isLeftward ? -at : at, r } : { q: ((i + 0.5) / before) * 2 * Math.PI, r };
    });
    return { type: 'middle' as const, frame, r, heads, chains: [] };
  }
  if (start.type === 'chain') {
    const half = (start.count - 1) / 2;
    const chains = Array.from({ length: start.count }, (_, i) =>
      chain({ x: i - half, y: flat ? 0.2 : 0 }, 0),
    );
    const frame = flat ? flatFrame : ovalFrame(start.count - 1);
    const heads = start.places.map((place, i): Head => {
      if (flat) return { q: place - half, r: 0 };
      return { q: i < start.count ? i : i - 1 + Math.PI, r: 0.2 };
    });
    return { type: start.type, frame, r: flat ? 0 : 0.3, heads, chains };
  }
  if (flat) return { type: start.type, frame: flatFrame, r: 0, heads: null, chains: [] };
  const frame = ovalFrame(0);
  if (start.type === 'ring') return { type: start.type, frame, r: RING, heads: null, chains: [] };
  const r = Math.max(0.5, frame.radiusFor(start.count * 0.85));
  const chains = Array.from({ length: start.count }, (_, i) => {
    const { x, y, nx, ny } = frame.place(((i + 0.5) / start.count) * 2 * Math.PI, r);
    return chain({ x, y }, turnOf(nx, ny));
  });
  return { type: start.type, frame, r: r + 0.25, heads: null, chains };
}

/** 目の数がいちばん多い糸 */
const mainYarn = (rounds: readonly ExpandedRound[]) => {
  const counts = new Map<string, number>();
  for (const { stitches } of rounds) {
    for (const { yarn } of stitches) counts.set(yarn, (counts.get(yarn) ?? 0) + 1);
  }
  return [...counts].reduce((most, one) => (one[1] > most[1] ? one : most), ['', 0])[0];
};

/** 1 つの部品 (か、その段の一部) の記号の場所。同じ編み図からは、いつも同じ図ができる */
export function layoutChart(part: ExpandedPart, range?: Range): ChartLayout {
  const { from, to } = range ?? { from: 1, to: part.rounds.length };
  const shown = part.rounds.slice(from - 1, to);
  const { type, frame, chains, ...begin } = beginning(part, { from, to });
  const rings = frame.round && isPlain(part, shown);
  const main = mainYarn(part.rounds);
  const seam = SEAM[part.mode];
  let base = begin.r;
  let heads: Head[] | null = begin.heads;

  const rounds = shown.map(({ round, reversed, stitches }): ChartRound => {
    /** 編む向き。丸い図の `q` は左回りなので、いつも進む向き。往復の図の奇数段は、右から左 */
    const forward = frame.round || reversed ? 1 : -1;
    const clusters = clustersOf(stitches);
    const widths = clusters.map((cluster) => widthOf(cluster, rings));
    const height = Math.max(0.8, ...stitches.map(({ st }) => HEIGHTS[st]));
    // 記号が並ぶ高さで、全部の幅が収まるまで段を外へずらす
    const ruler = rings ? 0.5 : height;
    const need = widths.reduce((sum, width) => sum + width, 0) + seam;
    const inner = Math.max(base, frame.radiusFor(need) - ruler);
    const outer = inner + height;
    const length = frame.length(inner + ruler);
    const arcOf = ({ q }: Head) => frame.toArc(q, inner + ruler) * forward;
    const previous = heads;
    const headsOf = (into: readonly number[]) => into.flatMap((i) => previous?.[i] ?? []);

    const arcs = spread(
      clusters.map(({ into }, i) => {
        const parents = rings ? [] : headsOf(into);
        const want = parents.reduce((sum, head) => sum + arcOf(head), 0) / parents.length;
        return { want: parents.length === 0 ? null : want, width: widths[i] ?? 0 };
      }),
      frame.round ? seam / 2 : -Infinity,
      frame.round ? length - seam / 2 : Infinity,
    );

    const next: Head[] = [];
    const glyphs = clusters.flatMap((cluster, i): Glyph[] => {
      const arc = arcs[i] ?? 0;
      const count = cluster.stitches.length;
      const step = (widths[i] ?? 0) / count;
      const qAt = (at: number) => frame.fromArc(at * forward, inner + ruler);
      const q = qAt(arc);
      const tall = Math.max(...cluster.stitches.map(({ st }) => HEIGHTS[st]));
      cluster.stitches.forEach(({ st }, j) => {
        const r = st === 'ch' ? outer : inner + HEIGHTS[st];
        next.push({ q: qAt(arc + (j - (count - 1) / 2) * step), r });
      });
      const centered = (mark: Mark, up: number, size: number, made = 1): Glyph => {
        const { x, y, nx, ny } = frame.place(q, up);
        return { mark, stitches: made, at: { x, y }, turn: turnOf(nx, ny), feet: [], size };
      };
      const [first] = cluster.stitches;
      if (!first) return [];
      if (cluster.stitches.every(({ st }) => st === 'sc')) {
        if (count > 1) return [centered('inc', inner + 0.5, count, count)];
        const joined = first.into.length;
        return [centered(joined > 1 ? 'dec' : 'sc', inner + 0.5, joined)];
      }
      if (count === 1 && first.st === 'ch') return [centered('ch', outer - 0.3, 0.8)];
      if (count === 1 && first.st === 'sl') return [centered('sl', inner + 0.3, 1)];

      // 足は、拾う目の頭から。遠すぎるときは、同じ向きの段の内側から
      const parents = headsOf(cluster.into);
      const feet = (parents.length > 0 ? parents : [{ q, r: inner }]).map((head) =>
        frame.place(head.q, Math.max(head.r, inner - REACH)),
      );
      const foot = {
        x: feet.reduce((sum, { x }) => sum + x, 0) / feet.length,
        y: feet.reduce((sum, { y }) => sum + y, 0) / feet.length,
      };
      const target = frame.place(q, inner + tall);
      const axis = Math.hypot(target.x - foot.x, target.y - foot.y);
      const middle = turnOf(target.x - foot.x, target.y - foot.y);
      const angle = Math.min(0.68 / axis, 2.4 / count) * (frame.round ? 1 : -forward);
      return cluster.stitches.map(({ st }, j): Glyph => {
        const turn = middle + (j - (count - 1) / 2) * angle;
        const isTall = !(st === 'ch' || st === 'sl' || st === 'sc');
        // 頭の横線が、次の段の帯に重ならないように、少し低くする
        const up = st === 'ch' ? axis - 0.2 : isTall ? axis - tall + HEIGHTS[st] - 0.14 : 0.7;
        return {
          mark: st,
          stitches: 1,
          at: move(foot, turn, up),
          turn,
          feet: isTall ? feet : [],
          size: 0.6,
        };
      });
    });

    const edge = (arcs[0] ?? 0) - (widths[0] ?? 0) / 2;
    const place = (arc: number, up: number) =>
      frame.place(frame.fromArc(arc * forward, inner + ruler), up);
    const turning: Glyph[] = [];
    if (part.mode !== 'spiral') {
      const first = stitches.find(({ st }) => st !== 'ch')?.st ?? 'ch';
      const count = TURNING[first];
      const step = HEIGHTS[first] / count;
      for (let i = 0; i < count; i += 1) {
        const at = place(frame.round ? 1.15 : edge - 0.45, inner + (i + 0.5) * step);
        turning.push({
          mark: 'ch',
          stitches: 0,
          at: { x: at.x, y: at.y },
          turn: turnOf(at.nx, at.ny) + Math.PI / 2,
          feet: [],
          size: Math.min(0.75, step * 0.95),
        });
      }
    }
    if (part.mode === 'joined') {
      const at = place(-1.1, inner + height / 2);
      turning.push({
        mark: 'sl',
        stitches: 0,
        at: { x: at.x, y: at.y },
        turn: 0,
        feet: [],
        size: 1,
      });
    }

    const strips: Strip[] = [];
    if (rings) spreadHeads(next, frame, inner + ruler, seam);
    for (let i = 0; i < stitches.length; i += 1) {
      const yarn = stitches[i]?.yarn ?? main;
      if (yarn === main) continue;
      const first = i;
      while (stitches[i + 1]?.yarn === yarn) i += 1;
      const a = arcOf(next[first] ?? { q: 0, r: 0 }) - 0.42;
      const b = arcOf(next[i] ?? { q: 0, r: 0 }) + 0.42;
      const pieces = frame.round ? Math.ceil((b - a) / 0.5) : 1;
      strips.push({
        yarn,
        points: Array.from({ length: pieces + 1 }, (_, k) => {
          const { x, y } = place(a + ((b - a) * k) / pieces, inner + 0.1);
          return { x, y };
        }),
      });
    }

    const across = next.map(({ q }) => q);
    base = outer;
    heads = next;
    const { x, y } = frame.round ? frame.place(0, inner + height / 2) : { x: 0, y: 0 };
    return {
      round,
      stitches: stitches.length,
      reversed,
      inner,
      outer,
      reach: Math.max(outer, ...glyphs.map(({ at }) => frame.distance(at) + 0.3)),
      left: Math.min(...across.map((x) => x - 0.5), ...glyphs.map(({ at }) => at.x - 0.4)),
      right: Math.max(...across.map((x) => x + 0.5), ...glyphs.map(({ at }) => at.x + 0.4)),
      glyphs,
      turning,
      strips,
      label: { x, y: frame.round ? y : -(inner + height / 2) },
    };
  });
  return finish({
    frame,
    kind: !frame.round ? 'rows' : rings ? 'rings' : 'motif',
    start: type,
    chains,
    main,
    rounds,
  });
}

/** 等しい間隔の図では、増し目も 1 目ずつの場所に直す。糸の帯が、目の境と合うように */
function spreadHeads(heads: Head[], frame: Frame, r: number, seam: number) {
  const step = (frame.length(r) - seam) / heads.length;
  heads.forEach((head, i) => {
    head.q = frame.fromArc(seam / 2 + (i + 0.5) * step, r);
  });
}

/** 往復の図で、左右に段の番号と矢印を置く幅 */
export const SIDE = 3.8;

/** 全体の広さと、往復の図の番号の場所を決める */
function finish(layout: Omit<ChartLayout, 'box'>): ChartLayout {
  const { frame, chains, rounds } = layout;
  const top = Math.max(...rounds.map(({ reach }) => reach)) + 0.5;
  if (frame.round) {
    const half = frame.length(0) / 4 + top;
    return { ...layout, box: { x: -half, y: -top, width: 2 * half, height: 2 * top } };
  }
  const xs = chains.map(({ at }) => at.x);
  const left = Math.min(...xs.map((x) => x - 0.5), ...rounds.map((one) => one.left));
  const right = Math.max(...xs.map((x) => x + 0.5), ...rounds.map((one) => one.right));
  // 大きく傾いた扇は、作り目より下に出ることがある
  const bottom = Math.max(
    0.7,
    ...rounds.flatMap(({ glyphs }) => glyphs.map(({ at }) => at.y + 0.4)),
  );
  return {
    ...layout,
    rounds: rounds.map((one) => ({
      ...one,
      label: { x: one.reversed ? left - 1.7 : right + 1.7, y: one.label.y },
    })),
    box: { x: left - SIDE, y: -top, width: right - left + 2 * SIDE, height: top + bottom },
  };
}

/** 初めの `count` 段だけの図 */
export const takeRounds = (layout: ChartLayout, count: number): ChartLayout =>
  count >= layout.rounds.length
    ? layout
    : finish({ ...layout, rounds: layout.rounds.slice(0, count) });

/** 点がある段。なければ null */
export function roundAt(layout: ChartLayout, point: Point): number | null {
  const r = layout.frame.distance(point);
  return layout.rounds.find(({ inner, outer }) => r >= inner && r < outer)?.round ?? null;
}

/** 一度に描く上限。超える部品は、段の範囲に分ける */
export const CHART_LIMITS = { stitches: 3_000, rounds: 40 } as const;

export function chartRanges(part: ExpandedPart): Range[] {
  const ranges: (Range & { stitches: number })[] = [];
  for (const { round, stitches } of part.rounds) {
    const last = ranges.at(-1);
    if (
      last &&
      last.stitches + stitches.length <= CHART_LIMITS.stitches &&
      round - last.from < CHART_LIMITS.rounds
    ) {
      last.to = round;
      last.stitches += stitches.length;
    } else {
      ranges.push({ from: round, to: round, stitches: stitches.length });
    }
  }
  return ranges.map(({ from, to }) => ({ from, to }));
}
