import { memo } from 'react';
import type { Point } from './chart-frame.ts';
import type { Box, ChartLayout, ChartRound, Glyph } from './chart-layout.ts';
import { bandPath, contour, glyphPath, stripPath } from './chart-paths.ts';

/** 番号を間引く間隔。番号どうしが重ならない、いちばん小さいもの */
export const labelStep = (unit: number, size: number) =>
  [1, 2, 5, 10, 20].find((step) => step * unit >= size) ?? 50;

/** 番号を出す段。選んだ段は必ず出し、その近くの番号は隠す */
export const labelled = (
  rounds: readonly number[],
  step: number,
  selected: number | null,
): number[] => {
  const first = rounds[0] ?? 1;
  const last = rounds.at(-1) ?? first;
  return rounds.filter((round) => {
    if (round === selected) return true;
    if (selected !== null && Math.abs(round - selected) < step) return false;
    if (round === first) return true;
    // 1 つおきなら、いちばん外の段にも番号を出す
    if (step <= 2) return (last - round) % step === 0 && round - first >= step;
    return round % step === 0 && round - first >= step;
  });
};

const inside = ({ at }: Glyph, { x, y, width, height }: Box) =>
  at.x > x - 3 && at.x < x + width + 3 && at.y > y - 3 && at.y < y + height + 3;
/** 線が範囲にかかりうるか。両端が外にあって、間だけが入る長い線もある */
const crosses = (points: readonly Point[], { x, y, width, height }: Box) => {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return (
    Math.max(...xs) > x - 1 &&
    Math.min(...xs) < x + width + 1 &&
    Math.max(...ys) > y - 1 &&
    Math.min(...ys) < y + height + 1
  );
};

/** 1 段の、糸の色の帯。1 目ごとに糸を替えると数が増えるので、糸ごとに 1 本にまとめる */
const Strips = memo(function Strips(props: {
  round: ChartRound;
  colors: ReadonlyMap<string, string>;
  view?: Box | undefined;
}) {
  const { round, colors, view } = props;
  const paths = new Map<string, string>();
  for (const { yarn, points } of round.strips) {
    if (view && !crosses(points, view)) continue;
    paths.set(yarn, (paths.get(yarn) ?? '') + stripPath(points));
  }
  if (paths.size === 0) return null;
  return (
    <>
      <path className="chart-strip-edge" strokeWidth={0.2} d={[...paths.values()].join('')} />
      {[...paths].map(([yarn, d]) => (
        <path key={yarn} strokeWidth={0.13} stroke={colors.get(yarn)} d={d} />
      ))}
    </>
  );
});

/** 1 段の記号。1 つずつ要素にすると重いので、線の種類ごとに 1 本にまとめる */
const Marks = memo(function Marks(props: { round: ChartRound; view?: Box | undefined }) {
  const { round, view } = props;
  const paths = { line: '', change: '', dot: '' };
  for (const glyph of [...round.glyphs, ...round.turning]) {
    if (view && !inside(glyph, view)) continue;
    const { mark } = glyph;
    const kind = mark === 'sl' ? 'dot' : mark === 'inc' || mark === 'dec' ? 'change' : 'line';
    paths[kind] += glyphPath(glyph);
  }
  return (
    <>
      {paths.line && <path className="chart-line" d={paths.line} />}
      {paths.change && <path className="chart-change" d={paths.change} />}
      {paths.dot && <path className="chart-dot" d={paths.dot} />}
    </>
  );
});

/** 往復の図で、編む向きを示す矢印 */
const arrow = ({ label, reversed }: ChartRound, away: number) => {
  const way = reversed ? 1 : -1;
  const x = label.x - way * away;
  const y = label.y;
  const at = (dx: number, dy: number) => `${String(x + way * dx)} ${String(y + dy)}`;
  return `M${at(-0.4, 0)}L${at(0.4, 0)}M${at(0.12, -0.26)}L${at(0.4, 0)}L${at(0.12, 0.26)}`;
};

/**
 * 記号図の中身。`<svg>` の中に置く
 * @param unit 細編み 1 目の幅 (px)。線と字が細くなりすぎないようにするのに使う
 * @param text 段の番号の字の大きさ (px)
 * @param view 紙で 1 枚に描く範囲。外の記号は描かない
 */
export function ChartDrawing(props: {
  layout: ChartLayout;
  colors: ReadonlyMap<string, string>;
  unit: number;
  text: number;
  selected?: number | null;
  view?: Box;
}) {
  const { layout, colors, unit, text, selected = null, view } = props;
  const { frame, kind, rounds, chains, start, box } = layout;
  const stroke = Math.max(0.085, 1.1 / unit);
  const font = text / unit;
  const digits = String(rounds.at(-1)?.round ?? 1).length;
  const radius = font * (digits > 2 ? 1.05 : 0.8);
  const step = labelStep(unit, radius * 2 * unit);
  const labels = new Set(
    labelled(
      rounds.map(({ round }) => round),
      step,
      selected,
    ),
  );
  const current = rounds.find(({ round }) => round === selected);
  const first = rounds[0];
  return (
    <g className={`chart-${kind}`} strokeWidth={stroke}>
      {rounds.map((round) =>
        kind !== 'motif' && round.round % 2 === 1 ? (
          <path key={round.round} className="chart-band" d={bandPath(frame, round)} />
        ) : null,
      )}
      {current && (
        <g className="chart-selected" strokeWidth={stroke * 1.4}>
          <path d={bandPath(frame, current)} />
        </g>
      )}
      {start === 'ring' &&
        (frame.round ? (
          <circle className="chart-start" r={0.4} />
        ) : (
          <circle className="chart-start" cy={0.35} r={0.28} />
        ))}
      {start === 'middle' && first && frame.round && (
        <path
          className="chart-middle"
          strokeDasharray="0.4 0.3"
          d={contour(frame, first.inner - 0.1, first)}
        />
      )}
      {chains.length > 0 && <path className="chart-start" d={chains.map(glyphPath).join('')} />}
      {rounds.map((round) => (
        <g key={round.round} className={`chart-round-${String(round.round % 6)}`}>
          <Strips round={round} colors={colors} view={view} />
          <Marks round={round} view={view} />
        </g>
      ))}
      {rounds.map((round) => {
        // 小さく描くと番号が図の端からはみ出すので、内側に寄せる
        const x = Math.min(Math.max(round.label.x, box.x + radius), box.x + box.width - radius);
        const y = Math.max(round.label.y, box.y + radius);
        const name = String(round.round);
        return (
          <g key={round.round}>
            {!frame.round && <path className="chart-arrow" d={arrow(round, radius + 0.5)} />}
            {labels.has(round.round) ? (
              <g className={round.round === selected ? 'chart-label current' : 'chart-label'}>
                <circle cx={x} cy={y} r={radius} />
                <text x={x} y={y + font * 0.36} fontSize={font} textAnchor="middle">
                  {name}
                </text>
              </g>
            ) : (
              <circle className="chart-tick" cx={x} cy={y} r={Math.min(0.2, radius / 2)} />
            )}
          </g>
        );
      })}
    </g>
  );
}
