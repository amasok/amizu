import { startPlaces, tallyOps } from './count.ts';
import { expandPart, findPart } from './expand.ts';
import { PATTERN_LIMITS } from './limits.ts';
import type { Op, Part, Pattern, StitchKind, StitchOp } from './schema.ts';

export const STITCH_NAMES: Record<StitchKind | 'inc' | 'dec', string> = {
  ch: '鎖編み',
  sl: '引き抜き編み',
  sc: '細編み',
  hdc: '中長編み',
  dc: '長編み',
  tr: '長々編み',
  popcorn: '玉編み',
  inc: '増し目',
  dec: '減らし目',
};

/** 記号の種類。`inc` と `dec` は、細編みの増し目と減らし目 */
export type Mark = keyof typeof STITCH_NAMES;

export type YarnChange = {
  /** `round`: 段の変わり目。`stitch`: 段の途中 */
  at: 'round' | 'stitch';
  /** 新しい糸で編む最初の目。1 から数える */
  stitch: number;
  /** 糸の ID */
  from: string;
  to: string;
  text: string;
};
export type DescribedRound = {
  /** 1 から数える */
  round: number;
  /** できる目 */
  stitches: number;
  /** 前の段 (1 段目は、作り目から拾う数) からの増減。わか、輪にした鎖に編み入れる 1 段目は null */
  change: number | null;
  /** 編み方。例「（細編み 1、増し目 1）×6」 */
  text: string;
  /** 段を代表する記号。増し目・減らし目があればそれを、なければ初めの目 (鎖編みは後回し) */
  mark: Mark;
  /** 段の既定の糸の ID */
  yarn: string;
  /** 初めの `PATTERN_LIMITS.yarnChanges` 回まで */
  yarnChanges: YarnChange[];
  /** `yarnChanges` に入れなかった色替えの回数 */
  moreYarnChanges: number;
};

type NameOf = (yarn: string) => string;

const describeOps = (ops: readonly Op[], roundYarn: string, nameOf: NameOf): string => {
  const withYarn = (text: string, yarn: string | undefined) =>
    yarn === undefined || yarn === roundYarn ? text : `${text}（${nameOf(yarn)}）`;
  const stitch = ({ st, n, yarn }: StitchOp) => withYarn(`${STITCH_NAMES[st]} ${String(n)}`, yarn);

  const describe = (op: Op): string => {
    if ('repeat' in op) {
      const [only, ...others] = op.ops;
      if (op.repeat === 1) return op.ops.map(describe).join('、');
      if (only !== undefined && others.length === 0 && isShort(only)) {
        return withYarn(`${STITCH_NAMES[only.st]} ×${String(op.repeat)}`, only.yarn);
      }
      return `（${op.ops.map(describe).join('、')}）×${String(op.repeat)}`;
    }
    if ('same' in op) {
      const inside = op.same.map(stitch).join('、');
      return op.same.length === 1 ? `1 目に${inside}` : `1 目に［${inside}］`;
    }
    if ('skip' in op) return `${String(op.skip)} 目とばす`;
    if ('together' in op) {
      return withYarn(`${STITCH_NAMES[op.st]} ${String(op.together)} 目一度`, op.yarn);
    }
    return isShort(op) ? withYarn(`${STITCH_NAMES[op.st]} 1`, op.yarn) : stitch(op);
  };
  return ops.map(describe).join('、');
};

const isShort = (op: Op): op is Extract<Op, { st: 'inc' } | { st: 'dec' }> =>
  'st' in op && (op.st === 'inc' || op.st === 'dec');

const countOf = (same: readonly { n: number }[]) => same.reduce((sum, { n }) => sum + n, 0);

const marksOf = (ops: readonly Op[]): Mark[] =>
  ops.flatMap((op) => {
    if ('repeat' in op) return marksOf(op.ops);
    if ('same' in op) {
      const isIncrease = op.same.every(({ st }) => st === 'sc') && countOf(op.same) > 1;
      return isIncrease ? ['inc'] : op.same.map(({ st }) => st);
    }
    if ('skip' in op) return [];
    return 'together' in op && op.st === 'sc' ? 'dec' : op.st;
  });
const markOf = (ops: readonly Op[]): Mark => {
  const marks = marksOf(ops);
  const special = marks.find((mark) => mark === 'inc' || mark === 'dec');
  return special ?? marks.find((mark) => mark !== 'ch') ?? 'ch';
};

const startText = ({ start, mode }: Part) => {
  if (start.type === 'ring') return 'わの中に';
  if (start.type === 'chain-ring') return `鎖 ${String(start.count)} 目を輪にして、その中に`;
  return `鎖 ${String(start.count)} 目の作り目${mode === 'flat' ? '' : 'の両側'}に、`;
};

/** 段ごとの目数・編み方・色替え。ない部品なら null */
export const describePart = (pattern: Pattern, partId: string): DescribedRound[] | null => {
  const part = findPart(pattern, partId);
  const expanded = expandPart(pattern, partId);
  if (part === undefined || expanded === null) return null;
  const names = new Map(pattern.yarns.map(({ id, name }) => [id, name]));
  const nameOf = (yarn: string) => names.get(yarn) ?? yarn;

  let previous = startPlaces(part);
  let lastYarn: string | null = null;
  return part.rounds.map(({ yarn, ops }, index) => {
    const yarnChanges: YarnChange[] = [];
    let moreYarnChanges = 0;
    expanded.rounds[index]?.stitches.forEach((made, i) => {
      const from = lastYarn;
      lastYarn = made.yarn;
      if (from === null || made.yarn === from) return;
      if (yarnChanges.length >= PATTERN_LIMITS.yarnChanges) {
        moreYarnChanges += 1;
        return;
      }
      const to = nameOf(made.yarn);
      // 糸は、替える目の 1 つ前の目を引き抜くときに持ち替える
      yarnChanges.push({
        at: i === 0 ? 'round' : 'stitch',
        stitch: i + 1,
        from,
        to: made.yarn,
        text:
          i === 0
            ? `この段から「${to}」。前の段の最後の引き抜きで糸を替える`
            : `${String(i + 1)} 目めから「${to}」。${String(i)} 目めの最後の引き抜きで糸を替える`,
      });
    });
    const { makes } = tallyOps(ops);
    const change = previous === null ? null : makes - previous;
    previous = makes;
    return {
      round: index + 1,
      stitches: makes,
      change,
      text: `${index === 0 ? startText(part) : ''}${describeOps(ops, yarn, nameOf)}`,
      mark: markOf(ops),
      yarn,
      yarnChanges,
      moreYarnChanges,
    };
  });
};

export type RoundGroup = DescribedRound & {
  /** この段まで同じ。1 段だけなら `round` と同じ */
  last: number;
};

/** 同じ編み方が続く段を 1 つにまとめる。色替えのある段は、前の段とまとめない */
export const groupRounds = (rounds: readonly DescribedRound[]): RoundGroup[] => {
  const groups: RoundGroup[] = [];
  for (const round of rounds) {
    const group = groups.at(-1);
    const { text, stitches, yarn, yarnChanges } = round;
    if (
      group?.text === text &&
      group.stitches === stitches &&
      group.yarn === yarn &&
      yarnChanges.length === 0
    ) {
      group.last = round.round;
    } else {
      groups.push({ ...round, last: round.round });
    }
  }
  return groups;
};
