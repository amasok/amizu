import {
  expandPart,
  type Mark,
  type PartShape,
  type Pattern,
  STITCH_NAMES,
  STITCHES,
} from '@amizu/pattern';
import { Quaternion, Vector3 } from 'three';
import { type Glyph, glyphHeight, glyphKey } from './geometry.ts';

/** 部品の中の、同じ形の記号の並び */
export interface GlyphSet {
  glyph: Glyph;
  /** 記号の真ん中。1 つに x・y・z の 3 つ */
  positions: number[];
  /** 1 つに x・y・z・w の 4 つ */
  quaternions: number[];
  scales: number[];
  /** `pattern.yarns` の番号 */
  yarns: number[];
}

/** 記号を面から浮かせる長さ (mm) */
const LIFT = 0.25;

/** 記号を、編み地の外側の面に並べる。1 目に編み入れた細編みは、1 つの V にまとめる */
export function glyphsOf(pattern: Pattern, shape: PartShape): GlyphSet[] {
  const { stitches, thickness } = shape;
  const expanded = expandPart(pattern, shape.part);
  if (stitches === null || expanded === null) return [];
  const sets = new Map<string, GlyphSet>();
  const out = new Vector3();
  const place = (glyph: Glyph, from: number, count: number) => {
    // 偶数個なら、真ん中の 2 つの間に置く
    const [a, b] = [from + Math.floor((count - 1) / 2), from + Math.ceil((count - 1) / 2)];
    const turnA = new Quaternion().fromArray(stitches.quaternions, a * 4);
    const turnB = new Quaternion().fromArray(stitches.quaternions, b * 4);
    const at = new Vector3().fromArray(stitches.positions, a * 3);
    const other = new Vector3().fromArray(stitches.positions, b * 3);
    const apart = at.distanceTo(other);
    // 丸い面の 2 点の真ん中は、面より内側に入る
    const sink = (apart / 2) * Math.tan(turnA.angleTo(turnB) / 4);
    at.lerp(other, 0.5);
    turnA.slerp(turnB, 0.5);
    out.set(0, 0, 1).applyQuaternion(turnA);
    at.addScaledVector(out, thickness / 2 + sink + LIFT);
    const width = stitches.sizes[a * 3] ?? 1;
    const height = stitches.sizes[a * 3 + 1] ?? 1;
    const key = glyphKey(glyph);
    const set = sets.get(key) ?? {
      glyph,
      positions: [],
      quaternions: [],
      scales: [],
      yarns: [],
    };
    sets.set(key, set);
    set.positions.push(...at.toArray());
    set.quaternions.push(...turnA.toArray());
    set.scales.push(Math.min(width * count, height / glyphHeight(glyph)));
    set.yarns.push(stitches.yarns[a] ?? 0);
  };

  let at = 0;
  for (const round of expanded.rounds) {
    const list = round.stitches;
    for (let i = 0; i < list.length;) {
      const { st = 'sc', into = [] } = list[i] ?? {};
      let count = 1;
      if (st === 'sc' && into.length === 1) {
        const same = (k: number) => {
          const next = list[k];
          return next?.st === 'sc' && next.into.length === 1 && next.into[0] === into[0];
        };
        while (same(i + count)) count += 1;
      }
      const mark: Mark = st !== 'sc' ? st : count > 1 ? 'inc' : into.length > 1 ? 'dec' : 'sc';
      const size = mark === 'inc' ? count : mark === 'sc' ? 1 : Math.max(into.length, 1);
      place({ mark, size }, at + i, count);
      i += count;
    }
    at += list.length;
  }
  return [...sets.values()];
}

/** 部品の形に出てくる記号。いつも同じ順に並べる */
export function marksIn(shapes: readonly PartShape[]): Mark[] {
  const used = new Set<Mark>();
  for (const { stitches } of shapes) {
    stitches?.kinds.forEach((kind, i) => {
      const st = STITCHES[kind] ?? 'sc';
      const change = stitches.changes[i];
      used.add(st !== 'sc' || change === 0 ? st : change === 1 ? 'inc' : 'dec');
    });
  }
  return (Object.keys(STITCH_NAMES) as Mark[]).filter((mark) => used.has(mark));
}

/** `index` 番目の目が、何段目の何目めで、どんな編み方か */
export function describeStitch(
  { stitches }: PartShape,
  index: number,
): { where: string; how: string } {
  const round = stitches?.rounds[index];
  if (!stitches || round === undefined) return { where: '', how: '' };
  let first = index;
  while (first > 0 && stitches.rounds[first - 1] === round) first -= 1;
  const st = STITCHES[stitches.kinds[index] ?? 0] ?? 'sc';
  const change = [null, STITCH_NAMES.inc, STITCH_NAMES.dec][stitches.changes[index] ?? 0];
  const how =
    st === 'sc' ? (change ?? STITCH_NAMES.sc) : `${STITCH_NAMES[st]}${change ? `の${change}` : ''}`;
  return { where: `${String(round)} 段目、${String(index - first + 1)} 目め`, how };
}
