import { describe, expect, it } from 'vitest';
import { drawPattern, parsePattern, type Pattern, PICTURE_VIEWS } from '../src/index.ts';
import { bear } from './samples.ts';

type View = 'front' | 'side' | 'back' | 'top' | 'bottom' | 'angle';
type Rgb = readonly [number, number, number];

const checked = (data: unknown): Pattern => {
  const parsed = parsePattern(data);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.pattern;
};
const ORDER: View[] = ['front', 'side', 'back', 'top', 'bottom', 'angle'];
const BACKGROUND = 0;
const INK = 1;

/** 絵を、こまごとに読む */
const look = (data: unknown) => {
  const picture = drawPattern(checked(data));
  if (picture === null) throw new Error('描けない');
  const { width, rows, palette } = picture;
  const cell = width / 3;
  const numberAt = (view: View, x: number, y: number) => {
    const at = ORDER.indexOf(view);
    const [left, top] = [(at % 3) * cell, Math.floor(at / 3) * cell];
    return rows[(top + y) * (width + 1) + left + x + 1] ?? -1;
  };
  const colorAt = (view: View, x: number, y: number) =>
    [...palette.subarray(numberAt(view, x, y) * 3).subarray(0, 3)] as unknown as Rgb;
  /** 色が `is` に当たる点の、数と真ん中と範囲。真ん中は、こまの中心から右と上が正。文字の所は見ない */
  const find = (view: View, is: (color: Rgb, number: number) => boolean) => {
    let [count, x, y] = [0, 0, 0];
    let [west, east, north, south] = [cell, 0, cell, 0];
    for (let j = 18; j < cell - 1; j += 1) {
      for (let i = 1; i < cell - 1; i += 1) {
        if (!is(colorAt(view, i, j), numberAt(view, i, j))) continue;
        count += 1;
        x += i - cell / 2;
        y += cell / 2 - j;
        [west, east] = [Math.min(west, i), Math.max(east, i)];
        [north, south] = [Math.min(north, j), Math.max(south, j)];
      }
    }
    return { count, x: x / count, y: y / count, width: east - west + 1, height: south - north + 1 };
  };
  return { ...picture, cell, numberAt, find };
};

const red = ([r, g, b]: Rgb) => r > 1.6 * g && r > 1.6 * b && r > 60;
const green = ([r, g, b]: Rgb) => g > 1.6 * r && g > 1.6 * b && g > 50;
const blue = ([r, g, b]: Rgb) => b > 1.6 * r && b > 1.6 * g && b > 60;
const drawn = (_: Rgb, number: number) => number !== BACKGROUND;

const sc = (n: number, yarn?: string) => ({ st: 'sc', n, ...(yarn !== undefined && { yarn }) });
const round = (yarn: string, ...ops: unknown[]) => ({ yarn, ops });
const grow = (yarn: string, count: number) => [
  round(yarn, sc(6)),
  ...Array.from({ length: count - 1 }, (_, i) =>
    round(yarn, { repeat: 6, ops: [...(i > 0 ? [sc(i)] : []), { st: 'inc' }] }),
  ),
];
const straight = (yarn: string, count: number, stitches: number) =>
  Array.from({ length: count }, () => round(yarn, sc(stitches)));
const YARNS = [
  { id: 'W', name: '白', color: '#f4f0e8' },
  { id: 'R', name: '赤', color: '#d02020' },
  { id: 'G', name: '緑', color: '#209030' },
  { id: 'B', name: '青', color: '#2040d0' },
];
const pattern = (parts: object[], accessories: object[] = []) => ({
  schemaVersion: 1,
  gauge: { stitchMm: 5, roundMm: 5 },
  yarns: YARNS,
  parts,
  accessories,
});
const tube = (id: string, rounds: object[], more: object = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds,
  ...more,
});
const eye = (color: string, angle: number, more: object = {}) => ({
  id: `eye${String(angle + 180)}`,
  kind: 'safety-eye',
  name: '目',
  sizeMm: 10,
  color,
  placements: [{ to: 'body', round: 9, angle }],
  ...more,
});
/** 上から編んだドーム。裾の 2 段が緑 */
const DOME = tube('body', [...grow('W', 6), ...straight('W', 6, 36), ...straight('G', 2, 36)], {
  top: 'start',
});

describe('向き', () => {
  it('こまの並びと見出しは決まっている', () => {
    expect(PICTURE_VIEWS.map(({ label }) => label.split(' ')[0]?.toLowerCase())).toEqual(ORDER);
  });

  it('見る人の右と左に付けた目が、どの向きでも Web の 3D と同じ側に見える', () => {
    const { find } = look(pattern([DOME], [eye('#d02020', 40), eye('#2040d0', -40)]));
    expect(find('front', red).x).toBeGreaterThan(5);
    expect(find('front', blue).x).toBeLessThan(-5);
    // 左の側から見るので、正面が右を向き、右の目は隠れる
    expect(find('side', blue).x).toBeGreaterThan(5);
    expect(find('side', red).count).toBe(0);
    expect(find('back', red).count).toBe(0);
    // 上は正面が下、下は正面が上。どちらも、右は見る人の右
    expect(find('top', red).x).toBeGreaterThan(5);
    expect(find('top', red).y).toBeLessThan(-5);
    expect(find('bottom', red).x).toBeGreaterThan(5);
    expect(find('bottom', red).y).toBeGreaterThan(5);
  });

  it('編み始めを上にすると、裾の色が下に出る。編み終わりを上にすると上に出る', () => {
    expect(look(pattern([DOME])).find('front', green).y).toBeLessThan(-20);
    const standing = { ...DOME, top: 'finish' };
    expect(look(pattern([standing])).find('front', green).y).toBeGreaterThan(20);
  });

  it('正面・横・上・下は同じ縮尺で、縦横の比は計算した寸法と同じ', () => {
    const { find } = look(pattern([tube('body', [...grow('R', 4), ...straight('R', 16, 24)])]));
    const [front, side, top] = [find('front', drawn), find('side', drawn), find('top', drawn)];
    // 直径 24 目 × 5 mm ÷ π ≒ 38 mm、高さは 16 段と底で 90 mm ほど
    expect(front.height / front.width).toBeGreaterThan(2);
    expect(front.height / front.width).toBeLessThan(2.6);
    expect(Math.abs(side.width - front.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(top.width - front.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(top.height - top.width)).toBeLessThanOrEqual(1);
  });
});

describe('色と形', () => {
  it('段ごとの色が、帯になって出る', () => {
    const rounds = [...grow('W', 5), ...straight('R', 3, 30), ...straight('B', 3, 30)];
    const { find } = look(pattern([tube('body', rounds)]));
    const [low, high] = [find('front', red), find('front', blue)];
    expect(low.count).toBeGreaterThan(200);
    expect(high.y).toBeGreaterThan(low.y + 5);
  });

  it('段の途中で替えた糸は、編んだ所に出る。輪は背中から編み始める', () => {
    const face = straight('W', 6, 36).map(({ yarn }) => round(yarn, sc(12), sc(12, 'R'), sc(12)));
    const { find } = look(pattern([tube('body', [...grow('W', 6), ...face])]));
    expect(find('front', red).count).toBeGreaterThan(500);
    expect(Math.abs(find('front', red).x)).toBeLessThan(3);
    expect(find('back', red).count).toBe(0);
  });

  it.each([48, 36, 30, 10])('%i 目の段の 1 目だけの色替えも、どこにあっても絵に出る', (count) => {
    const views = ['front', 'side', 'back'] as const;
    const plain = { start: { type: 'chain-ring', count }, stuffing: 'none' };
    for (let i = 0; i < count; i += 1) {
      const ops = [
        ...(i > 0 ? [sc(i)] : []),
        sc(1, 'R'),
        ...(i + 1 < count ? [sc(count - 1 - i)] : []),
      ];
      const rounds = Array.from({ length: 6 }, () => round('W', ...ops));
      for (const [mode, shown] of [
        ['spiral', [...views, 'angle']],
        ['flat', ['front', 'back']],
      ] as const) {
        const start = mode === 'flat' ? { type: 'chain', count } : plain.start;
        const { find } = look(pattern([tube('body', rounds, { ...plain, start, mode })]));
        const seen = shown.map((view) => find(view, red).count);
        // 平らな部品では、表と裏の両方に出る
        const least = mode === 'flat' ? Math.min(...seen) : Math.max(...seen);
        expect(least, `${mode} ${String(i)}`).toBeGreaterThan(0);
      }
    }
  });

  it('往復に編む部品は、奇数段を右から、偶数段を左から編む', () => {
    const flat = {
      ...tube('body', [round('W', sc(4, 'R'), sc(12)), round('W', sc(4, 'B'), sc(12))]),
      start: { type: 'chain', count: 16 },
      mode: 'flat',
      stuffing: 'none',
    };
    const { find } = look(pattern([flat]));
    expect(find('front', red).x).toBeGreaterThan(20);
    expect(find('front', blue).x).toBeLessThan(-20);
    // 真横からも、厚みの分だけ見える
    expect(find('side', drawn).count).toBeGreaterThan(5);
  });

  it('開いた口は中が暗く見え、綿を入れて絞った端は閉じて見える', () => {
    const cup = tube('body', [...grow('R', 5), ...straight('R', 5, 30)], { stuffing: 'none' });
    const brightness = (data: object) => {
      const { numberAt, palette, cell } = look(data);
      return palette[numberAt('top', cell / 2 + 2, cell / 2 + 2) * 3] ?? 0;
    };
    const closing = [3, 2, 1].map((n) => round('R', { repeat: 6, ops: [sc(n), { st: 'dec' }] }));
    closing.push(round('R', { repeat: 6, ops: [{ st: 'dec' }] }));
    const ball = tube('body', [...grow('R', 5), ...straight('R', 5, 30), ...closing]);
    expect(brightness(pattern([ball]))).toBeGreaterThan(brightness(pattern([cup])) + 20);
  });

  it('面にすき間や、横に走る線を作らない', () => {
    const { numberAt, cell } = look(pattern([tube('body', grow('R', 9), { stuffing: 'none' })]));
    let holes = 0;
    for (let y = cell / 2 - 40; y < cell / 2 + 40; y += 1) {
      for (let x = cell / 2 - 40; x < cell / 2 + 40; x += 1) {
        if ([BACKGROUND, INK].includes(numberAt('front', x, y))) holes += 1;
      }
    }
    expect(holes).toBe(0);
  });

  it('付属品は、編み図の色と大きさで描き、種類で形が違う', () => {
    const one = (more: object) =>
      look(pattern([DOME], [eye('#d02020', 0, more)])).find('front', red);
    const [small, large] = [one({}), one({ sizeMm: 20 })];
    expect(large.width / small.width).toBeGreaterThan(1.6);
    expect(Math.abs(small.width - small.height)).toBeLessThanOrEqual(3);
    const line = one({ kind: 'embroidery', name: '口', sizeMm: 20 });
    expect(line.width).toBeGreaterThan(3 * line.height);
    // 色のない付属品も、種類ごとの色で描く
    const plain = look(pattern([DOME], [eye('#d02020', 0, { color: null, sizeMm: 20 })]));
    const dark = ([r, g, b]: Rgb, number: number) => number !== INK && r + g + b < 160;
    expect(plain.find('front', dark).count).toBeGreaterThan(50);
  });

  it('白い糸も黒い糸も、背景から見分けられ、陰が付く', () => {
    for (const color of ['#ffffff', '#000000', '#ced6e2']) {
      const data = pattern([tube('body', grow('R', 6))]);
      const { rows, palette, find } = look({ ...data, yarns: [{ ...YARNS[1], color }] });
      expect(find('front', drawn).count).toBeGreaterThan(500);
      const shades = new Set([...rows].filter((number) => number > 2).map((n) => palette[n * 3]));
      expect(shades.size).toBeGreaterThan(3);
    }
  });
});

describe('大きい編み図', () => {
  const at = (count: number, more: object = {}) =>
    Array.from({ length: count }, (_, i) => ({
      to: 'body',
      round: 6 + (i % 8),
      angle: ((i * 47) % 360) - 180,
      ...more,
    }));
  const body = tube('body', [...grow('W', 8), ...straight('W', 12, 48)]);

  it('部品と段が多くても、粗くして描く', () => {
    const arm = tube('arm', [...grow('R', 2), ...straight('R', 170, 12)], { placements: at(40) });
    const { find, palette } = look(pattern([body, arm]));
    expect(find('front', red).count).toBeGreaterThan(100);
    expect(palette.length).toBeLessThanOrEqual(256 * 3);
  });

  it('色が多くても、パレットは 256 色までに収める', () => {
    const colors = (from: number) =>
      Array.from({ length: 20 }, (_, i) => `#${(from + i * 4001).toString(16).padStart(6, '0')}`);
    const beads = [...colors(0x102030), ...colors(0x907050)].map((color, i) =>
      eye(color, i, { sizeMm: 4 }),
    );
    const yarns = colors(0x40c0a0).map((color, i) => ({ id: `Y${String(i)}`, name: 'y', color }));
    const { rows, palette } = look({
      ...pattern([body], beads),
      yarns: [...yarns, YARNS[0]].slice(-20),
    });
    expect(palette.length).toBeLessThanOrEqual(256 * 3);
    const most = rows.reduce((a, b) => Math.max(a, b), 0);
    expect(most * 3).toBeLessThan(palette.length);
  });

  it('大きい物が重なるなら、こまを小さくする。重なりすぎれば描かない', () => {
    const plate = (count: number) => {
      const big = tube('big', grow('R', 16), { stuffing: 'none', placements: at(count) });
      return drawPattern(checked(pattern([body, big])));
    };
    expect(plate(2)?.width).toBe(480);
    expect(plate(30)?.width).toBe(300);
    const huge = [0, 1, 2].map((i) => eye('#d02020', i, { sizeMm: 900, placements: at(33) }));
    expect(drawPattern(checked(pattern([body], huge)))).toBeNull();
  });

  it('同じ編み図なら、いつも同じ絵になる', () => {
    expect(drawPattern(checked(bear))).toEqual(drawPattern(checked(bear)));
  });
});
