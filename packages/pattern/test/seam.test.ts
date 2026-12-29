import { describe, expect, it } from 'vitest';
import {
  type Assembly,
  assemblePattern,
  drawPattern,
  isPictureView,
  parsePattern,
  type PartShape,
  type Pattern,
  PICTURE_VIEWS,
  type Quaternion,
  ringPoint,
  shapePart,
  type Vec3,
} from '../src/index.ts';

const sc = (n: number) => ({ st: 'sc', n });
const one = (st: string) => ({ st, n: 1 });
const both = (st: string) => ({ same: [{ st, n: 2 }] });
const times = (repeat: number, ...ops: unknown[]) => ({ repeat, ops });
/** 6 目を拾って 10 目にする山 */
const hill = [one('hdc'), both('dc'), both('tr'), both('tr'), both('dc'), one('sl')];
const hills = [times(5, ...hill)];
/** 5 目を拾って 8 目にする山 */
const sixHills = [times(6, one('hdc'), both('dc'), both('tr'), both('dc'), one('sl'))];
/** 6 目を拾って 8 目にする、低い山 */
const low = [times(5, sc(1), one('hdc'), both('dc'), both('dc'), one('hdc'), one('sl'))];
const grow = (count: number) => [
  [sc(6)],
  ...Array.from({ length: count - 1 }, (_, i) => [
    times(6, ...(i > 0 ? [sc(i)] : []), { st: 'inc' }),
  ]),
];
const plain = (count: number, stitches: number) =>
  Array.from({ length: count }, () => [sc(stitches)]);
const part = (id: string, yarn: string, rounds: unknown[][], more: object = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds: rounds.map((ops) => ({ yarn, ops })),
  ...more,
});
const parsed = (parts: object[]): Pattern => {
  const result = parsePattern({
    schemaVersion: 1,
    gauge: { stitchMm: 5, roundMm: 5 },
    yarns: [
      { id: 'R', name: '赤', color: '#d02020' },
      { id: 'G', name: '緑', color: '#209030' },
    ],
    parts,
    accessories: [],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.pattern;
};
const TOP = { top: 'start' };
const at = (to: string, round: number, more: object = {}) => ({
  stuffing: 'none',
  placements: [{ to, round, angle: 0, ...more }],
});
const DOME = [...grow(5), ...plain(7, 30)];
const bell = (rim: unknown[][], base: unknown[][], more: object = {}) =>
  parsed([
    part('body', 'R', [...DOME, ...rim], TOP),
    part('base', 'G', base, at('body', 12 + rim.length, more)),
  ]);
const DISC = [...grow(5), hills];

const turned = ([x, y, z, w]: Quaternion, [a, b, c]: Vec3): Vec3 => {
  const [tx, ty, tz] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
};
/** 部品の端の縁を、作品全体の座標で並べたもの */
const rimOf = ({ shapes, pieces }: Assembly, id: string, end: 'start' | 'finish' = 'finish') => {
  const piece = pieces.find((one) => one.part === id);
  const shape = shapes[piece?.shape ?? -1];
  const ring = shape?.form === 'tube' ? shape.rings.at(end === 'start' ? 0 : -1) : undefined;
  if (piece === undefined || ring === undefined) throw new Error('縁がない');
  return Array.from({ length: 480 }, (_, i): Vec3 => {
    const { x, y, z } = ringPoint(ring, i / 480);
    const [a, b, c] = turned(piece.quaternion, [x, y, z]);
    return [a + piece.position[0], b + piece.position[1], c + piece.position[2]];
  });
};
/** 2 本の縁の、いちばん離れた所の長さ */
const gapOf = (a: readonly Vec3[], b: readonly Vec3[]) => {
  const far = (from: readonly Vec3[], to: readonly Vec3[]) =>
    Math.max(
      ...from.map(([x, y, z]) =>
        Math.min(...to.map(([u, v, w]) => Math.hypot(x - u, y - v, z - w))),
      ),
    );
  return Math.max(far(a, b), far(b, a));
};
const gapIn = (pattern: Pattern) => {
  const assembly = assemblePattern(pattern);
  return gapOf(rimOf(assembly, 'body'), rimOf(assembly, 'base'));
};
const shapeOf = ({ shapes }: Assembly, id: string): PartShape => {
  const shape = shapes.find((one) => one.part === id);
  if (shape === undefined) throw new Error('部品がない');
  return shape;
};

describe('縁どうしの縫い合わせ', () => {
  it.each([
    ['同じ山', [hills], DISC],
    ['数の違う山', [hills], [...grow(5), sixHills]],
    ['相手だけに山', [hills], grow(6)],
    ['底だけに山', [], [...grow(5), low]],
  ])('%s: 2 つの縁が重なる', (_, rim, base) => {
    expect(gapIn(bell(rim, base))).toBeLessThan(0.4);
  });

  it('底は、丈のある相手に合わせる。相手の形と、作品の幅は変わらない', () => {
    const alone = shapePart(bell([hills], DISC), 'body');
    for (const base of [DISC, grow(6), [...grow(5), sixHills]]) {
      const assembly = assemblePattern(bell([hills], base));
      const body = shapeOf(assembly, 'body');
      expect(body.size).toEqual(alone?.size);
      expect(Math.abs(assembly.size.width - body.size.width)).toBeLessThan(3);
      expect(assembly.size.height).toBeCloseTo(body.size.height, 1);
      expect(assembly.bounds.min[1]).toBeCloseTo(0, 6);
    }
  });

  it('底の真ん中は、縁の凹みの近くまで上がり、なだらかにつながる', () => {
    const base = shapeOf(assemblePattern(bell([hills], DISC)), 'base');
    if (base.form !== 'tube') throw new Error('輪に編む部品ではない');
    const heights = base.rings.map((ring) =>
      Array.from({ length: 96 }, (_, i) => ringPoint(ring, i / 96).y),
    );
    const notch = Math.max(...(heights.at(-1) ?? []));
    const center = Math.min(...(heights[1] ?? []));
    expect(center).toBeGreaterThan(0.7 * notch);
    expect(center).toBeLessThan(notch);
    const swings = heights.slice(1).map((ys) => Math.max(...ys) - Math.min(...ys));
    expect(swings).toEqual(swings.toSorted((a, b) => a - b));
  });

  it('山の数が同じなら、指定した角度にいちばん近い、山の合う向きに回す', () => {
    const still = assemblePattern(bell([hills], DISC));
    const angleOf = ({ pieces }: Assembly) => {
      const [x, , z] = turned(pieces[1]?.quaternion ?? [0, 0, 0, 1], [0, 0, 1]);
      return (Math.atan2(x, z) * 180) / Math.PI;
    };
    const base = angleOf(still);
    expect(Math.abs(base)).toBeLessThanOrEqual(40);
    for (const angle of [-170, -72, -40, 20, 72, 100, 180]) {
      const assembly = assemblePattern(bell([hills], DISC, { angle }));
      expect(gapOf(rimOf(assembly, 'body'), rimOf(assembly, 'base'))).toBeLessThan(0.4);
      const own = angleOf(assembly);
      const from = ((own - angle + 540) % 360) - 180;
      expect(Math.abs(from)).toBeLessThanOrEqual(40);
      const steps = (own - base) / 72;
      // 輪を分けた点の間隔までの違いは出る
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(0.11);
    }
  });

  it('片方だけに山があるか、山の数が違えば、指定した角度のまま', () => {
    for (const pattern of [
      bell([hills], grow(6), { angle: 25 }),
      bell([], DISC, { angle: 25 }),
      bell([hills], [...grow(5), sixHills], { angle: 25 }),
    ]) {
      const [x, , z] = turned(
        assemblePattern(pattern).pieces[1]?.quaternion ?? [0, 0, 0, 1],
        [0, 0, 1],
      );
      expect((Math.atan2(x, z) * 180) / Math.PI).toBeCloseTo(25, 4);
    }
  });

  it('底を土台にしても、縁は同じ形になる', () => {
    const usual = assemblePattern(bell([hills], DISC));
    const reversed = assemblePattern(
      parsed([
        part('base', 'G', DISC, { stuffing: 'none', ...TOP }),
        part('body', 'R', [...DOME, hills], { placements: [{ to: 'base', round: 6, angle: 0 }] }),
      ]),
    );
    expect(gapOf(rimOf(reversed, 'body'), rimOf(reversed, 'base'))).toBeLessThan(0.4);
    expect(reversed.size.height).toBeCloseTo(usual.size.height, 0);
    expect(reversed.size.width).toBeCloseTo(usual.size.width, 0);
  });

  it('同じ丈の 2 つは、間をとる。平らな 2 枚は入れ違わない', () => {
    const pair = (rounds: unknown[][], more: object) =>
      assemblePattern(
        parsed([
          part('body', 'R', rounds, { ...TOP, ...more }),
          part('base', 'G', rounds, {
            ...more,
            placements: [{ to: 'body', round: rounds.length, angle: 0 }],
          }),
        ]),
      );
    const ball = pair([...DOME, hills], {});
    expect(gapOf(rimOf(ball, 'body'), rimOf(ball, 'base'))).toBeLessThan(0.4);
    const ys = rimOf(ball, 'body').map(([, y]) => y);
    // 向かい合う山は打ち消し合い、縁は平らになる
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(3);

    const mat = pair(DISC, { stuffing: 'none' });
    const [body, base] = ['body', 'base'].map((id) => {
      const piece = mat.pieces.find((one) => one.part === id);
      const shape = shapeOf(mat, id);
      if (shape.form !== 'tube' || !piece || !shape.rings[1]) throw new Error('輪がない');
      const { x, y, z } = ringPoint(shape.rings[1], 0);
      return turned(piece.quaternion, [x, y, z])[1] + piece.position[1];
    });
    expect(body ?? 0).toBeGreaterThan((base ?? 0) + (mat.shapes[0]?.thickness ?? 0));
  });

  it('縫い合わせて上がった底にも、部品が離れずに付く', () => {
    for (const placements of [
      [{ to: 'base', round: 1, angle: 0, tilt: 5 }],
      [
        { to: 'base', round: 1, angle: 0 },
        { to: 'base', round: 2, angle: 0 },
      ],
    ]) {
      const assembly = assemblePattern(
        parsed([
          part('body', 'R', [...DOME, hills], TOP),
          part('base', 'G', DISC, at('body', 13)),
          part('post', 'R', [...grow(3), ...plain(6, 18)], { placements }),
        ]),
      );
      const center = rimOf(assembly, 'base', 'start')[0]?.[1] ?? 0;
      const anchor = assembly.pieces.find((one) => one.part === 'post')?.anchor;
      expect(anchor?.[1]).toBeCloseTo(center, 4);
    }
  });

  it('1 本の縁に沿わせるのは 1 組だけ。部品の並び順によらず、縫い合わせた縁は離れない', () => {
    const body = part('body', 'R', [...DOME, hills], TOP);
    const mid = part('mid', 'G', [...DOME, hills], {
      placements: [{ to: 'body', round: 13, angle: 0 }],
    });
    const cap = part('cap', 'G', DISC, at('mid', 13));
    for (const [parts, pair] of [
      [
        [body, cap, mid],
        ['mid', 'cap'],
      ],
      [
        [body, mid, cap],
        ['body', 'mid'],
      ],
    ] as const) {
      const assembly = assemblePattern(parsed([...parts]));
      expect(gapOf(rimOf(assembly, pair[0]), rimOf(assembly, pair[1]))).toBeLessThan(0.4);
    }
  });

  it('1 目ずつの置き方も、縫い合わせた縁に沿う。寸法は輪郭だけのときと同じ', () => {
    const pattern = bell([hills], DISC);
    const [full, light] = [assemblePattern(pattern), assemblePattern(pattern, { stitches: false })];
    expect(light.size).toEqual(full.size);
    expect(light.pieces).toEqual(full.pieces);
    const { stitches } = shapeOf(full, 'base');
    const alone = shapePart(pattern, 'base')?.stitches;
    const heights = (set: typeof stitches | undefined) => {
      const last = Array.from(set?.rounds ?? []).flatMap((round, i) =>
        round === DISC.length ? [set?.positions[i * 3 + 1] ?? 0] : [],
      );
      return Math.max(...last) - Math.min(...last);
    };
    expect(stitches?.count).toBe(alone?.count);
    expect(heights(alone)).toBeLessThan(1);
    expect(heights(stitches)).toBeGreaterThan(3);
  });

  it('山のない縁、太さの違う縁、傾けた部品、何か所にも付ける部品は、形を変えない', () => {
    const lid = (rounds: unknown[][], placements: object[]) =>
      parsed([
        part('body', 'R', [...DOME, hills], TOP),
        part('base', 'G', rounds, { stuffing: 'none', placements }),
      ]);
    for (const pattern of [
      bell([], grow(5)),
      lid(grow(3), [{ to: 'body', round: 13, angle: 0 }]),
      lid(DISC, [{ to: 'body', round: 13, angle: 0, tilt: 10 }]),
      lid(DISC, [
        { to: 'body', round: 13, angle: 0 },
        { to: 'body', round: 3, angle: 0 },
      ]),
      // 横に付ける
      lid(DISC, [{ to: 'body', round: 9, angle: 0 }]),
    ]) {
      const { shapes } = assemblePattern(pattern);
      expect(shapes).toEqual(['body', 'base'].map((id) => shapePart(pattern, id)));
    }
  });
});

describe('縫い合わせた縁の絵', () => {
  /** 1 つの向きの絵を読み、緑と赤の点を数える */
  const count = (view: string, pattern = bell([hills], DISC)) => {
    if (!isPictureView(view)) throw new Error('ない向き');
    const picture = drawPattern(pattern, undefined, view);
    if (picture === null) throw new Error('描けない');
    const { width, height, rows, palette } = picture;
    let [red, green, back] = [0, 0, 0];
    for (let y = 40; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const color = rows[y * (width + 1) + x + 1] ?? 0;
        const [r = 0, g = 0] = palette.subarray(color * 3, color * 3 + 2);
        if (color === 0) back += 1;
        else if (r > 1.6 * g) red += 1;
        else if (g > 1.3 * r) green += 1;
      }
    }
    return { red, green, back };
  };

  it('上からは底が見えず、下からは裾の内側が見えない', () => {
    const top = count('top');
    expect(top.green).toBeLessThan(0.002 * top.red);
    const bottom = count('bottom');
    expect(bottom.red).toBeLessThan(0.002 * bottom.green);
    const front = count('front');
    expect(front.green).toBeLessThan(0.08 * front.red);
  });

  it('底に穴があれば、そこから胴の内側が見える', () => {
    const ring = { start: { type: 'chain-ring', count: 18 } };
    const rounds = [[sc(24)], [times(6, sc(3), { st: 'inc' })], hills];
    const pattern = parsed([
      part('body', 'R', [...DOME, hills], TOP),
      part('base', 'G', rounds, { ...ring, ...at('body', 13) }),
    ]);
    const picture = drawPattern(pattern, undefined, 'bottom');
    const { width = 0, rows, palette } = picture ?? {};
    const color = rows?.[(width / 2) * (width + 1) + width / 2 + 1] ?? 0;
    const [r = 0, g = 0] = palette?.subarray(color * 3, color * 3 + 2) ?? [];
    expect(color).not.toBe(0);
    expect(r).toBeGreaterThan(1.6 * g);
    // 編み地の内側の面が、縫い合わせた縁から相手の外へ出ない
    const top = count('top', pattern);
    expect(top.green).toBeLessThan(0.002 * top.red);
    const front = count('front', pattern);
    expect(front.green).toBeLessThan(0.08 * front.red);
    let outside = 0;
    for (let y = 40; y < width; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const at = (rows?.[y * (width + 1) + x + 1] ?? 0) * 3;
        const isRed = (palette?.[at] ?? 0) > 1.6 * (palette?.[at + 1] ?? 0);
        if (isRed && at > 9 && Math.hypot(x - width / 2, y - width / 2) > width / 4) outside += 1;
      }
    }
    expect(outside).toBeLessThan(0.002 * width * width);
  });

  it('6 こまで描ける編み図は、どの向きだけでも描ける。重なりが多ければ小さくする', () => {
    const tower = Array.from({ length: 17 }, (_, i) =>
      part(`p${String(i)}`, 'R', [...grow(5), ...plain(6, 30)], {
        ...(i === 0 ? TOP : { placements: [{ to: `p${String(i - 1)}`, round: 1, angle: 0 }] }),
      }),
    );
    const row = Array.from({ length: 40 }, (_, i) =>
      part(`p${String(i)}`, 'R', [...grow(5), ...plain(4, 30)]),
    );
    for (const [parts, view] of [
      [tower, 'top'],
      [row, 'side'],
    ] as const) {
      const pattern = parsed([...parts]);
      expect(drawPattern(pattern)).not.toBeNull();
      expect(drawPattern(pattern, undefined, view)).toMatchObject({ width: 240 });
      for (const { name } of PICTURE_VIEWS) {
        expect(drawPattern(pattern, undefined, name)).not.toBeNull();
      }
    }
  });

  it('向きを指定すると、その向きだけを大きく描く。塗る広さは 6 こまより狭い', () => {
    const all = drawPattern(bell([hills], DISC));
    for (const { name } of PICTURE_VIEWS) {
      const alone = drawPattern(bell([hills], DISC), undefined, name);
      expect(alone).toMatchObject({ width: 360, height: 360 });
      expect(alone?.rows.length).toBeLessThan(all?.rows.length ?? 0);
    }
    expect(['front', 'FRONT', '', 'toString'].map(isPictureView)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });
});

describe('エージェントへの説明に書いた決まり', () => {
  /** 1 段目の 1 目目と、4 分の 1 進んだ所の、見る人から見た角度 */
  const startOf = (more: object) => {
    const rounds = plain(12, 40);
    const { pieces, shapes } = assemblePattern(parsed([part('p', 'R', rounds, more)]));
    const set = shapes[0]?.stitches;
    const piece = pieces[0];
    if (!set || !piece) throw new Error('目がない');
    return [0, 10].map((i) => {
      const [x = 0, y = 0, z = 0] = set.positions.subarray(i * 3, i * 3 + 3);
      const [a, , c] = turned(piece.quaternion, [x, y, z]);
      return (Math.atan2(a, c) * 180) / Math.PI;
    });
  };
  const RING = { start: { type: 'chain-ring', count: 40 } };
  const CHAIN = { start: { type: 'chain', count: 20 } };
  it.each([
    ['わ・編み始めが下', { ...RING, top: 'finish' }, 180, 90],
    ['わ・編み始めが上', { ...RING, top: 'start' }, -180, -90],
  ])('%s', (_, more, first, quarter) => {
    const [from = 0, next = 0] = startOf({ ...more });
    expect(Math.abs(from - first)).toBeLessThan(6);
    expect(Math.abs(next - quarter)).toBeLessThan(6);
  });
  it.each([
    ['鎖・編み始めが下', 'finish', 90],
    ['鎖・編み始めが上', 'start', -90],
  ])('%s', (_, top, first) => {
    const rounds = plain(12, 40);
    const { pieces, shapes } = assemblePattern(parsed([part('p', 'R', rounds, { ...CHAIN, top })]));
    const [piece, set] = [pieces[0], shapes[0]?.stitches];
    if (!piece || !set) throw new Error('目がない');
    const spot = (i: number) =>
      turned(piece.quaternion, [
        set.positions[i * 3] ?? 0,
        set.positions[i * 3 + 1] ?? 0,
        set.positions[i * 3 + 2] ?? 0,
      ]);
    // 4 段目の 1 目目は横の端で、4 分の 1 進むと正面
    const [x, , z] = spot(120);
    expect(Math.sign(x)).toBe(Math.sign(first));
    expect(Math.abs(z)).toBeLessThan(Math.abs(x) / 3);
    const front = spot(130);
    expect(front[2]).toBeGreaterThan(Math.abs(front[0]));
  });

  it.each([
    ['真上', 1],
    ['真下', 12],
  ])('%s に付けた部品の傾きは、正で angle と反対の側', (_, round) => {
    for (const [angle, x, z] of [
      [0, 0, -1],
      [90, -1, 0],
    ] as const) {
      const pattern = parsed([
        part('body', 'R', [...grow(5), ...plain(7, 30)], TOP),
        part('cup', 'G', [...grow(5), ...plain(5, 30)], {
          placements: [{ to: 'body', round, angle, tilt: 30 }],
        }),
      ]);
      const quaternion = assemblePattern(pattern).pieces[1]?.quaternion ?? [0, 0, 0, 1];
      // 編み終わりを付けたので、外の先は編み始め
      const tip = turned(quaternion, [0, -1, 0]);
      expect(tip[0]).toBeCloseTo(x / 2, 3);
      expect(tip[2]).toBeCloseTo(z / 2, 3);
    }
  });
});
