import type { PartShape } from './part.ts';
import type { Ring } from './profile.ts';
import { type End, meanRadius } from './surface.ts';
import { lobesOf, type Lobes, sampleAt } from './uneven.ts';

type Tube = PartShape & { form: 'tube' };

/** 縫い合わせた縁。変えない部品の輪は null */
export type Seam = {
  /** 相手の中の座標で、部品の正面が、相手の正面から x の向きへ回る角度 (ラジアン) */
  turn: number;
  parent: Ring[] | null;
  child: Ring[] | null;
};

const SEAM = {
  /** 縁が開いているとみなす太さ。いちばん太い所に対する割合 */
  open: 0.6,
  /** 沿わせる縁の、太さの違い (細いほう ÷ 太いほう) */
  alike: 0.7,
  /** 山とみなす、凹みからの高さ。いちばん大きい差に対する割合 */
  hill: 0.3,
  /** 山どうしが合っているとみなす重なり。いちばんよく合う所に対する割合 */
  match: 0.9,
  /** 硬さの割合がこれを超えれば、硬いほうの縁を動かさない */
  rigid: 0.95,
  /** 平らな底の真ん中の高さ。縁の凹みの高さに対する割合。1 だと、相手の面から少しはみ出すことがある */
  lift: 0.8,
} as const;
/** 輪を分ける数の上限 (`samplesFor` のいちばん細かい数) */
const FINEST = 96;

const edgeOf = ({ rings }: Tube, end: End) => rings.at(end === 'start' ? 0 : -1);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const lobe = (lobes: Lobes | undefined, key: 'out' | 'up', u: number) =>
  lobes === undefined ? 0 : sampleAt(lobes[key], u);

/** 縁の山の数。浅い凹みは数えない。山と呼べるほどの差が、編み地の厚みになければ 0 */
const hillsOf = ({ lobes }: Ring, thickness: number): number => {
  if (lobes === undefined) return 0;
  const values = lobes.out.map((value, j) => value + (lobes.up[j] ?? 0));
  const least = Math.min(...values);
  const range = Math.max(...values) - least;
  if (range < thickness) return 0;
  const from = values.indexOf(least);
  let [count, low, high, isUp] = [0, Infinity, -Infinity, true];
  for (let i = 0; i <= values.length; i += 1) {
    const value = values[(from + i) % values.length] ?? 0;
    if (isUp) {
      high = Math.max(high, value);
      if (value < high - SEAM.hill * range) [count, isUp, low] = [count + 1, false, value];
    } else {
      low = Math.min(low, value);
      if (value > low + SEAM.hill * range) [isUp, high] = [true, value];
    }
  }
  return count;
};

/**
 * 相手の縁の `u` に来る、部品の縁の `u`。`flip` は、編み進む向きが相手と逆なら -1。
 * 逆の向きも同じ式になる
 */
const placeOn = (flip: 1 | -1, turn: number, u: number) =>
  flip === 1 ? u + turn / (2 * Math.PI) : 0.5 - u - turn / (2 * Math.PI);
const placeBack = (flip: 1 | -1, turn: number, u: number) => placeOn(flip, flip * -turn, u);

/** `turn` にいちばん近い、山どうしが合う角度 */
const alignHills = (parent: Lobes, child: Lobes, flip: 1 | -1, turn: number): number => {
  const steps = Math.max(parent.out.length, child.out.length);
  const heights = (lobes: Lobes, at: (u: number) => number) =>
    Float64Array.from({ length: steps }, (_, i) => {
      const u = at(i / steps);
      return sampleAt(lobes.out, u) + sampleAt(lobes.up, u);
    });
  const own = heights(parent, (u) => u);
  // 回さないときの部品の山。`k` 個ずらすと、`k / steps` 回りだけ `turn` から離れる
  const other = heights(child, (u) => placeOn(flip, turn, u));
  const matches = own.map((_, k) =>
    own.reduce((sum, value, i) => sum + value * (other[(i + k) % steps] ?? 0), 0),
  );
  const best = Math.max(...matches);
  let nearest = Infinity;
  matches.forEach((match, k) => {
    const [before, after] = [matches[(k + steps - 1) % steps] ?? 0, matches[(k + 1) % steps] ?? 0];
    if (match < SEAM.match * best || match < before || match < after) return;
    // 頂点は、分けた点の間にある
    const bend = before + after - 2 * match;
    const place = k + (bend < 0 ? (before - after) / (2 * bend) : 0);
    const away = place > steps / 2 ? place - steps : place;
    if (Math.abs(away) < Math.abs(nearest)) nearest = away;
  });
  return Number.isFinite(nearest) ? turn + (nearest / steps) * 2 * Math.PI : turn;
};

/**
 * 端の輪を `goal` に合わせ、そこからの長さに応じて、手前の輪も少しずつ動かす。
 * 反対の端も縫い合わせるときに重ならないように、動かすのは `span` までにする。
 * `lift` は、縁から離れた所を上げる高さ
 */
const bend = (
  { rings }: Tube,
  end: End,
  goal: Ring & { lobes: Lobes },
  { span, lift }: { span: number; lift: number },
): Ring[] => {
  const samples = goal.lobes.out.length;
  const edge = rings.at(end === 'start' ? 0 : -1);
  if (edge === undefined) return rings;
  /** 部品のほかの輪も、同じ数の点で表し直す */
  const on = (ring: Ring, key: 'out' | 'up') =>
    ring.lobes?.[key].length === samples
      ? ring.lobes[key]
      : Float64Array.from({ length: samples }, (_, j) => lobe(ring.lobes, key, j / samples));
  const moves = (key: 'out' | 'up') => {
    const own = on(edge, key);
    return goal.lobes[key].map((value, j) => value - (own[j] ?? 0));
  };
  const [out, up] = [moves('out'), moves('up')];
  const bent = rings.map((ring) =>
    ring.lobes ? { ...ring, lobes: lobesOf(on(ring, 'out'), on(ring, 'up')) } : ring,
  );
  let [before, away] = [edge, 0];
  for (let k = 0; k < rings.length; k += 1) {
    const i = end === 'start' ? k : rings.length - 1 - k;
    const ring = bent[i];
    if (ring === undefined) break;
    away += Math.hypot(ring.radius - before.radius, ring.y - before.y);
    before = ring;
    if (away >= span && lift === 0) break;
    const weight = Math.max(0, 1 - away / span) ** 2;
    const radius = Math.max(0, ring.radius + weight * (goal.radius - edge.radius));
    const lobes = lobesOf(
      Float64Array.from({ length: samples }, (_, j) =>
        Math.max(-0.9 * radius, (ring.lobes?.out[j] ?? 0) + weight * (out[j] ?? 0)),
      ),
      Float64Array.from(
        { length: samples },
        (_, j) => (ring.lobes?.up[j] ?? 0) + weight * (up[j] ?? 0) + (1 - weight) * lift,
      ),
    );
    const straight = Math.max(0, ring.straight + weight * (goal.straight - edge.straight));
    bent[i] = { y: ring.y, radius, straight, lobes };
  }
  return bent;
};

/**
 * 縁から離れた所の動かし方。広がった底は真ん中まで、長い筒は縁の太さの分まで曲げる。
 * 平らな底の真ん中は、縁の凹みの近くまで上げる。山は両方の部品で一緒に下がるので、真ん中は下がらない。
 * 相手も平らなら、2 枚の編み地が重なるように、真ん中を外へ離す
 */
const easeOf = (
  { rings, size, thickness }: Tube,
  end: End,
  { lobes, ...edge }: Ring & { lobes: Lobes },
  isBothSewn: boolean,
  /** 縁を相手にゆだねる割合と、相手の丈 */
  [soft, tallness]: readonly [number, number],
) => {
  let length = 0;
  rings.forEach((ring, i) => {
    const before = rings[i - 1];
    if (before) length += Math.hypot(ring.radius - before.radius, ring.y - before.y);
  });
  const plate = isBothSewn ? 0 : Math.max(0, 1 - (2 * size.height) / Math.max(size.width, 1e-9));
  const follow = Math.max(0, 2 * soft - 1);
  const inward = Math.min(end === 'finish' ? lobes.high : -lobes.low, tallness / 2);
  const lift = plate * (SEAM.lift * follow * inward - (1 - follow) * thickness);
  return {
    span: Math.min(isBothSewn ? length / 2 : length, meanRadius(edge)),
    lift: end === 'finish' ? lift : -lift,
  };
};

const samplesOf = ({ rings }: Tube) => rings.find(({ lobes }) => lobes)?.lobes?.out.length;

/**
 * 開いた縁どうしを縫い合わせた 1 本の縁を決め、両方の部品をその縁に沿わせる。
 * 縁は、丈のある (硬い) 部品のほうに寄せる。どちらにも山がないか、縁の太さが大きく違えば null
 */
export const sewRims = (
  parent: Tube,
  child: Tube,
  {
    end,
    attach,
    turn: asked,
    isBothSewn,
  }: { end: End; attach: End; turn: number; isBothSewn: { parent: boolean; child: boolean } },
): Seam | null => {
  const [rim, own] = [edgeOf(parent, end), edgeOf(child, attach)];
  if (rim === undefined || own === undefined || !(rim.lobes ?? own.lobes)) return null;
  const isOpen = ({ rings }: Tube, edge: Ring) =>
    meanRadius(edge) >= SEAM.open * Math.max(...rings.map(meanRadius));
  if (!isOpen(parent, rim) || !isOpen(child, own)) return null;
  const [thin, thick] = [meanRadius(rim), meanRadius(own)].toSorted((a, b) => a - b);
  if (thin === undefined || thick === undefined || thin < SEAM.alike * thick) return null;
  const hills = hillsOf(rim, parent.thickness);
  const ownHills = hillsOf(own, child.thickness);
  if (hills === 0 && ownHills === 0) return null;

  const flip = end === attach ? -1 : 1;
  let turn = asked;
  if (rim.straight > 0 || own.straight > 0) {
    // 長円は、向きがそろうときだけ重なる
    if (Math.abs(Math.sin(turn)) > 0.02) return null;
  } else if (hills === ownHills && rim.lobes && own.lobes) {
    turn = alignHills(rim.lobes, own.lobes, flip, turn);
    // 同じ点どうしが重なる角度にそろえる。間に落ちると、とがった山の先が欠ける
    const step = (2 * Math.PI) / Math.min(rim.lobes.out.length, own.lobes.out.length);
    turn = Math.round(turn / step) * step;
  }

  const [tall, ownTall] = [parent.size.height ** 2, child.size.height ** 2];
  const share = tall / Math.max(tall + ownTall, 1e-9);
  /** 部品の縁に寄せる割合。0 なら相手の縁のまま */
  const drawn = share > SEAM.rigid ? 0 : share < 1 - SEAM.rigid ? 1 : 1 - share;
  // 軟らかいほうだけに山があるなら、横への張り出しは間をとる。平らな底は、面の中では縮まない
  const isSoftHill = drawn < 0.5 ? hills === 0 : ownHills === 0;
  const drawnOut = isSoftHill ? 0.5 : drawn;

  /** 縫い合わせた縁を、相手の縁の `u` で表したもの */
  const goal = {
    radius: mix(rim.radius, own.radius, drawnOut),
    straight: mix(rim.straight, own.straight, drawnOut),
    out: (u: number) =>
      mix(lobe(rim.lobes, 'out', u), lobe(own.lobes, 'out', placeOn(flip, turn, u)), drawnOut),
    up: (u: number) =>
      mix(lobe(rim.lobes, 'up', u), flip * lobe(own.lobes, 'up', placeOn(flip, turn, u)), drawn),
  };
  const most = Math.max(samplesOf(parent) ?? 0, samplesOf(child) ?? 0);
  const isOnGrid = Math.abs(Math.sin((most * turn) / 2)) < 1e-6;
  const samples = isOnGrid ? most : Math.min(FINEST, 2 * most);
  const goalOn = (y: number, at: (u: number) => number, sign: 1 | -1) => {
    const sample = (value: (u: number) => number) =>
      Float64Array.from({ length: samples }, (_, j) => value(at(j / samples)));
    const lobes = lobesOf(
      sample(goal.out),
      sample((u) => sign * goal.up(u)),
    );
    return { y, radius: goal.radius, straight: goal.straight, lobes };
  };
  const sew = (
    shape: Tube,
    at: End,
    ring: Ring & { lobes: Lobes },
    isBoth: boolean,
    partner: readonly [number, number],
  ) => bend(shape, at, ring, easeOf(shape, at, ring, isBoth, partner));
  const goalOfParent = goalOn(rim.y, (u) => u, 1);
  const goalOfChild = goalOn(own.y, (u) => placeBack(flip, turn, u), flip);
  const [isParentStill, isChildStill] = [0, 1].map((k) => drawn === k && drawnOut === k);
  return {
    turn,
    parent: isParentStill
      ? null
      : sew(parent, end, goalOfParent, isBothSewn.parent, [drawn, child.size.height]),
    child: isChildStill
      ? null
      : sew(child, attach, goalOfChild, isBothSewn.child, [1 - drawn, parent.size.height]),
  };
};
