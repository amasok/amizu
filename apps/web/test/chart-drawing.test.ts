// 記号図の部品の数。多すぎると、印刷の画面が固まる
import { type ExpandedPart, expandPart, parsePattern } from '@amizu/pattern';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { bear, single } from '../../../packages/pattern/test/samples.ts';
import { type ChartLayout, layoutChart } from '../src/chart-layout.ts';
import { ChartDrawing } from '../src/chart.tsx';
import { chartTiles, PRINT_STITCHES } from '../src/print-pages.ts';

function expand(input: unknown, id: string): ExpandedPart {
  const result = parsePattern(input);
  const part = result.ok && expandPart(result.pattern, id);
  if (!part) throw new Error('編み図を読めない');
  return part;
}
const colors = new Map([
  ['A', '#8a5a3c'],
  ['B', '#3c5a8a'],
]);
const draw = (layout: ChartLayout, view?: ChartLayout['box']) =>
  renderToStaticMarkup(
    createElement(ChartDrawing, { layout, colors, unit: 9, text: 9.5, ...(view && { view }) }),
  );
const countOf = (markup: string, pattern: RegExp) => markup.match(pattern)?.length ?? 0;
const edges = (markup: string) => countOf(markup, /class="chart-strip-edge"/g);

describe('糸の帯', () => {
  const dc = (yarn: string, n = 1) => ({ st: 'dc' as const, n, yarn });

  it('1 目ごとに糸を替える大きな編み地でも、部品は増えすぎない', () => {
    const ops = [{ repeat: 200, ops: [dc('A'), dc('B')] }];
    const rounds = Array.from({ length: 75 }, () => ops);
    const start = { type: 'chain' as const, count: 400 };
    const part = expand(single({ start, mode: 'flat', rounds }), 'p');
    expect(part.rounds.length * 400).toBe(PRINT_STITCHES);
    const tiles = chartTiles(part);
    const markup = tiles.map(({ layout, view }) => draw(layout, view)).join('');
    expect(countOf(markup, /<\w/g)).toBeLessThan(15_000);
    expect(edges(markup)).toBeGreaterThanOrEqual(75);
  });

  it('紙の外の帯は描かない。両端が紙の外でも、間が通る帯は描く', () => {
    const start = { type: 'chain' as const, count: 90 };
    const rounds = [
      [dc('A', 80), dc('B', 10)],
      [dc('A', 5), dc('B', 80), dc('A', 5)],
      [dc('A', 90)],
    ];
    const layout = layoutChart(expand(single({ start, mode: 'flat', rounds }), 'p'));
    expect(edges(draw(layout))).toBe(2);
    const { box } = layout;
    const middle = { ...box, x: box.x + box.width / 2 - 5, width: 10 };
    expect(edges(draw(layout, middle))).toBe(1);
  });

  it('同じ段でも、糸ごとに色を分ける', () => {
    const part = expand(bear, 'body');
    const layout = layoutChart(part);
    const markup = draw(layout);
    const striped = layout.rounds.filter(({ strips }) => strips.length > 0);
    expect(striped.length).toBeGreaterThan(0);
    expect(edges(markup)).toBe(striped.length);
  });
});
