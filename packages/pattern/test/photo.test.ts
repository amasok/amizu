// 写真のように、遠近を付けて写した枠
import { describe, expect, it } from 'vitest';
import {
  assemblePattern,
  heightOf,
  parsePattern,
  type Pattern,
  PHOTO_CAMERA,
  photograph,
  type UprightView,
  widthOf,
} from '../src/index.ts';
import { bear } from './samples.ts';

const patternOf = (value: unknown): Pattern => {
  const parsed = parsePattern(value);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.pattern;
};
const shoot = (pattern: Pattern, view: UprightView, pitch?: number) => {
  const assembly = assemblePattern(pattern, { stitches: false });
  const seen = photograph(pattern, assembly, view, pitch);
  if (seen === null) throw new Error('写らない');
  const pieces = assembly.pieces.map(({ part }, i) => ({ part, seen: seen.pieces[i] ?? null }));
  const of = (part: string) =>
    pieces.flatMap((piece) => (piece.part === part && piece.seen ? [piece.seen] : []));
  return { ...seen, of, assembly };
};

/** 直径 `stitches` 目の筒。底は閉じている */
const tube = (id: string, stitches: number, rounds: number, more: object = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds: Array.from({ length: rounds }, () => ({ yarn: 'A', ops: [{ st: 'sc', n: stitches }] })),
  ...more,
});
const withParts = (parts: object[], accessories: object[] = []) =>
  patternOf({
    schemaVersion: 1,
    gauge: { stitchMm: 5, roundMm: 5 },
    yarns: [{ id: 'A', name: '茶', color: '#8a5a3c' }],
    parts,
    accessories,
  });

describe('遠近', () => {
  const knobs = withParts([
    tube('body', 36, 14),
    tube('near', 12, 5, { placements: [{ to: 'body', round: 8, angle: 0 }] }),
    tube('far', 12, 5, { placements: [{ to: 'body', round: 8, angle: 180 }] }),
  ]);

  it('手前の部品は大きく写り、奥に隠れた部品は null になる', () => {
    const front = shoot(knobs, 'front', 0);
    const [near] = front.of('near');
    const size = front.assembly.shapes[1]?.size.width ?? 0;
    expect(near && widthOf(near.frame)).toBeGreaterThan(1.1 * size);
    expect(front.of('far')).toEqual([]);
    expect(shoot(knobs, 'back', 0).of('near')).toEqual([]);
  });

  it('見下ろすと、手前の部品は下に、奥の部品は上に写る', () => {
    const centerOf = (pitch: number) => {
      const [near] = shoot(knobs, 'front', pitch).of('near');
      return near ? (near.frame.bottom + near.frame.top) / 2 : NaN;
    };
    expect(centerOf(0)).toBeGreaterThan(centerOf(PHOTO_CAMERA.pitch) + 3);
  });

  it('side は正面が右、side-left は左', () => {
    const middle = (view: UprightView) => {
      const [near] = shoot(knobs, view).of('near');
      return near ? (near.frame.left + near.frame.right) / 2 : NaN;
    };
    expect(middle('side')).toBeGreaterThan(10);
    expect(middle('side-left')).toBeCloseTo(-middle('side'), 1);
  });
});

it('ほかの部品に隠れた所は、枠に入れない', () => {
  const { of, whole } = shoot(patternOf(bear), 'front');
  const [body] = of('body');
  expect(body?.share).toBeLessThan(1);
  expect(body && heightOf(body.frame)).toBeLessThan(heightOf(whole));
  const legs = of('leg');
  expect(legs).toHaveLength(2);
});

it('真横を向いた平らな部品も、隠れていなければ枠がある', () => {
  const flat = {
    ...tube('disc', 6, 1),
    stuffing: 'none',
    rounds: [
      { yarn: 'A', ops: [{ st: 'sc', n: 6 }] },
      { yarn: 'A', ops: [{ repeat: 6, ops: [{ st: 'inc' }] }] },
    ],
    placements: [{ to: 'body', round: 8, angle: 0 }],
  };
  const { of } = shoot(withParts([tube('body', 36, 14), flat]), 'side', 0);
  const [disc] = of('disc');
  expect(disc && heightOf(disc.frame)).toBeGreaterThan(8);
});

it.each([0, 4, 8, 12])(
  '薄い円の手前の縁が、自分の真ん中を隠したことにならない (%i 度)',
  (pitch) => {
    const growing = (count: number) => [
      { yarn: 'A', ops: [{ st: 'sc', n: 6 }] },
      ...Array.from({ length: count }, (_, i) => ({
        yarn: 'A',
        ops: [{ repeat: 6, ops: [...(i > 0 ? [{ st: 'sc', n: i }] : []), { st: 'inc' }] }],
      })),
    ];
    const straight = Array.from({ length: 40 }, () => ({ yarn: 'A', ops: [{ st: 'sc', n: 30 }] }));
    const pattern = withParts([
      { ...tube('body', 30, 1), rounds: [...growing(4), ...straight] },
      {
        ...tube('disc', 6, 1),
        stuffing: 'none',
        rounds: growing(4),
        placements: [{ to: 'body', round: 20, angle: 0 }],
      },
    ]);
    expect(shoot(pattern, 'side', pitch).of('disc')).toHaveLength(1);
    expect(shoot(pattern, 'back', pitch).of('disc')).toHaveLength(0);
  },
);

it('部品の裏の付属品は、見えないとみなす', () => {
  const eye = (id: string, angle: number) => ({
    id,
    kind: 'safety-eye',
    name: id,
    sizeMm: 6,
    placements: [{ to: 'body', round: 8, angle }],
  });
  const { accessories } = shoot(
    withParts([tube('body', 36, 14)], [eye('front', 20), eye('back', 160)]),
    'front',
  );
  expect(accessories[0]?.x).toBeGreaterThan(0);
  expect(accessories[1]).toBeNull();
});

it('途中の幅は、上から順。ほかの部品と重なって縁が見えない高さは null', () => {
  const cone = {
    ...tube('cone', 6, 1),
    top: 'start',
    rounds: Array.from({ length: 12 }, (_, i) => ({
      yarn: 'A',
      ops:
        i === 0
          ? [{ st: 'sc', n: 6 }]
          : [
              { st: 'sc', n: 3 * i },
              { repeat: 3, ops: [{ st: 'inc' }] },
            ],
    })),
  };
  const [seen] = shoot(withParts([cone]), 'front', 0).of('cone');
  const [top, middle, bottom] = seen?.widths ?? [];
  const width = seen ? widthOf(seen.frame) : NaN;
  expect(top).toBeLessThan(0.75 * (middle ?? NaN));
  expect(middle).toBeLessThan(0.85 * (bottom ?? NaN));
  expect(bottom).toBeLessThan(width);

  const wing = tube('wing', 12, 6, { placements: [{ to: 'body', round: 6, angle: 90 }] });
  const [body] = shoot(withParts([tube('body', 36, 24), wing]), 'front', 0).of('body');
  expect(body?.widths[0]).toBeCloseTo(body ? widthOf(body.frame) : NaN, -1);
  expect(body?.widths[2]).toBeNull();
});
