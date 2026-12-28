import type { Paper } from './raster.ts';

/** 横 5・縦 7 の点の文字。1 行が 1 つの数で、大きい桁が左 */
const LETTERS: Record<string, readonly number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 14],
  I: [14, 4, 4, 4, 4, 4, 14],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  '>': [16, 24, 28, 30, 28, 24, 16],
  '^': [4, 4, 14, 14, 31, 31, 0],
  v: [31, 31, 14, 14, 4, 4, 0],
};

/** `dot` は、文字の 1 点の大きさ (ピクセル) */
export const write = (
  { rows, stride }: Pick<Paper, 'rows' | 'stride'>,
  text: string,
  { left, top, dot, ink }: { left: number; top: number; dot: number; ink: number },
) => {
  Array.from(text).forEach((letter, index) => {
    LETTERS[letter]?.forEach((bits, line) => {
      for (let column = 0; column < 5; column += 1) {
        if (((bits >> (4 - column)) & 1) === 0) continue;
        const x = left + (index * 6 + column) * dot + 1;
        for (let y = 0; y < dot; y += 1) {
          const from = (top + line * dot + y) * stride + x;
          rows.fill(ink, from, from + dot);
        }
      }
    });
  });
};
