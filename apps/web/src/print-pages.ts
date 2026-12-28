import type { ExpandedPart } from '@amizu/pattern';
import { type Box, type ChartLayout, layoutChart, type Range, takeRounds } from './chart-layout.ts';

/** A4 の紙 (px。96 px = 1 インチ)。余白を除いた広さと、2 列に分けたときの 1 列の幅 */
export const PAPER = { width: 698, height: 1_020, column: 333, gap: 22 } as const;

/** 紙に置くもの。高さは、画面で測った px */
export interface Block {
  key: string;
  /** 2 列分の幅を使う */
  wide?: boolean;
  /** 新しい紙から始める */
  fresh?: boolean;
  /** 見出し。途中で分けたら、次の列でもくり返す */
  head: number;
  /** ここでだけ分けられる */
  rows: readonly number[];
}
/** 紙に置いた 1 かたまり。`from` から `to` の前までの行 */
export interface Piece {
  key: string;
  from: number;
  to: number;
  x: number;
  y: number;
}
export type Page = Piece[];

const RIGHT = PAPER.width - PAPER.column;

/**
 * 紙に割り付ける。1 列に収まるものは途中で切らない。収まらない長い表だけを、行の間で分ける
 * @param first 1 枚目の題と写真の高さ
 * @param running 2 枚目からの題の高さ
 */
export function paginate(blocks: readonly Block[], first: number, running: number): Page[] {
  const pages: Page[] = [[]];
  let top = first;
  /** 左と右の列で、次に置ける高さ */
  let next: [number, number] = [first, first];
  const page = () => pages.at(-1) ?? [];
  const isEmpty = () => page().length === 0;
  const open = () => {
    pages.push([]);
    top = running;
    next = [running, running];
  };
  const full = PAPER.height - running;

  for (const { key, wide = false, fresh = false, head, rows } of blocks) {
    if (fresh && !isEmpty()) open();
    const height = rows.reduce((sum, row) => sum + row, head);
    const put = (column: 0 | 1, y: number, from: number, to: number, size: number) => {
      page().push({ key, from, to, x: column === 0 ? 0 : RIGHT, y });
      const end = y + size + PAPER.gap;
      if (wide) next = [end, end];
      else next[column] = end;
    };
    /** いまの紙で、いちばん上に置ける列 */
    const spot = () => {
      const column = !wide && next[1] < next[0] ? 1 : 0;
      return { column, y: wide ? Math.max(...next) : next[column] } as const;
    };
    let { column, y } = spot();
    if (y + height > PAPER.height && !(isEmpty() && top <= running)) {
      // 1 枚目の題が大きいときも、次の紙なら入ることがある
      if (!isEmpty() || height <= full) open();
      ({ column, y } = spot());
    }
    if (y + height <= PAPER.height) {
      put(column, y, 0, rows.length, height);
      continue;
    }
    for (let from = 0; from < rows.length;) {
      let to = from;
      let size = head;
      while (to < rows.length && y + size + (rows[to] ?? 0) <= PAPER.height) {
        size += rows[to] ?? 0;
        to += 1;
      }
      if (to === from) {
        // 1 行も入らない。題のない所でも入らない行は、はみ出しても落とさずに置く
        if (y > running) {
          open();
          ({ column, y } = spot());
          continue;
        }
        size += rows[to] ?? 0;
        to += 1;
      }
      put(column, y, from, to, size);
      from = to;
      if (from >= rows.length) break;
      if (wide || column === 1) open();
      column = wide || column === 1 ? 0 : 1;
      y = next[column];
    }
  }
  return pages;
}

/** 長い文を、紙に収まる行に分ける。1 段の文は、数万字になりうる */
export function chunkText(text: string, size = 240): string[] {
  const letters = Array.from(text);
  const chunks: string[] = [];
  for (let i = 0; i < letters.length; i += size) chunks.push(letters.slice(i, i + size).join(''));
  return chunks.length > 0 ? chunks : [''];
}

/** 紙に描く図 1 枚 */
export interface ChartTile {
  layout: ChartLayout;
  /** この紙に描く範囲。図が 1 枚に収まれば、図の全体 */
  view: Box;
  /** 細編み 1 目の大きさ (px) */
  unit: number;
  wide: boolean;
  range: Range;
  /** 大きな図を分けたときの、何枚目か */
  sheet: { row: number; column: number; rows: number; columns: number } | null;
}

/** 記号の大きさ (px)。目の多い編みぐるみは `best`、模様や往復編みは `large` まで大きくする。1 列に `column` より小さくしか入らなければ 2 列分に、`least` より小さければ分ける */
export const UNIT = { best: 12, large: 20, column: 10, least: 9 } as const;
/** 2 枚目からの題の高さ。styles.css の `.paper-head.running` と合わせる */
export const RUNNING = 56;
/** 図に使える高さ。紙の題と、いちばん長い部品の名前でも収まる見出しの分 (164) を除く */
export const ROOM = PAPER.height - RUNNING - 164;
/** 分けた図が、となりと重なる幅 (目) */
const OVERLAP = 1;
/** 1 回の印刷で描く記号の上限。端末が固まらないようにするため */
export const PRINT_STITCHES = 30_000;

/** 記号が読める大きさのまま紙に収まるように、段で分け、それでも大きい図は何枚かに分ける */
export function chartTiles(part: ExpandedPart): ChartTile[] {
  const most = { width: PAPER.width / UNIT.least, height: ROOM / UNIT.least };
  const tiles: ChartTile[] = [];
  const last = part.rounds.length;
  for (let from = 1; from <= last;) {
    const whole = layoutChart(part, { from, to: last });
    const first = takeRounds(whole, 1).box;
    const countOf = (size: number, limit: number) =>
      size <= limit ? 1 : Math.ceil((size - OVERLAP) / (limit - OVERLAP));
    // 1 段だけでも入らない幅なら、その枚数を使い切るまで段を増やす
    let columns = countOf(first.width, most.width);
    let rows = countOf(first.height, most.height);
    // 丸い図は縦にも横にも広がるので、縦横を同じ枚数にして、入る段を増やす
    if (whole.frame.round) columns = rows = Math.max(columns, rows);
    const spare = (count: number, limit: number) => count * (limit - OVERLAP) + OVERLAP;
    const fits = ({ box }: ChartLayout) =>
      box.width <= spare(columns, most.width) && box.height <= spare(rows, most.height);
    // 段を増やすほど大きくなるので、半分ずつ探す
    let [low, high] = [1, whole.rounds.length];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(takeRounds(whole, middle))) low = middle;
      else high = middle - 1;
    }
    const layout = takeRounds(whole, low);
    const range = { from, to: from + low - 1 };
    from += low;
    const { box, kind } = layout;
    // 段が決まると、見込んだ枚数が要らないことがある (横に長い長円など)
    columns = countOf(box.width, most.width);
    rows = countOf(box.height, most.height);
    const best = kind === 'rings' ? UNIT.best : UNIT.large;
    if (columns * rows === 1) {
      const inColumn = Math.min(best, PAPER.column / box.width, ROOM / box.height);
      const wide = inColumn < UNIT.column;
      const unit = wide ? Math.min(best, PAPER.width / box.width, ROOM / box.height) : inColumn;
      tiles.push({ layout, view: box, unit, wide, range, sheet: null });
      continue;
    }
    const width = Math.min(most.width, box.width);
    const height = Math.min(most.height, box.height);
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const view = {
          x: box.x + column * (most.width - OVERLAP),
          y: box.y + row * (most.height - OVERLAP),
          width,
          height,
        };
        const sheet = { row: row + 1, column: column + 1, rows, columns };
        tiles.push({ layout, view, unit: UNIT.least, wide: true, range, sheet });
      }
    }
  }
  return tiles;
}
