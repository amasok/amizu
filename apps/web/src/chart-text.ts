import {
  type Mark,
  type Part,
  type Pattern,
  STITCH_NAMES,
  summarizeMaterials,
} from '@amizu/pattern';
import type { ChartLayout, Range } from './chart-layout.ts';
import { rangesText } from './pattern-text.ts';

/** 図に出てくる記号。いつも同じ順に並べる */
export function marksOf(layouts: readonly ChartLayout[]): Mark[] {
  const used = new Set<Mark>();
  for (const { rounds, chains } of layouts) {
    if (chains.length > 0) used.add('ch');
    for (const { glyphs, turning } of rounds) {
      for (const { mark } of [...glyphs, ...turning]) used.add(mark);
    }
  }
  return (Object.keys(STITCH_NAMES) as Mark[]).filter((mark) => used.has(mark));
}

/** 図の読み方。色の名前だけに頼らず、形と場所で伝える */
export function guideOf({ kind, start, rounds }: ChartLayout): string {
  const seams = rounds.some(({ turning }) => turning.length > 0);
  const extra = seams
    ? '番号のわきの鎖と引き抜きは、段の立ち上がりとつなぎで、目数に入れません。'
    : '';
  if (kind === 'rows') {
    return `下から上へ編みます。番号のある側が段の始まりで、矢印が編む向きです。${seams ? '番号のわきの鎖は立ち上がりで、目数に入れません。' : ''}`;
  }
  const from =
    start === 'middle' ? `点線は ${String((rounds[0]?.round ?? 1) - 1)} 段目の終わりです。` : '';
  return `丸の中の番号が段の始まりです。内側から外へ、左回りに編みます。${from}${extra}`;
}

/** `range` の段で使う糸と、替える段。帯は、目がいちばん多い `main` のほかの糸に付く。例「帯の所はベージュ（6〜7 段）」 */
export function yarnNotes(pattern: Pattern, part: Part, main: string, range: Range): string[] {
  const nameOf = (yarn: string) => pattern.yarns.find(({ id }) => id === yarn)?.name ?? yarn;
  const others = summarizeMaterials(pattern).yarns.flatMap(({ id, uses }) => {
    const use = id === main ? undefined : uses.find((one) => one.part === part.id);
    const rounds = use?.rounds.filter((round) => round >= range.from && round <= range.to) ?? [];
    return rounds.length > 0 ? [`帯の所は${nameOf(id)}（${rangesText(rounds)} 段）`] : [];
  });
  return [`糸は${nameOf(main)}`, ...others];
}
