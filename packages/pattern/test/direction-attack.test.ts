// 土台の上下 (`top`) と、付ける端 (`attach`) を、重ね方と極端な値で壊しにいく
import { describe, expect, it } from 'vitest';
import {
  assemblePattern,
  parsePattern,
  type Assembly,
  type PlacedAccessory,
  type PlacedPart,
  type Quaternion,
  type Vec3,
} from '../src/index.ts';
import { bear, single } from './samples.ts';

type PartInput = (typeof bear)['parts'][number];
type Accessories = NonNullable<(typeof bear)['accessories']>;
const ENDS = ['start', 'finish'] as const;

const sc = (n: number) => ({ st: 'sc', n });
const grow = (n: number) => [{ repeat: 6, ops: [...(n ? [sc(n)] : []), { st: 'inc' }] }];
const shrink = (n: number) => [{ repeat: 6, ops: [...(n ? [sc(n)] : []), { st: 'dec' }] }];
/** 16 段の球 */
const ball = [
  [sc(6)],
  ...[0, 1, 2, 3, 4].map(grow),
  ...Array.from({ length: 5 }, () => [sc(36)]),
  ...[4, 3, 2, 1, 0].map(shrink),
];
const cup = [[sc(6)], grow(0), grow(1), ...Array.from({ length: 4 }, () => [sc(18)])];

const partOf = (id: string, rounds: unknown[], more: Partial<PartInput> = {}): PartInput => ({
  ...(single({ rounds: rounds as never }).parts[0] as PartInput),
  id,
  stuffing: 'firm',
  ...more,
});
const eyes = (to: string, round: number): Accessories =>
  [0, 90, 180, -90].map((angle) => ({
    id: `${to}-${String(angle)}`,
    kind: 'safety-eye',
    name: '目',
    placements: [{ to, round, angle }],
  }));
const build = (input: object): Assembly => {
  const result = parsePattern({ ...bear, accessories: [], ...input });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return assemblePattern(result.pattern, { stitches: false });
};

const rotate = ([x, y, z, w]: Quaternion, [a, b, c]: Vec3): Vec3 => {
  const [p, q, r] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
  return [a + w * p + y * r - z * q, b + w * q + z * p - x * r, c + w * r + x * q - y * p];
};
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const axisOf = ({ quaternion }: PlacedPart) => rotate(quaternion, [0, 1, 0]);
const eyeOf = ({ accessories }: Assembly, part: string, angle: number): PlacedAccessory => {
  const eye = accessories.find(({ accessory }) => accessory === `${part}-${String(angle)}`);
  if (eye === undefined) throw new Error('目がない');
  return eye;
};
/** 部品の軸から、付属品へ向かう向き */
const radialOf = (assembly: Assembly, part: string, angle: number): Vec3 => {
  const piece = assembly.pieces.find((one) => one.part === part);
  if (piece === undefined) throw new Error('部品がない');
  const axis = axisOf(piece);
  const from = eyeOf(assembly, part, angle).position.map(
    (value, i) => value - (piece.position[i] ?? 0),
  ) as unknown as Vec3;
  const along = dot(from, axis);
  const flat = from.map((value, i) => value - along * (axis[i] ?? 0)) as unknown as Vec3;
  const length = Math.hypot(...flat);
  return flat.map((value) => value / length) as unknown as Vec3;
};

describe('端でそろえて重ねる', () => {
  const links = ENDS.flatMap((attach) => [1, 16].map((round) => ({ attach, round })));
  const chains = ENDS.flatMap((top) =>
    links.flatMap((a) => links.flatMap((b) => links.map((c) => ({ top, links: [a, b, c] })))),
  );

  it('上下と付ける端をどう組み合わせて 4 個重ねても、右は右、正面は手前のまま', () => {
    const wrong: string[] = [];
    for (const { top, links } of chains) {
      const names = ['a', 'b', 'c', 'd'];
      const assembly = build({
        parts: names.map((id, i) => {
          const link = links[i - 1];
          return partOf(
            id,
            ball,
            link ? { placements: [{ to: names[i - 1] ?? '', angle: 0, ...link }] } : { top },
          );
        }),
        accessories: names.flatMap((id) => eyes(id, 8)),
      });
      const ok = names.every((id) => {
        const piece = assembly.pieces.find((one) => one.part === id);
        const at = (angle: number) => eyeOf(assembly, id, angle).position;
        return (
          piece !== undefined &&
          Math.abs(Math.abs(axisOf(piece)[1]) - 1) < 1e-6 &&
          at(90)[0] - at(-90)[0] > 20 &&
          at(0)[2] - at(180)[2] > 20
        );
      });
      if (!ok || Math.abs(assembly.bounds.min[1]) > 1e-6) {
        wrong.push(JSON.stringify({ top, links }));
      }
    }
    expect(chains).toHaveLength(128);
    expect(wrong).toEqual([]);
  });
});

describe('面の途中に付ける', () => {
  it('付ける端を替えても、付けた部品の中の左右と正面は、同じ向きのまま', () => {
    const wrong: string[] = [];
    for (const top of ENDS) {
      for (const round of [3, 8, 13]) {
        for (const angle of [0, 40, 90, 135, 180, -90, -135]) {
          const [byStart, byFinish] = ENDS.map((attach) =>
            build({
              parts: [
                partOf('body', ball, { top }),
                partOf('cup', cup, { placements: [{ to: 'body', round, angle, attach }] }),
              ],
              accessories: eyes('cup', 5),
            }),
          );
          if (byStart === undefined || byFinish === undefined) throw new Error();
          for (const turn of [0, 90, 180, -90]) {
            const same = dot(radialOf(byStart, 'cup', turn), radialOf(byFinish, 'cup', turn));
            if (!(same > 0.999)) wrong.push(JSON.stringify({ top, round, angle, turn, same }));
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('編み始めを付けた端は、相手の面より内へ沈み、浮かない', () => {
    for (const round of [3, 8, 13, 16]) {
      const [, piece] = build({
        parts: [
          partOf('body', ball),
          partOf('cup', cup, { placements: [{ to: 'body', round, angle: 0, attach: 'start' }] }),
        ],
      }).pieces;
      if (piece?.anchor == null) throw new Error('付いていない');
      // 原点が編み始めの中心。軸は外を向く
      const from = piece.position.map((value, i) => value - (piece.anchor?.[i] ?? 0));
      expect(dot(from as unknown as Vec3, axisOf(piece))).toBeLessThan(0);
    }
  });

  it('平らな部品の付く位置は、付ける端の幅で決まり、外の端の幅によらない', () => {
    // 床の高さは組ごとにそろえるので、付ける点からの差で比べる
    const tab = (rest: unknown[]) => {
      const [, piece] = build({
        parts: [
          partOf('body', ball),
          partOf('tab', [[sc(4)], ...rest], {
            start: { type: 'chain', count: 4 },
            mode: 'flat',
            placements: [{ to: 'body', round: 8, angle: 90, attach: 'start' }],
          }),
        ],
      }).pieces;
      return piece?.position.map((value, i) => value - (piece.anchor?.[i] ?? NaN)) ?? [];
    };
    const inc = (n: number) => [{ repeat: n, ops: [{ st: 'inc' }] }];
    const narrow = tab(Array.from({ length: 4 }, () => [sc(4)]));
    const wide = tab([inc(4), inc(8), [sc(16)], [sc(16)]]);
    expect(narrow).toHaveLength(3);
    narrow.forEach((value, i) => {
      expect(wide[i]).toBeCloseTo(value, 6);
    });
  });
});

describe('極端な値', () => {
  type Shape = Omit<Partial<PartInput>, 'rounds'> & { rounds: unknown[] };
  const oval = { type: 'chain', count: 30 } as const;
  const shapes: Record<string, Shape> = {
    ball: { rounds: ball },
    oval: { start: oval, rounds: Array.from({ length: 4 }, () => [sc(60)]) },
    hole: { start: { type: 'chain-ring', count: 40 }, rounds: [[sc(40)], [sc(40)]] },
    flat: {
      start: oval,
      mode: 'flat',
      rounds: [[sc(30)], [{ repeat: 2, ops: [{ together: 15, st: 'sc' }] }]],
    },
    fan: { mode: 'flat', rounds: [[sc(6)], grow(0), grow(1)] },
    ringFan: { start: { type: 'chain-ring', count: 8 }, mode: 'flat', rounds: [[sc(400)]] },
    dot: { rounds: [[sc(1)]] },
  };

  const more = ({ start, mode }: Shape) => ({ ...(start && { start }), ...(mode && { mode }) });

  it('ゲージ・綿・傾き・形をどう混ぜて重ねても、数が壊れず、床は 0、四元数は長さ 1', () => {
    const names = Object.keys(shapes);
    const wrong: string[] = [];
    for (const [stitchMm, roundMm] of [
      [0.1, 200],
      [200, 0.1],
      [200, 200],
      [5, 5],
    ] as const) {
      for (const stuffing of ['firm', 'light'] as const) {
        for (const [n, name] of names.entries()) {
          for (const attach of ENDS) {
            const at = (to: string, round: number) =>
              [-180, 0, 91].map((angle) => ({ to, round, angle, tilt: angle, attach }));
            const next = names[(n + 1) % names.length] ?? name;
            const base = shapes[name] ?? { rounds: ball };
            const child = shapes[next] ?? { rounds: ball };
            const assembly = build({
              gauge: { stitchMm, roundMm },
              parts: [
                partOf('root', base.rounds, { ...more(base), stuffing, top: attach }),
                partOf('mid', child.rounds, {
                  ...more(child),
                  stuffing,
                  placements: at('root', 1),
                }),
                partOf('tip', base.rounds, { ...more(base), stuffing, placements: at('mid', 1) }),
                // 端に 1 つだけ付けて、軸をそろえる道も通す
                partOf('cap', child.rounds, {
                  ...more(child),
                  stuffing,
                  placements: [
                    { to: 'root', round: base.rounds.length, angle: 180, tilt: 180, attach },
                  ],
                }),
              ],
              accessories: eyes('tip', 1),
            });
            const poses = [...assembly.pieces, ...assembly.accessories];
            const sound = poses.every(
              ({ position, quaternion }) =>
                position.every(Number.isFinite) && Math.abs(Math.hypot(...quaternion) - 1) < 1e-6,
            );
            const sizes = [...Object.values(assembly.size), ...assembly.bounds.max];
            if (
              !sound ||
              !sizes.every(Number.isFinite) ||
              !(Math.abs(assembly.bounds.min[1]) < 1e-6)
            ) {
              wrong.push(JSON.stringify({ stitchMm, roundMm, stuffing, name, attach }));
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
