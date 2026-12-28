import type { Point } from './chart-frame.ts';
import type { Box } from './chart-layout.ts';

/** 見ている所。`x`・`y` は図の中の真ん中の点、`scale` は全体を出したときの何倍か */
export interface Zoom extends Point {
  scale: number;
}
/** 記号を大きく見られる上限。1 目が、少なくともこの大きさ (px) になるまで */
const CLOSEST = 48;

export const wholeOf = (box: Box): Zoom => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
  scale: 1,
});

/** 図の外を見ないようにする。`unit` は、全体を出したときの 1 目の大きさ (px) */
export function clampZoom({ x, y, scale }: Zoom, box: Box, unit: number): Zoom {
  const next = Math.min(Math.max(scale, 1), Math.max(4, CLOSEST / unit));
  const keep = (at: number, from: number, size: number) => {
    const half = size / next / 2;
    return Math.min(Math.max(at, from + half), from + size - half);
  };
  return { x: keep(x, box.x, box.width), y: keep(y, box.y, box.height), scale: next };
}

/** `at` の点を、画面の同じ所に置いたまま、`factor` 倍にする */
export function zoomAt(zoom: Zoom, factor: number, at: Point, box: Box, unit: number): Zoom {
  const { scale } = clampZoom({ ...zoom, scale: zoom.scale * factor }, box, unit);
  const kept = zoom.scale / scale;
  return clampZoom(
    { x: at.x + (zoom.x - at.x) * kept, y: at.y + (zoom.y - at.y) * kept, scale },
    box,
    unit,
  );
}
