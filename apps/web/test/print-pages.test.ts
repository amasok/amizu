import { type ExpandedPart, expandPart, parsePattern } from '@amizu/pattern';
import { describe, expect, it } from 'vitest';
import { bear, motif, single } from '../../../packages/pattern/test/samples.ts';
import { assemblySteps } from '../src/pattern-text.ts';
import {
  type Block,
  chartTiles,
  chunkText,
  type Page,
  paginate,
  PAPER,
  ROOM,
  UNIT,
} from '../src/print-pages.ts';

const block = (key: string, rows: number[], more: Partial<Block> = {}): Block => ({
  key,
  head: 50,
  rows,
  ...more,
});
const lines = (count: number, height = 27) => Array.from({ length: count }, () => height);
const keysOf = (pages: Page[]) => pages.map((page) => page.map(({ key }) => key));

/** 全部の行が 1 回ずつ、紙の中に、重ならずに入る */
function expectWhole(blocks: Block[], first = 200, running = 56) {
  const pages = paginate(blocks, first, running);
  const next = new Map<string, number>();
  pages.forEach((page, i) => {
    const boxes = page.map(({ key, from, to, x, y }) => {
      const one = blocks.find((other) => other.key === key);
      if (!one) throw new Error(`ない: ${key}`);
      expect(from).toBe(next.get(key) ?? 0);
      expect(to).toBeGreaterThan(from);
      next.set(key, to);
      const height = one.rows.slice(from, to).reduce((sum, row) => sum + row, one.head);
      expect(y).toBeGreaterThanOrEqual(i === 0 ? first : running);
      expect(y + height).toBeLessThanOrEqual(PAPER.height);
      return { x, y, height, width: one.wide ? PAPER.width : PAPER.column };
    });
    boxes.forEach((a, j) => {
      for (const b of boxes.slice(j + 1)) {
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        expect(apart).toBe(true);
      }
    });
  });
  for (const { key, rows } of blocks) expect(next.get(key)).toBe(rows.length);
  return pages;
}

describe('紙への割り付け', () => {
  it('短い部品は、2 列に並べて 1 枚に収める', () => {
    const pages = expectWhole([10, 10, 3, 3, 3].map((count, i) => block(String(i), lines(count))));
    expect(pages).toHaveLength(1);
    expect(pages[0]?.map(({ x }) => x)).toEqual([0, 365, 0, 365, 0]);
  });

  it('1 枚に入る表は切らずに、次の紙へ送る', () => {
    const pages = expectWhole([20, 20, 15].map((count, i) => block(String(i), lines(count))));
    expect(keysOf(pages)).toEqual([['0', '1'], ['2']]);
  });

  it('1 列に収まらない長い表だけを分ける', () => {
    const pages = expectWhole([block('a', lines(3)), block('long', lines(90)), block('b', [30])]);
    expect(keysOf(pages)).toEqual([['a'], ['long', 'long'], ['long', 'b']]);
    // 初めの 1 枚でも、続きの列でも、見出しの高さを空ける
    const [first, second] = pages[1] ?? [];
    expect(first?.to).toBe(33);
    expect(second?.from).toBe(33);
  });

  it('2 列分の図は、両方の列の下に置く', () => {
    const pages = expectWhole([
      block('a', [200]),
      block('chart', [200], { wide: true }),
      block('b', [100]),
    ]);
    const below = 200 + 250 + PAPER.gap;
    expect(pages.map((page) => page.map(({ x, y }) => [x, y]))).toEqual([
      [
        [0, 200],
        [0, below],
        [0, below + 250 + PAPER.gap],
      ],
    ]);
  });

  it('新しい紙から始めるものは、前に何もなければそのまま置く', () => {
    const chart = block('chart', [300], { fresh: true });
    expect(keysOf(expectWhole([chart]))).toEqual([['chart']]);
    expect(keysOf(expectWhole([block('a', [30]), chart]))).toEqual([['a'], ['chart']]);
  });

  it('何も選ばなければ 1 枚、題が大きすぎても止まらない', () => {
    expect(paginate([], 200, 56)).toEqual([[]]);
    const pages = paginate([block('a', lines(3)), block('b', lines(80))], 1_500, 56);
    expect(pages[0]).toEqual([]);
    expect(
      pages
        .flat()
        .filter(({ key }) => key === 'b')
        .at(-1)?.to,
    ).toBe(80);
    // 紙より高い 1 行は、落とさずに 1 枚を使う
    expect(paginate([block('a', [5_000, 30])], 100, 56).flat()).toHaveLength(2);
  });

  it('長い文は、1 文字も落とさずに分ける', () => {
    const text = '細編み 1、増し目 1、'.repeat(400) + '𠮷';
    const chunks = chunkText(text);
    expect(chunks.join('')).toBe(text);
    expect(Math.max(...chunks.map(({ length }) => length))).toBeLessThanOrEqual(241);
    expect(chunkText('')).toEqual(['']);
  });
});

describe('紙の記号図', () => {
  const expandAll = (input: unknown): ExpandedPart[] => {
    const result = parsePattern(input);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.pattern.parts.flatMap(({ id }) => expandPart(result.pattern, id) ?? []);
  };
  const tilesOf = (input: unknown) => expandAll(input).map(chartTiles);

  it('見本は、どの部品も 1 列に 1 枚で収まる', () => {
    for (const tiles of [...tilesOf(bear), ...tilesOf(motif)]) {
      expect(tiles).toHaveLength(1);
      expect(tiles[0]?.wide).toBe(false);
      expect(tiles[0]?.sheet).toBeNull();
    }
  });

  const sc = (n: number) => ({ st: 'sc', n });
  const same = (count: number, n: number) => Array.from({ length: count }, () => [sc(n)]);
  const chain = (count: number) => ({ type: 'chain', count }) as const;
  it.each([
    ['細長い筒', single({ rounds: same(200, 8) })],
    ['大きい輪', single({ start: { type: 'chain-ring', count: 400 }, rounds: same(20, 400) })],
    ['大きな底', single({ start: chain(90), mode: 'joined', rounds: same(20, 180) })],
    ['マフラー', single({ start: chain(40), mode: 'flat', rounds: same(200, 40) })],
    ['幅の広い布', single({ start: chain(400), mode: 'flat', rounds: same(50, 400) })],
  ])('%s も、記号を小さくしすぎずに、すべての段を描く', (_name, input) => {
    const [tiles = []] = tilesOf(input);
    let last = 0;
    for (const { range, view, unit, wide, layout, sheet } of tiles) {
      expect(unit).toBeGreaterThanOrEqual(UNIT.least);
      expect(view.width * unit).toBeLessThanOrEqual((wide ? PAPER.width : PAPER.column) + 0.01);
      expect(view.height * unit).toBeLessThanOrEqual(ROOM + 0.01);
      if (!sheet || (sheet.row === 1 && sheet.column === 1)) {
        expect(range.from).toBe(last + 1);
        last = range.to;
      }
      // 何も描いていない図を作らない
      const marks = layout.rounds.flatMap(({ glyphs }) => glyphs);
      const seen = marks.filter(
        ({ at }) =>
          at.x > view.x &&
          at.x < view.x + view.width &&
          at.y > view.y &&
          at.y < view.y + view.height,
      );
      expect(seen.length).toBeGreaterThan(0);
      // 分けた図は、合わせると全体になる
      if (sheet?.row === sheet?.rows && sheet?.column === sheet?.columns) {
        const { box } = layout;
        expect(view.x + view.width).toBeGreaterThanOrEqual(box.x + box.width - 0.01);
        expect(view.y + view.height).toBeGreaterThanOrEqual(box.y + box.height - 0.01);
      }
    }
    expect(last).toBe(expandAll(input)[0]?.rounds.length);
    expect(tiles.length).toBeLessThanOrEqual(12);
  });
});

it('組み立ては、綿を詰める前に付けるものから', () => {
  const result = parsePattern(bear);
  if (!result.ok) throw new Error('見本が正しくない');
  const steps = assemblySteps(result.pattern);
  expect(steps).toHaveLength(7);
  expect(steps[0]).toBe('さし目を、頭の 9 段目、左右 22 度に差す（綿を詰める前）');
  expect(steps[1]).toBe('頭を、胴の 13 段目、正面に付ける');
  expect(steps.at(-1)).toBe('鼻の刺しゅうを、口もとの 1 段目、正面に付ける');
});
