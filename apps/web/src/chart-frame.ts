/** 記号図の場所の決め方。長さの単位は、細編み 1 目の幅 (= 1 段の高さ) */
export interface Point {
  x: number;
  y: number;
}
/** `nx`・`ny` は、編み進む側 (丸い図では外、往復の図では上) を向く、長さ 1 の矢印 */
export interface Place extends Point {
  nx: number;
  ny: number;
}

/**
 * 段に沿った場所を `q`、中心 (往復の図では作り目) からの距離を `r` で表す。
 * `q` は段が変わっても同じ向きを指すので、前の段の目の真上を探すのに使う
 */
export interface Frame {
  round: boolean;
  /** 1 周の長さ。往復の図では終わりがない */
  length: (r: number) => number;
  /** 1 周の長さが `length` になる `r` */
  radiusFor: (length: number) => number;
  /** `q` と、`r` の線の上で測った長さの行き来 */
  toArc: (q: number, r: number) => number;
  fromArc: (arc: number, r: number) => number;
  place: (q: number, r: number) => Place;
  /** 点から見た `r` */
  distance: (point: Point) => number;
}

/** 往復の図。`q` は右へ、`r` は上へ進む */
export const flatFrame: Frame = {
  round: false,
  length: () => Infinity,
  radiusFor: () => 0,
  toArc: (q) => q,
  fromArc: (arc) => arc,
  place: (q, r) => ({ x: q, y: -r, nx: 0, ny: -1 }),
  distance: ({ y }) => -y,
};

/**
 * 長さ `side` の鎖を囲む長円。0 なら円。
 * `q` は上の右端から左回りに進む (右手で表を見て編む向き)。直線では長さ、曲がる所では角度
 */
export function ovalFrame(side: number): Frame {
  const { PI } = Math;
  const length = (r: number) => 2 * side + 2 * PI * r;
  return {
    round: true,
    length,
    radiusFor: (wanted) => (wanted - 2 * side) / (2 * PI),
    toArc: (q, r) => {
      if (q <= side) return q;
      if (q <= side + PI) return side + (q - side) * r;
      if (q <= 2 * side + PI) return q - PI + PI * r;
      return 2 * side + PI * r + (q - 2 * side - PI) * r;
    },
    fromArc: (wanted, r) => {
      const whole = length(r);
      const arc = ((wanted % whole) + whole) % whole;
      if (arc <= side) return arc;
      if (arc <= side + PI * r) return side + (arc - side) / r;
      if (arc <= 2 * side + PI * r) return arc - PI * r + PI;
      return 2 * side + PI + (arc - 2 * side - PI * r) / r;
    },
    place: (q, r) => {
      if (q <= side) return { x: side / 2 - q, y: -r, nx: 0, ny: -1 };
      if (q > side + PI && q <= 2 * side + PI) {
        return { x: q - PI - 1.5 * side, y: r, nx: 0, ny: 1 };
      }
      const left = q <= side + PI;
      const turn = left ? q - side : q - 2 * side;
      const nx = -Math.sin(turn);
      const ny = -Math.cos(turn);
      return { x: (left ? -side : side) / 2 + nx * r, y: ny * r, nx, ny };
    },
    distance: ({ x, y }) => Math.hypot(Math.max(0, Math.abs(x) - side / 2), y),
  };
}

export interface Item {
  /** 置きたい所。前の段を拾わない目は null */
  want: number | null;
  width: number;
}

/**
 * 順番と幅を守って、置きたい所にいちばん近い所へ並べ、真ん中の位置を返す。
 * 幅の合計が `high - low` に収まることが前提
 */
export function spread(items: readonly Item[], low: number, high: number): number[] {
  let total = 0;
  const centers = items.map(({ width }) => {
    total += width;
    return total - width / 2;
  });
  const wanted = items.flatMap(({ want }, i) => (want === null ? [] : [{ i, want }]));
  if (wanted.length === 0) {
    if (!Number.isFinite(high - low)) return centers.map((center) => center - total / 2);
    return centers.map((center) => low + (center / total) * (high - low));
  }
  // 拾わない目は、両どなりの間に。端では、となりに続けて置く
  let next = 0;
  const wants = centers.map((center, i) => {
    while (next < wanted.length && (wanted[next]?.i ?? 0) < i) next += 1;
    const after = wanted[next];
    if (after?.i === i) return after.want;
    const before = wanted[next - 1];
    const from = (one: { i: number; want: number }) => one.want + center - (centers[one.i] ?? 0);
    if (!before || !after) return from((before ?? after) as { i: number; want: number });
    const [start, end] = [centers[before.i] ?? 0, centers[after.i] ?? 0];
    return before.want + ((center - start) / (end - start)) * (after.want - before.want);
  });
  // 幅の分を引くと「前より小さくならない」だけの条件になる。逆らう所は、まとめて平均に置く
  const blocks: { sum: number; count: number }[] = [];
  wants.forEach((want, i) => {
    let block = { sum: want - (centers[i] ?? 0), count: 1 };
    for (
      let last = blocks.at(-1);
      last && last.sum / last.count > block.sum / block.count;
      last = blocks.at(-1)
    ) {
      blocks.pop();
      block = { sum: last.sum + block.sum, count: last.count + block.count };
    }
    blocks.push(block);
  });
  const shifts = blocks.flatMap(({ sum, count }) =>
    Array.from({ length: count }, () => sum / count),
  );
  const top = Math.max(low, high - total);
  return centers.map((center, i) => center + Math.min(top, Math.max(low, shifts[i] ?? 0)));
}
