import type { z } from 'zod';
import type { patternSchema } from '../src/index.ts';

type Input = z.input<typeof patternSchema>;
/** 壊れた要素も書けるように、`ops` の型は決めない */
type Ops = readonly unknown[];
type Round = Input['parts'][number]['rounds'][number];

const round = (yarn: string, ...ops: Ops): Round => ({ yarn, ops: [...ops] });
const sc = (n: number) => ({ st: 'sc' as const, n });
const inc = { st: 'inc' as const };
const dec = { st: 'dec' as const };
const times = (repeat: number, ...ops: Ops) => ({ repeat, ops });
const same = (count: number, make: () => Round) => Array.from({ length: count }, make);

/** 6 目から 6 目ずつ、`count` 段まで増やす */
const growing = (yarn: string, count: number) => [
  round(yarn, sc(6)),
  round(yarn, times(6, inc)),
  ...Array.from({ length: count - 2 }, (_, i) => round(yarn, times(6, sc(i + 1), inc))),
];

const ring = { type: 'ring' as const };

/** デザインの案と同じくま */
export const bear: Input = {
  schemaVersion: 1,
  gauge: { stitchMm: 5, roundMm: 5 },
  yarns: [
    { id: 'A', name: '茶', color: '#8a5a3c' },
    { id: 'B', name: 'ベージュ', color: '#e8d3b0' },
  ],
  parts: [
    {
      id: 'head',
      name: '頭',
      start: ring,
      mode: 'spiral',
      stuffing: 'firm',
      rounds: [
        ...growing('A', 6),
        ...same(6, () => round('A', sc(36))),
        round('A', times(6, sc(4), dec)),
        round('A', times(6, sc(3), dec)),
        round('A', times(6, sc(2), dec)),
      ],
      placements: [{ to: 'body', round: 13, angle: 0 }],
    },
    {
      id: 'body',
      name: '胴',
      start: ring,
      mode: 'spiral',
      stuffing: 'firm',
      rounds: [
        ...growing('A', 5),
        ...same(2, () => round('B', sc(30))),
        ...same(3, () => round('A', sc(30))),
        round('A', times(6, sc(3), dec)),
        round('A', sc(24)),
        round('A', times(6, sc(2), dec)),
      ],
    },
    {
      id: 'arm',
      name: '腕',
      start: ring,
      mode: 'spiral',
      stuffing: 'light',
      rounds: [
        round('A', sc(6)),
        round('A', times(2, sc(2), inc)),
        ...same(7, () => round('A', sc(8))),
      ],
      placements: [
        { to: 'body', round: 11, angle: -90 },
        { to: 'body', round: 11, angle: 90 },
      ],
    },
    {
      id: 'leg',
      name: '足',
      start: ring,
      mode: 'spiral',
      stuffing: 'firm',
      rounds: [...growing('A', 2), ...same(4, () => round('A', sc(12)))],
      placements: [
        { to: 'body', round: 3, angle: -40 },
        { to: 'body', round: 3, angle: 40 },
      ],
    },
    {
      id: 'ear',
      name: '耳',
      start: ring,
      mode: 'spiral',
      stuffing: 'none',
      rounds: [...growing('A', 2), ...same(2, () => round('A', sc(12)))],
      placements: [
        { to: 'head', round: 5, angle: -40 },
        { to: 'head', round: 5, angle: 40 },
      ],
    },
    {
      id: 'muzzle',
      name: '口もと',
      start: ring,
      mode: 'spiral',
      stuffing: 'light',
      rounds: growing('B', 2),
      placements: [{ to: 'head', round: 11, angle: 0 }],
    },
  ],
  accessories: [
    {
      id: 'eye',
      kind: 'safety-eye',
      name: 'さし目',
      sizeMm: 8,
      color: '#23202b',
      note: 'つやあり',
      url: 'https://shop.example/eyes?size=8',
      placements: [
        { to: 'head', round: 9, angle: -22 },
        { to: 'head', round: 9, angle: 22 },
      ],
    },
    {
      id: 'nose',
      kind: 'embroidery',
      name: '鼻の刺しゅう',
      placements: [{ to: 'muzzle', round: 1, angle: 0 }],
    },
  ],
};

/** デザインの案と同じ、平らな花のモチーフ */
export const motif: Input = {
  schemaVersion: 1,
  gauge: { stitchMm: 5, roundMm: 5 },
  yarns: [{ id: 'A', name: '生成り', color: '#f4ead8' }],
  parts: [
    {
      id: 'flower',
      name: '花',
      start: { type: 'chain-ring', count: 8 },
      mode: 'joined',
      stuffing: 'none',
      rounds: [
        round('A', sc(16)),
        round('A', times(16, { st: 'dc' }, { st: 'ch' })),
        round('A', times(8, { skip: 1 }, { same: [{ st: 'dc', n: 5 }] }, { skip: 1 }, sc(1))),
      ],
    },
  ],
};

/** 部品 1 つだけの編み図。段の糸はどれも `A` */
export const single = (part: {
  rounds: Ops[];
  start?: Input['parts'][number]['start'];
  mode?: Input['parts'][number]['mode'];
}): Input => ({
  ...motif,
  yarns: [
    { id: 'A', name: '茶', color: '#8a5a3c' },
    { id: 'B', name: '白', color: '#ffffff' },
  ],
  parts: [
    {
      id: 'p',
      name: '部品',
      start: part.start ?? ring,
      mode: part.mode ?? 'spiral',
      stuffing: 'none',
      rounds: part.rounds.map((ops) => round('A', ...ops)),
    },
  ],
});
