import type { Op, Part, Pattern, StitchKind } from './schema.ts';

export type ExpandedStitch = {
  st: StitchKind;
  /** 糸の ID */
  yarn: string;
  /**
   * 編み入れる目。前の段の `stitches` の番号 (0 から)。1 段目は `start.places` の番号。
   * 鎖編みと、わ (か、輪にした鎖) に編み入れる目は空。2 つ以上なら、まとめて 1 目にする (減らし目)。
   * 続く目と同じ番号なら、1 つの目に編み入れる (増し目)
   */
  into: number[];
};
export type ExpandedRound = {
  /** 1 から数える */
  round: number;
  /** 奇数段と逆の向きに編む (往復編みの偶数段)。`into` は、向きを直した後の番号 */
  reversed: boolean;
  /** 編む順 */
  stitches: ExpandedStitch[];
};
export type ExpandedPart = {
  part: string;
  mode: Part['mode'];
  start:
    | { type: 'ring' }
    /** 鎖を輪にしたもの。目は輪の中に編み入れるので、拾う場所はない */
    | { type: 'chain-ring'; count: number }
    /** `places` は拾う場所ごとの鎖の番号 (0 から、編んだ順)。輪に編むときは、両側を回るので 2 回ずつ出る */
    | { type: 'chain'; count: number; places: number[] };
  rounds: ExpandedRound[];
};

export const findPart = (pattern: Pattern, partId: string): Part | undefined =>
  pattern.parts.find(({ id }) => id === partId);

/** 繰り返しをほどいて、1 目ずつにする。`take` は、前の段から次の `count` 目を取る */
const expandOps = (
  ops: readonly Op[],
  roundYarn: string,
  take: (count: number) => number[],
  out: ExpandedStitch[],
) => {
  for (const op of ops) {
    if ('repeat' in op) {
      for (let i = 0; i < op.repeat; i += 1) expandOps(op.ops, roundYarn, take, out);
    } else if ('same' in op) {
      const into = take(1);
      for (const { st, n, yarn = roundYarn } of op.same) {
        for (let i = 0; i < n; i += 1) out.push({ st, yarn, into: st === 'ch' ? [] : [...into] });
      }
    } else if ('skip' in op) {
      take(op.skip);
    } else {
      const yarn = op.yarn ?? roundYarn;
      if ('together' in op) {
        out.push({ st: op.st, yarn, into: take(op.together) });
      } else if (op.st === 'inc') {
        const into = take(1);
        out.push({ st: 'sc', yarn, into }, { st: 'sc', yarn, into: [...into] });
      } else if (op.st === 'dec') {
        out.push({ st: 'sc', yarn, into: take(2) });
      } else {
        for (let i = 0; i < op.n; i += 1) {
          out.push({ st: op.st, yarn, into: op.st === 'ch' ? [] : take(1) });
        }
      }
    }
  }
};

const expandStart = ({ start, mode }: Part): ExpandedPart['start'] => {
  if (start.type !== 'chain') return { ...start };
  const { count } = start;
  const chain = Array.from({ length: count }, (_, i) => i);
  // 輪に編むときは、最後の鎖から最初の鎖へ進み、反対側を通って戻る
  const places = mode === 'flat' ? chain : [...chain.toReversed(), ...chain];
  return { type: 'chain', count, places };
};

/**
 * 1 目ずつに展開する。ない部品なら null。
 * 編み図の全部を一度に展開すると数百万目になりうるので、部品ごとに呼ぶ
 */
export const expandPart = (pattern: Pattern, partId: string): ExpandedPart | null => {
  const part = findPart(pattern, partId);
  if (part === undefined) return null;
  const start = expandStart(part);
  const flat = part.mode === 'flat';
  let previous = start.type === 'chain' ? start.places.length : null;
  const rounds = part.rounds.map(({ yarn, ops }, index): ExpandedRound => {
    const available = previous;
    let next = 0;
    const take = (count: number) => {
      if (available === null) return [];
      const from = next;
      next += count;
      return Array.from({ length: count }, (_, i) => (flat ? available - 1 - from - i : from + i));
    };
    const stitches: ExpandedStitch[] = [];
    expandOps(ops, yarn, take, stitches);
    previous = stitches.length;
    return { round: index + 1, reversed: flat && index % 2 === 1, stitches };
  });
  return { part: part.id, mode: part.mode, start, rounds };
};
