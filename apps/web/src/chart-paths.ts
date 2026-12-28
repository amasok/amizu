import type { Frame, Point } from './chart-frame.ts';
import type { ChartRound, Glyph } from './chart-layout.ts';

const n = (value: number) => String(Math.round(value * 1000) / 1000);
const line = (points: readonly Point[]) =>
  points.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${n(x)} ${n(y)}`).join('');

/** 編み目の記号 1 つの線。JIS L 0201 の形 */
export function glyphPath(glyph: Glyph): string {
  const { mark, at, turn, feet, size } = glyph;
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  /** 記号の真ん中から見て、右へ `x`、上へ `y` */
  const local = (x: number, y: number): Point => ({
    x: at.x + x * cos - y * sin,
    y: at.y - x * sin - y * cos,
  });
  switch (mark) {
    case 'sc':
      return (
        line([local(-0.3, -0.3), local(0.3, 0.3)]) + line([local(-0.3, 0.3), local(0.3, -0.3)])
      );
    case 'inc':
    case 'dec': {
      // V の枝の数が、できる目 (減らし目では、まとめる目) の数
      const up = mark === 'inc' ? 0.34 : -0.34;
      const half = Math.min(0.28 + (size - 2) * 0.08, 0.55);
      return Array.from({ length: size }, (_, i) =>
        line([local(0, -up), local(((2 * i) / (size - 1) - 1) * half, up)]),
      ).join('');
    }
    case 'ch':
      return ellipse(local(-size / 2, 0), local(size / 2, 0), size / 2, size * 0.24, turn);
    case 'sl':
      return ellipse(local(-0.17, 0), local(0.17, 0), 0.17, 0.17, 0);
    case 'popcorn':
      return feet.map((foot) => leaf(foot, at)).join('');
    case 'hdc':
    case 'dc':
    case 'tr': {
      const marks = { hdc: [], dc: [0.55], tr: [0.42, 0.62] }[mark];
      const stems = feet.map((foot) => {
        const [dx, dy] = [at.x - foot.x, at.y - foot.y];
        const length = Math.hypot(dx, dy);
        const [ux, uy] = [dx / length, dy / length];
        const on = (up: number, side: number): Point => ({
          x: foot.x + ux * up - uy * side,
          y: foot.y + uy * up + ux * side,
        });
        return (
          line([on(Math.min(0.14, length / 4), 0), at]) +
          marks
            .map((part) => line([on(length * part - 0.11, -0.22), on(length * part + 0.11, 0.22)]))
            .join('')
        );
      });
      return stems.join('') + line([local(-0.27, 0), local(0.27, 0)]);
    }
  }
}

const ellipse = (from: Point, to: Point, rx: number, ry: number, turn: number) => {
  const arc = `A${n(rx)} ${n(ry)} ${n((-turn * 180) / Math.PI)} 1 0 `;
  return `M${n(from.x)} ${n(from.y)}${arc}${n(to.x)} ${n(to.y)}${arc}${n(from.x)} ${n(from.y)}`;
};

const leaf = (from: Point, to: Point) => {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const length = Math.hypot(dx, dy);
  const bulge = (side: number) => {
    const x = (from.x + to.x) / 2 - (dy / length) * side;
    const y = (from.y + to.y) / 2 + (dx / length) * side;
    return `M${n(from.x)} ${n(from.y)}Q${n(x)} ${n(y)} ${n(to.x)} ${n(to.y)}`;
  };
  return bulge(-0.65) + bulge(0) + bulge(0.65);
};

/** `r` の線。往復の図では、段の幅の横線 */
export function contour(frame: Frame, r: number, { left, right }: { left: number; right: number }) {
  if (!frame.round) return `M${n(left)} ${n(-r)}H${n(right)}`;
  const half = frame.length(0) / 4;
  const arc = `A${n(r)} ${n(r)} 0 0 0 `;
  return `M${n(half)} ${n(-r)}H${n(-half)}${arc}${n(-half)} ${n(r)}H${n(half)}${arc}${n(half)} ${n(-r)}Z`;
}

/** 段の帯の形。`evenodd` で塗る */
export const bandPath = (frame: Frame, round: ChartRound) => {
  const { left, right, inner, outer } = round;
  if (frame.round) return contour(frame, outer, round) + contour(frame, inner, round);
  return `M${n(left)} ${n(-inner)}H${n(right)}V${n(-outer)}H${n(left)}Z`;
};

export const stripPath = (points: readonly Point[]) => line(points);
