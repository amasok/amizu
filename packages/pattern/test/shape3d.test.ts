import { describe, expect, it } from 'vitest';
import {
  assemblePattern,
  parsePattern,
  SHAPE_LIMITS,
  shapePart,
  STITCHES,
  type Assembly,
  type Pattern,
  type PlacedPart,
  type Quaternion,
  type Vec3,
} from '../src/index.ts';
import { bear, motif, single } from './samples.ts';

const parsed = (input: unknown): Pattern => {
  const result = parsePattern(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues, null, 2));
  return result.pattern;
};
const shapeOf = (input: unknown, part = 'p', options?: { stitches?: boolean }) => {
  const shape = shapePart(parsed(input), part, options);
  if (shape === null) throw new Error(`部品 ${part} がない`);
  return shape;
};
const ringsOf = (input: unknown, part = 'p') => {
  const shape = shapeOf(input, part);
  if (shape.form !== 'tube') throw new Error('輪に編む部品ではない');
  return shape.rings;
};
const rowsOf = (input: unknown) => {
  const shape = shapeOf(input);
  if (shape.form !== 'sheet') throw new Error('往復に編む部品ではない');
  return shape.rows;
};
const stitchesOf = (input: unknown, part = 'p') => {
  const { stitches } = shapeOf(input, part);
  if (stitches === null) throw new Error('目がない');
  return stitches;
};

const sc = (n: number) => ({ st: 'sc', n });
const rotate = ([x, y, z, w]: Quaternion, [a, b, c]: Vec3): Vec3 => {
  const [p, q, r] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
  return [a + w * p + y * r - z * q, b + w * q + z * p - x * r, c + w * r + x * q - y * p];
};
/** 部品の編み始めの中心から見た、編み終わりの向き */
const axisOf = ({ quaternion }: PlacedPart) => rotate(quaternion, [0, 1, 0]);
const piecesOf = (assembly: Assembly, part: string) =>
  assembly.pieces.filter((piece) => piece.part === part);
const accessoriesOf = (assembly: Assembly, id: string) =>
  assembly.accessories.filter(({ accessory }) => accessory === id);
const only = <T>(items: readonly T[]): T => {
  const [item] = items;
  if (item === undefined || items.length !== 1) throw new Error(`${String(items.length)} 個ある`);
  return item;
};
const pair = <T>(items: readonly T[]): [T, T] => {
  const [a, b] = items;
  if (a === undefined || b === undefined || items.length !== 2) throw new Error('2 個でない');
  return [a, b];
};
/** 全部の数を集める。入れ子の中の型付き配列も読む */
const numbersIn = (value: unknown): number[] => {
  if (typeof value === 'number') return [value];
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(numbersIn);
  return [];
};

const ball = [
  [sc(6)],
  [{ repeat: 6, ops: [{ st: 'inc' }] }],
  ...[1, 2, 3, 4].map((n) => [{ repeat: 6, ops: [sc(n), { st: 'inc' }] }]),
  ...Array.from({ length: 5 }, () => [sc(36)]),
  ...[4, 3, 2, 1].map((n) => [{ repeat: 6, ops: [sc(n), { st: 'dec' }] }]),
  [{ repeat: 6, ops: [{ st: 'dec' }] }],
];
const stuffed = (input: ReturnType<typeof single>, stuffing: 'firm' | 'light' | 'none') => ({
  ...input,
  parts: input.parts.map((part) => ({ ...part, stuffing })),
});

describe('部品の輪郭', () => {
  it('半径は目数 × 1 目の幅 ÷ 2π、段の間隔は編み地に沿った長さ', () => {
    // 平らになる増し方より緩い円すい
    const rounds = [
      [sc(6)],
      ...[0, 1, 2].map((n) => [{ repeat: 3, ops: [sc(1 + n), { st: 'inc' }] }]),
    ];
    const rings = ringsOf(single({ rounds }));
    expect(rings.slice(1).map(({ radius }) => radius)).toEqual(
      [6, 9, 12, 15].map((count) => expect.closeTo((count * 5) / (2 * Math.PI), 6) as number),
    );
    const rises = rings.slice(1).map(({ y }, i) => y - (rings[i]?.y ?? 0));
    // 1 段に 3 目増やす所は、半径が 2.39 mm 増えて、残りが高さになる
    for (const rise of rises.slice(1)) expect(rise).toBeCloseTo(5 * Math.sqrt(1 - 0.5026 ** 2), 1);
  });

  it('1 段に 6 目ずつ増やす円は平らになる。増やしすぎても広がりは段の高さまで', () => {
    const disc = shapeOf(
      single({
        rounds: [
          [sc(6)],
          [{ repeat: 6, ops: [{ st: 'inc' }] }],
          [{ repeat: 12, ops: [{ st: 'inc' }] }],
        ],
      }),
    );
    expect(disc.size.height).toBeCloseTo(disc.thickness, 6);
    expect(disc.size.width).toBeCloseTo(2 * (30 / Math.PI + 5), 1);
  });

  it('綿を入れると球に近づき、綿が多いほど高い', () => {
    const [firm, light, none] = (['firm', 'light', 'none'] as const).map(
      (stuffing) => shapeOf(stuffed(single({ rounds: ball }), stuffing)).size,
    );
    if (firm === undefined || light === undefined || none === undefined) throw new Error();
    expect(firm.width).toBeCloseTo(57.6, 0);
    expect(firm.height / firm.width).toBeGreaterThan(0.95);
    expect(firm.height / firm.width).toBeLessThan(1.05);
    expect(light.height).toBeLessThan(firm.height);
    expect(none.height).toBeLessThan(light.height);
    expect(none.width).toBeCloseTo(57.3, 0);
  });

  it('目の種類で段の高さが変わる。鎖編みは数えない', () => {
    const heightOf = (ops: unknown[]) =>
      (ringsOf(single({ rounds: [[sc(12)], [sc(12)], ops] })).at(-1)?.y ?? 0) -
      (ringsOf(single({ rounds: [[sc(12)], [sc(12)]] })).at(-1)?.y ?? 0);
    expect(heightOf([sc(12)])).toBeCloseTo(5);
    expect(heightOf([{ st: 'hdc', n: 12 }])).toBeCloseTo(7.5);
    expect(heightOf([{ st: 'dc', n: 12 }])).toBeCloseTo(10);
    expect(heightOf([{ st: 'tr', n: 12 }])).toBeCloseTo(15);
    expect(heightOf([{ repeat: 6, ops: [{ st: 'dc' }, { skip: 1 }, { st: 'ch' }] }])).toBeCloseTo(
      10,
    );
  });

  it('鎖から輪に編むと、断面は長円', () => {
    const rounds = [
      [sc(20)],
      [{ repeat: 2, ops: [{ repeat: 3, ops: [{ st: 'inc' }] }, sc(7)] }],
      [sc(26)],
    ];
    const { size } = shapeOf(single({ start: { type: 'chain', count: 10 }, rounds }));
    expect(size.width).toBeGreaterThan(50);
    expect(size.depth).toBeLessThan(15);
    const filled = shapeOf(
      stuffed(single({ start: { type: 'chain', count: 10 }, rounds }), 'firm'),
    );
    expect(filled.size.depth).toBeGreaterThan(size.depth);
    expect(filled.size.width).toBeLessThan(size.width);
  });

  it('輪にした鎖は真ん中に穴が開き、平らなモチーフは皿になる', () => {
    const rings = ringsOf(motif, 'flower');
    expect(rings[0]?.radius).toBeCloseTo((8 * 5) / (2 * Math.PI));
    const { size } = shapeOf(motif, 'flower');
    expect(size.width).toBeGreaterThan(50);
    expect(size.height).toBeLessThan(size.width / 4);
  });

  it('往復に編むと平らな長方形。片側だけの増し目で、その側へ広がる', () => {
    const chain = { type: 'chain', count: 10 } as const;
    const plain = single({ start: chain, mode: 'flat', rounds: [[sc(10)], [sc(10)], [sc(10)]] });
    expect(shapeOf(plain).size).toEqual({ width: 50, height: 15, depth: 2.5 });
    // 偶数段は左から右へ編むので、終わりの増し目は右に付く
    const right = rowsOf(
      single({ start: chain, mode: 'flat', rounds: [[sc(10)], [sc(9), { st: 'inc' }]] }),
    );
    expect(right[2]?.shift).toBeGreaterThan(0);
    const left = rowsOf(single({ start: chain, mode: 'flat', rounds: [[sc(9), { st: 'inc' }]] }));
    expect(left[1]?.shift).toBeLessThan(0);
  });

  it('斜めに編む平らな部品は、1 目ずつの置き方を省いても同じ寸法', () => {
    const chain = { type: 'chain', count: 10 } as const;
    const rounds = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0
        ? [{ st: 'inc' }, sc(7), { st: 'dec' }]
        : [{ st: 'dec' }, { repeat: 7, ops: [sc(1)] }, { st: 'inc' }],
    );
    const input = single({ start: chain, mode: 'flat', rounds });
    const { size } = shapeOf(input);
    expect(size.width).toBeGreaterThan(100);
    expect(shapeOf(input, 'p', { stitches: false }).size).toEqual(size);
    // どの目も、編み入れた目の近くにある
    const set = stitchesOf(input);
    const xs = (round: number) =>
      Array.from({ length: 10 }, (_, i) => set.positions[((round - 1) * 10 + i) * 3] ?? NaN);
    for (let round = 2; round <= 20; round += 1) {
      const gap = Math.max(...xs(round)) - Math.max(...xs(round - 1));
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(10);
    }
  });

  it('わから往復に編むと扇になる', () => {
    const rounds = [
      [sc(3)],
      [{ repeat: 3, ops: [{ st: 'inc' }] }],
      [{ repeat: 3, ops: [sc(1), { st: 'inc' }] }],
    ];
    const rows = rowsOf(single({ mode: 'flat', rounds }));
    expect(rows.slice(1).map(({ sweep }) => sweep)).toEqual([3, 3, 3]);
  });

  it('ない部品は null', () => {
    expect(shapePart(parsed(bear), 'tail')).toBeNull();
  });
});

describe('1 目ずつの置き方', () => {
  it('目の数・種類・糸・段・増減が、編み図と合う', () => {
    const rounds = [
      [sc(4)],
      [{ st: 'dc', n: 2, yarn: 'B' }, { st: 'inc' }, sc(1)],
      [sc(3), { st: 'dec' }],
    ];
    const set = stitchesOf(single({ rounds }));
    expect(set.count).toBe(13);
    expect([...set.rounds]).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3]);
    expect([...set.kinds].slice(4, 7).map((kind) => STITCHES[kind])).toEqual(['dc', 'dc', 'sc']);
    expect([...set.yarns]).toEqual([0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect([...set.changes]).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 2]);
    expect(set.positions).toHaveLength(39);
    expect(set.quaternions).toHaveLength(52);
  });

  it('間に鎖を挟んでも、同じ目に編み入れたら増し目', () => {
    const dc = { st: 'dc' };
    const rounds = [[sc(4)], [{ repeat: 4, ops: [{ same: [dc, { st: 'ch' }, dc] }] }]];
    expect([...stitchesOf(single({ rounds })).changes].slice(4, 10)).toEqual([1, 0, 1, 1, 0, 1]);
  });

  it('目の表は外を向き、頭は編み進む向き。外から見て右から左へ編む', () => {
    const set = stitchesOf(single({ rounds: [[sc(12)], [sc(12)], [sc(12)]] }));
    const at = (index: number) => {
      const position = [...set.positions.subarray(index * 3, index * 3 + 3)] as unknown as Vec3;
      const quaternion = [
        ...set.quaternions.subarray(index * 4, index * 4 + 4),
      ] as unknown as Quaternion;
      return { position, up: rotate(quaternion, [0, 1, 0]), out: rotate(quaternion, [0, 0, 1]) };
    };
    for (let i = 24; i < 36; i += 1) {
      const { position, up, out } = at(i);
      expect(up[1]).toBeCloseTo(1, 3);
      const radius = Math.hypot(position[0], position[2]);
      expect((out[0] * position[0] + out[2] * position[2]) / radius).toBeCloseTo(1, 3);
    }
    // 段の始まりは背中側。正面を編む所では、x が減っていく
    expect(at(24).position[2]).toBeLessThan(0);
    expect(at(30).position[2]).toBeGreaterThan(0);
    expect(at(30).position[0]).toBeLessThan(at(29).position[0]);
  });

  it('往復編みの偶数段は、左から右へ進む', () => {
    const set = stitchesOf(
      single({ start: { type: 'chain', count: 4 }, mode: 'flat', rounds: [[sc(4)], [sc(4)]] }),
    );
    const xs = Array.from({ length: 8 }, (_, i) => set.positions[i * 3]);
    expect(xs).toEqual([7.5, 2.5, -2.5, -7.5, -7.5, -2.5, 2.5, 7.5]);
    // 輪郭の厚みの真ん中に並ぶ
    const zs = Array.from({ length: 8 }, (_, i) => set.positions[i * 3 + 2]);
    expect(zs).toEqual(Array.from({ length: 8 }, () => 0));
  });
});

describe('くまの組み立て', () => {
  const assembly = assemblePattern(parsed(bear));

  it('全部の部品と付属品を置き、寸法が作品として妥当', () => {
    expect(assembly.detail).toBe('stitches');
    expect(assembly.pieces.map(({ part }) => part).toSorted()).toEqual([
      'arm',
      'arm',
      'body',
      'ear',
      'ear',
      'head',
      'leg',
      'leg',
      'muzzle',
    ]);
    expect(assembly.accessories).toHaveLength(3);
    expect(assembly.omitted).toEqual({ pieces: 0, accessories: 0 });
    // 結果が変わったら、絵で見て確かめてから直す
    expect(
      Object.fromEntries(Object.entries(assembly.size).map(([key, mm]) => [key, Math.round(mm)])),
    ).toEqual({ height: 124, width: 79, depth: 61 });
    expect(assembly.bounds.min[1]).toBeCloseTo(0);
  });

  it('左右の組は、正面から見て対称', () => {
    for (const part of ['arm', 'leg', 'ear']) {
      const [left, right] = pair(piecesOf(assembly, part));
      expect(left.position[0]).toBeLessThan(0);
      expect(right.position[0]).toBeCloseTo(-left.position[0], 6);
      expect(right.position[1]).toBeCloseTo(left.position[1], 6);
      expect(right.position[2]).toBeCloseTo(left.position[2], 6);
      expect(axisOf(right)[0]).toBeCloseTo(-axisOf(left)[0], 6);
      expect(axisOf(right)[1]).toBeCloseTo(axisOf(left)[1], 6);
    }
    const [left, right] = pair(accessoriesOf(assembly, 'eye'));
    expect(left.position[0]).toBeLessThan(0);
    expect(right.position[0]).toBeCloseTo(-left.position[0], 6);
  });

  it('頭は胴の真上で編み始めが上、耳は頭の上のほう、足は下、顔は正面', () => {
    const body = only(piecesOf(assembly, 'body'));
    const head = only(piecesOf(assembly, 'head'));
    expect(axisOf(body)[1]).toBeCloseTo(1);
    expect(axisOf(head)[1]).toBeCloseTo(-1);
    expect(Math.hypot(head.position[0], head.position[2])).toBeCloseTo(0);
    const [ear] = piecesOf(assembly, 'ear');
    const [leg] = piecesOf(assembly, 'leg');
    const [eye] = accessoriesOf(assembly, 'eye');
    const nose = only(accessoriesOf(assembly, 'nose'));
    const chin = head.position[1] - (assembly.shapes[head.shape]?.size.height ?? 0);
    expect(ear?.anchor?.[1]).toBeGreaterThan((head.position[1] + chin) / 2);
    expect(leg?.position[1]).toBeLessThan(body.position[1]);
    expect(eye?.position[1]).toBeLessThan(head.position[1]);
    expect(eye?.position[1]).toBeGreaterThan(nose.position[1]);
    expect(nose.position[2]).toBeGreaterThan(eye?.position[2] ?? Infinity);
    expect(nose.sizeMm).toBe(6);
    expect(rotate(nose.quaternion, [0, 0, 1])[2]).toBeGreaterThan(0.8);
  });

  it('2 回計算しても同じ', () => {
    expect(assemblePattern(parsed(bear))).toEqual(assembly);
  });
});

type PartInput = (typeof bear)['parts'][number];
const partOf = (id: string, rounds: unknown[], more: Partial<PartInput> = {}): PartInput => ({
  ...(single({ rounds: rounds as never }).parts[0] as PartInput),
  id,
  stuffing: 'firm',
  ...more,
});
const build = (parts: PartInput[], accessories: (typeof bear)['accessories'] = []) =>
  assemblePattern(parsed({ ...bear, parts, accessories }));
const small = [[sc(6)], [sc(6)], [sc(6)]];
const eyesAt = (to: string, round: number, ...angles: number[]) => [
  {
    id: 'eye',
    kind: 'safety-eye' as const,
    name: '目',
    placements: angles.map((angle) => ({ to, round, angle })),
  },
];

describe('置き方の決まり', () => {
  it('角度は正面が 0 度、見る人から見て右が正。逆さに付けた部品でも同じ', () => {
    // 土台は編み始めが下、頭は編み始めが上
    const assembly = build(
      [
        partOf('body', ball),
        partOf('head', ball, { placements: [{ to: 'body', round: 16, angle: 0 }] }),
      ],
      [
        ...eyesAt('body', 8, 0, 90, 180, -90),
        { ...eyesAt('head', 8, 0, 90, 180, -90)[0], id: 'e2' } as never,
      ],
    );
    for (const id of ['eye', 'e2']) {
      const [front, right, back, left] = accessoriesOf(assembly, id).map(
        ({ position }) => position,
      );
      expect(front?.[0]).toBeCloseTo(0);
      expect(front?.[2]).toBeGreaterThan(25);
      expect(right?.[0]).toBeGreaterThan(25);
      expect(right?.[2]).toBeCloseTo(0);
      expect(back?.[2]).toBeLessThan(-25);
      expect(left?.[0]).toBeLessThan(-25);
    }
  });

  it('下に付けた足と、正面に付けた口もとでも、右は右', () => {
    const assembly = build(
      [
        partOf('body', ball),
        partOf('leg', small, { placements: [{ to: 'body', round: 3, angle: 0 }] }),
        partOf('snout', small, { placements: [{ to: 'body', round: 9, angle: 0 }] }),
      ],
      [...eyesAt('leg', 2, 90), { ...eyesAt('snout', 2, 90)[0], id: 'e2' } as never],
    );
    for (const id of ['eye', 'e2']) {
      expect(only(accessoriesOf(assembly, id)).position[0]).toBeGreaterThan(3);
    }
  });

  it('傾きは、正で編み始めの側が上がり、負で下がる', () => {
    const directions = [0, 40, -40].map((tilt) => {
      const assembly = build([
        partOf('body', ball),
        partOf('arm', small, { placements: [{ to: 'body', round: 8, angle: 90, tilt }] }),
      ]);
      const [x, y] = axisOf(only(piecesOf(assembly, 'arm')));
      return { outward: -x, upward: -y };
    });
    const [level, up, down] = directions;
    expect(level?.outward).toBeGreaterThan(0.95);
    expect(up?.upward).toBeCloseTo((level?.upward ?? 0) + Math.sin((40 * Math.PI) / 180), 0);
    expect(up?.upward).toBeGreaterThan(0.5);
    expect(down?.upward).toBeLessThan(-0.5);
  });

  it('綿の少ない細長い部品は、相手に食い込まない所まで垂れる', () => {
    const long = Array.from({ length: 10 }, () => [sc(6)]);
    const armOf = (stuffing: 'firm' | 'light') => {
      const assembly = build([
        partOf('body', ball),
        partOf('arm', long, { stuffing, placements: [{ to: 'body', round: 10, angle: 90 }] }),
      ]);
      return only(piecesOf(assembly, 'arm'));
    };
    expect(axisOf(armOf('firm'))[1]).toBeLessThan(0.3);
    const light = armOf('light');
    expect(axisOf(light)[1]).toBeGreaterThan(0.4);
    // 先は胴の外
    expect(light.position[0]).toBeGreaterThan(28);
  });

  it.each([1, 5, 8, 12, 16])('%i 段目に付けた部品は、相手の面に接する', (round) => {
    const assembly = build([
      partOf('body', ball),
      partOf('ear', [...small, [sc(6)]], { placements: [{ to: 'body', round, angle: 60 }] }),
    ]);
    const ear = only(piecesOf(assembly, 'ear'));
    const height = shapeOf(
      { ...bear, accessories: [], parts: [partOf('ear', [...small, [sc(6)]])] },
      'ear',
    ).size.height;
    const [x, y, z] = axisOf(ear);
    const base = [
      ear.position[0] + x * height,
      ear.position[1] + y * height,
      ear.position[2] + z * height,
    ];
    const [ax, ay, az] = ear.anchor ?? [NaN, NaN, NaN];
    const gap = Math.hypot((base[0] ?? 0) - ax, (base[1] ?? 0) - ay, (base[2] ?? 0) - az);
    expect(gap).toBeLessThan(4);
  });

  it('相手と同じくらい太い部品は、端の丸みの途中の段に付けても、軸をそろえる', () => {
    const headAt = (round: number) =>
      only(
        piecesOf(
          build([
            partOf('body', ball),
            partOf('head', ball, { placements: [{ to: 'body', round, angle: 0 }] }),
          ]),
          'head',
        ),
      );
    for (const round of [14, 15, 16]) {
      const [x, y, z] = headAt(round).position;
      expect(Math.hypot(x, z)).toBeCloseTo(0);
      expect(y).toBeGreaterThan(90);
    }
    // 手前の段に付けるほど、深く重なる
    expect(headAt(14).position[1]).toBeLessThan(headAt(16).position[1]);
    expect(headAt(8).position[2]).toBeGreaterThan(50);
  });

  it('相手に付けた向きを変えると、頭の正面もその向きになる', () => {
    const assembly = build(
      [
        partOf('body', ball),
        partOf('head', ball, { placements: [{ to: 'body', round: 16, angle: 90 }] }),
      ],
      eyesAt('head', 8, 0, 90),
    );
    const [front, right] = pair(accessoriesOf(assembly, 'eye'));
    expect(front.position[0]).toBeGreaterThan(25);
    // 右を向いた頭の、頭から見た左 (見る人から見て右) は奥
    expect(right.position[2]).toBeLessThan(-25);
  });

  it('端に付けた部品を真横まで傾けても、向きが壊れず、つながって動く', () => {
    const headAt = (angle: number, tilt: number) =>
      only(
        piecesOf(
          build([
            partOf('body', ball),
            partOf('head', ball, { placements: [{ to: 'body', round: 16, angle, tilt }] }),
          ]),
          'head',
        ),
      ).quaternion;
    for (const angle of [0, 10, 45, 90, 180]) {
      for (const tilt of [-90, 90]) {
        const exact = headAt(angle, tilt);
        expect(Math.hypot(...exact)).toBeCloseTo(1, 9);
        for (const near of [tilt - 1, tilt + 1]) {
          const same = headAt(angle, near).reduce((sum, v, i) => sum + v * (exact[i] ?? 0), 0);
          expect(Math.abs(same)).toBeGreaterThan(0.999);
        }
      }
    }
  });

  it('同じ部品を相手の個数だけくり返す', () => {
    const assembly = build([
      partOf('body', ball),
      partOf('arm', small, {
        placements: [
          { to: 'body', round: 8, angle: 90 },
          { to: 'body', round: 8, angle: -90 },
        ],
      }),
      partOf('finger', [[sc(4)]], {
        placements: [
          { to: 'arm', round: 2, angle: 0 },
          { to: 'arm', round: 2, angle: 180 },
        ],
      }),
    ]);
    const fingers = piecesOf(assembly, 'finger');
    expect(fingers.map(({ parent }) => assembly.pieces[parent ?? -1]?.part)).toEqual(
      Array.from({ length: 4 }, () => 'arm'),
    );
    expect(fingers.filter(({ position }) => position[0] > 0)).toHaveLength(2);
  });

  it('どこにも付けない部品は、右に離して並べる。作品の寸法は、いちばん大きい組', () => {
    const assembly = build([partOf('hat', small), partOf('body', ball)]);
    expect(assembly.groups.map(({ root }) => root)).toEqual(['body', 'hat']);
    const [body, hat] = pair(assembly.groups);
    expect(hat.bounds.min[0]).toBeGreaterThan(body.bounds.max[0]);
    expect(assembly.size).toEqual(body.size);
    expect(assembly.bounds.max[0]).toBeCloseTo(hat.bounds.max[0]);
  });

  it('平らなモチーフだけの作品は、表を正面に向ける', () => {
    const { size, pieces } = assemblePattern(parsed(motif));
    expect(size.height).toBeCloseTo(size.width);
    expect(size.depth).toBeLessThan(5);
    // 編み始めの側 (表) が手前
    expect(axisOf(only(pieces))[2]).toBeCloseTo(-1);
  });
});

describe('上下の向きと、付ける端', () => {
  /** 上が開いたカップ。編み始めが底で、編み終わりが口 */
  const cup = [
    [sc(6)],
    [{ repeat: 6, ops: [{ st: 'inc' }] }],
    [{ repeat: 6, ops: [sc(1), { st: 'inc' }] }],
    ...Array.from({ length: 4 }, () => [sc(18)]),
  ];
  const ENDS = ['start', 'finish'] as const;
  type EndName = (typeof ENDS)[number];
  /** 部品の両端の中心の、作品全体での場所 */
  const endsOf = (assembly: Assembly, part: string) => {
    const piece = only(piecesOf(assembly, part));
    const shape = assembly.shapes[piece.shape];
    const [first, last] =
      shape?.form === 'tube'
        ? [shape.rings[0]?.y ?? 0, shape.rings.at(-1)?.y ?? 0]
        : [shape?.rows[0]?.y ?? 0, shape?.rows.at(-1)?.y ?? 0];
    const at = (y: number) => {
      const moved = rotate(piece.quaternion, [0, y, 0]);
      return piece.position.map((value, i) => value + (moved[i] ?? 0)) as unknown as Vec3;
    };
    return { start: at(first), finish: at(last), anchor: piece.anchor ?? ([0, 0, 0] as const) };
  };
  const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  it('編み始めを上にした土台は、寸法を変えずに上下を返す。正面と左右はそのまま', () => {
    const eyes = eyesAt('body', 3, 0, 90, 180, -90);
    const [plain, turned] = [
      build([partOf('body', cup)], eyes),
      build([partOf('body', cup, { top: 'start' })], eyes),
    ];
    expect(axisOf(only(turned.pieces))[1]).toBeCloseTo(-1);
    expect(turned.bounds.min[1]).toBeCloseTo(0);
    for (const key of ['width', 'height', 'depth'] as const) {
      expect(turned.size[key]).toBeCloseTo(plain.size[key], 6);
    }
    expect(plain.accessories).toHaveLength(4);
    turned.accessories.forEach(({ position }, i) => {
      const [x, y, z] = plain.accessories[i]?.position ?? [NaN, NaN, NaN];
      expect(position[0]).toBeCloseTo(x, 6);
      expect(position[1]).toBeCloseTo(plain.size.height - y, 6);
      expect(position[2]).toBeCloseTo(z, 6);
    });
  });

  it('平らな円も、編み始めを上にすると書けば立てる。省けば表を正面に向けたまま', () => {
    const disc = cup.slice(0, 3);
    const axisAt = (more: Partial<PartInput>) =>
      axisOf(only(build([partOf('disc', disc, { stuffing: 'none', ...more })]).pieces));
    expect(axisAt({})[2]).toBeCloseTo(-1);
    expect(axisAt({ top: 'finish' })[2]).toBeCloseTo(-1);
    expect(axisAt({ top: 'start' })[1]).toBeCloseTo(-1);
  });

  it('既定の端を書いても、省いたときと同じ', () => {
    const written = {
      ...bear,
      parts: bear.parts.map((part) => ({
        ...part,
        top: 'finish' as const,
        placements: part.placements?.map((at) => ({ ...at, attach: 'finish' as const })) ?? [],
      })),
    };
    expect(assemblePattern(parsed(written))).toEqual(assemblePattern(parsed(bear)));
  });

  const cases = ENDS.flatMap((top) =>
    ENDS.flatMap((attach) => [1, 6, 8, 11, 16].map((round) => ({ top, attach, round }))),
  );
  it.each(cases)(
    '上が $top の土台の $round 段目に $attach の端を付けると、もう一方が外を向く。右は右',
    ({ top, attach, round }) => {
      // 端の段では軸をそろえ、途中の段では面に付く
      const angles = round === 1 || round === 16 ? [0] : [40, -40];
      const assembly = build(
        [
          partOf('body', ball, { top }),
          partOf('cup', cup, {
            placements: angles.map((angle) => ({ to: 'body', round, angle, attach })),
          }),
        ],
        [
          { ...eyesAt('cup', 6, 90)[0], id: 'right' } as never,
          { ...eyesAt('cup', 6, -90)[0], id: 'left' } as never,
        ],
      );
      expect(assembly.bounds.min[1]).toBeCloseTo(0);
      const center = only(assembly.groups).bounds;
      expect(center.min[0]).toBeCloseTo(-center.max[0], 4);
      const body = endsOf(assembly, 'body');
      const middle = (body.start[1] + body.finish[1]) / 2;
      piecesOf(assembly, 'cup').forEach((piece, i) => {
        const { start, finish, anchor } = endsOf({ ...assembly, pieces: [piece] }, 'cup');
        const [near, far] = attach === 'start' ? [start, finish] : [finish, start];
        expect(distance(near, anchor)).toBeLessThan(12);
        expect(distance(far, anchor)).toBeGreaterThan(distance(near, anchor) + 8);
        // 外の端は、土台の中心からも遠い
        const from: Vec3 = [0, middle, 0];
        expect(distance(far, from)).toBeGreaterThan(distance(near, from) + 10);
        if (angles.length === 2) expect(Math.sign(piece.position[0])).toBe(i === 0 ? 1 : -1);
        // round は編み始めから数える
        if (round !== 8) {
          const isUpper = round < 8 === (top === 'start');
          expect(anchor[1] > middle).toBe(isUpper);
        }
        const xOf = (id: string) => accessoriesOf(assembly, id)[i]?.position[0] ?? NaN;
        expect(xOf('right')).toBeGreaterThan(xOf('left') + 3);
      });
    },
  );

  it.each(ENDS)('面の途中に付けた %s の端は、傾けると外の端が上がる', (attach: EndName) => {
    const rise = (tilt: number) => {
      const { start, finish } = endsOf(
        build([
          partOf('body', ball, { top: 'start' }),
          partOf('cup', cup, { placements: [{ to: 'body', round: 8, angle: 90, tilt, attach }] }),
        ]),
        'cup',
      );
      return attach === 'start' ? finish[1] - start[1] : start[1] - finish[1];
    };
    expect(rise(40)).toBeGreaterThan(rise(0) + 5);
    expect(rise(-40)).toBeLessThan(rise(0) - 5);
  });

  it('往復に編む部品も、編み始めの線を相手に付けられる', () => {
    const tab = Array.from({ length: 6 }, () => [sc(4)]);
    const { start, finish, anchor } = endsOf(
      build([
        partOf('body', ball),
        partOf('tab', tab, {
          start: { type: 'chain', count: 4 },
          mode: 'flat',
          placements: [{ to: 'body', round: 8, angle: 90, attach: 'start' }],
        }),
      ]),
      'tab',
    );
    expect(distance(start, anchor)).toBeLessThan(3);
    expect(finish[0]).toBeGreaterThan(start[0] + 25);
  });

  it('綿の少ない細長い部品は、編み始めを付けても、相手の外へ垂れる', () => {
    const long = Array.from({ length: 10 }, () => [sc(6)]);
    const at = (attach: EndName) =>
      endsOf(
        build([
          partOf('body', ball),
          partOf('arm', long, {
            stuffing: 'light',
            placements: [{ to: 'body', round: 10, angle: 90, attach }],
          }),
        ]),
        'arm',
      );
    const [byStart, byFinish] = [at('start'), at('finish')];
    expect(byStart.finish[1]).toBeLessThan(byStart.start[1] - 15);
    expect(byStart.finish[0]).toBeGreaterThan(28);
    expect(distance(byStart.finish, byFinish.start)).toBeLessThan(6);
  });
});

describe('大きな編み図', () => {
  const time = <T>(run: () => T) => {
    const from = Date.now();
    const value = run();
    return { value, ms: Date.now() - from };
  };

  it('目が多すぎると、1 目ずつの置き方を省いて輪郭だけにする', () => {
    const rounds = [[sc(400)], ...Array.from({ length: 199 }, () => [sc(400)])];
    const parts = Array.from({ length: 5 }, (_, i) => partOf(`p${String(i)}`, rounds));
    const { value, ms } = time(() => build(parts));
    expect(value.detail).toBe('surface');
    expect(value.totalStitches).toBe(5 * 200 * 400);
    expect(value.shapes.every(({ stitches }) => stitches === null)).toBe(true);
    expect(ms).toBeLessThan(3_000);
  });

  it('頼めば、小さい編み図でも 1 目ずつの置き方を省く。寸法と置き方は同じ', () => {
    const pattern = parsed(bear);
    const [full, outline] = [
      assemblePattern(pattern),
      assemblePattern(pattern, { stitches: false }),
    ];
    expect([full.detail, outline.detail]).toEqual(['stitches', 'surface']);
    expect(outline.shapes.every(({ stitches }) => stitches === null)).toBe(true);
    const { shapes, detail } = outline;
    expect({ ...full, shapes, detail }).toEqual(outline);
    expect(outline.shapes.map(({ size }) => size)).toEqual(full.shapes.map(({ size }) => size));
  });

  it('置く個数にも上限があり、省いた数を返す', () => {
    const wall = Array.from({ length: 50 }, () => [sc(60)]);
    const around = (to: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({ to, round: (i % 40) + 1, angle: i * 9 - 180 }));
    const parts = [
      partOf('body', wall),
      partOf('mid', small, { placements: around('body', 25) }),
      ...['a', 'b', 'c'].map((id) =>
        partOf(id, small, { placements: around('mid', 40).map((at) => ({ ...at, round: 2 })) }),
      ),
    ];
    const { value, ms } = time(() => build(parts, eyesAt('a', 1, 0)));
    expect(value.pieces).toHaveLength(SHAPE_LIMITS.pieces);
    expect(value.omitted.pieces).toBe(1 + 25 + 3_000 - SHAPE_LIMITS.pieces);
    expect(value.accessories.length + value.omitted.accessories).toBe(1_000);
    expect(ms).toBeLessThan(3_000);
  });

  it('極端なゲージ・綿・傾きでも、数が壊れない', () => {
    const chain = { type: 'chain', count: 1 } as const;
    const rounds = [
      [[sc(1)]],
      [
        [{ st: 'ch', n: 1 }, sc(1)],
        [{ skip: 1 }, { same: [{ st: 'tr', n: 200 }] }],
        [{ repeat: 100, ops: [{ st: 'dec' }] }],
      ],
      [
        [sc(400)],
        [{ repeat: 20, ops: [{ together: 20, st: 'sc' }] }],
        [{ together: 20, st: 'dc' }],
      ],
    ];
    for (const [stitchMm, roundMm] of [
      [0.1, 200],
      [200, 0.1],
      [200, 200],
    ] as const) {
      for (const stuffing of ['firm', 'none'] as const) {
        for (const mode of ['spiral', 'flat'] as const) {
          for (const [i, body] of rounds.entries()) {
            const flat = partOf(
              'chained',
              [[sc(mode === 'flat' ? 1 : 2)], [{ st: 'sl', n: mode === 'flat' ? 1 : 2 }]],
              {
                start: chain,
                mode,
                stuffing,
                placements: [0, 90, 180, -180, -37].map((angle) => ({
                  to: 'body',
                  round: body.length,
                  angle,
                  tilt: angle,
                })),
              },
            );
            const input = {
              ...bear,
              gauge: { stitchMm, roundMm },
              parts: [partOf('body', body, { mode, stuffing }), flat],
              accessories: eyesAt('chained', 1, 0, 180, -91),
            };
            const assembly = assemblePattern(parsed(input));
            expect(
              numbersIn(assembly).every(Number.isFinite),
              JSON.stringify({ stitchMm, roundMm, stuffing, mode, i }),
            ).toBe(true);
            for (const { quaternion } of [...assembly.pieces, ...assembly.accessories]) {
              expect(Math.hypot(...quaternion)).toBeCloseTo(1, 6);
            }
          }
        }
      }
    }
  });
});
