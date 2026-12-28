import { countPieces, countPlaced } from './placements.ts';
import type { Op, Pattern } from './schema.ts';

export type Materials = {
  /** `yarns` と同じ順。使わない糸も 0 目で入る */
  yarns: {
    id: string;
    /** 全部の個数を編む目の合計。作り目の鎖と、立ち上がりは入れない */
    stitches: number;
    /** 使う部品と段 (1 から数える)。`stitches` は 1 個分 */
    uses: { part: string; rounds: number[]; stitches: number }[];
  }[];
  /** 部品ごとの編む個数。`parts` と同じ順 */
  parts: { id: string; count: number }[];
  /** 付属品ごとの使う個数。`accessories` と同じ順 */
  accessories: { id: string; count: number }[];
};

/** 糸ごとの、できる目。展開せずに掛け算で数える */
const addYarns = (
  ops: readonly Op[],
  roundYarn: string,
  times: number,
  totals: Map<string, number>,
) => {
  const add = (yarn: string | undefined, count: number) => {
    const id = yarn ?? roundYarn;
    totals.set(id, (totals.get(id) ?? 0) + count * times);
  };
  for (const op of ops) {
    if ('repeat' in op) addYarns(op.ops, roundYarn, times * op.repeat, totals);
    else if ('same' in op) for (const { yarn, n } of op.same) add(yarn, n);
    else if ('skip' in op) continue;
    else if ('n' in op) add(op.yarn, op.n);
    else add(op.yarn, op.st === 'inc' ? 2 : 1);
  }
};

export const summarizeMaterials = (pattern: Pattern): Materials => {
  const pieces = countPieces(pattern.parts);
  const uses = new Map(
    pattern.yarns.map(({ id }) => [id, new Map<string, { rounds: number[]; stitches: number }>()]),
  );
  for (const part of pattern.parts) {
    part.rounds.forEach(({ yarn, ops }, index) => {
      const totals = new Map<string, number>();
      addYarns(ops, yarn, 1, totals);
      for (const [id, stitches] of totals) {
        const byPart = uses.get(id);
        const use = byPart?.get(part.id) ?? { rounds: [], stitches: 0 };
        use.rounds.push(index + 1);
        use.stitches += stitches;
        byPart?.set(part.id, use);
      }
    });
  }
  return {
    yarns: pattern.yarns.map(({ id }) => {
      const list = [...(uses.get(id) ?? [])].map(([part, use]) => ({ part, ...use }));
      return {
        id,
        stitches: list.reduce((sum, use) => sum + use.stitches * (pieces.get(use.part) ?? 0), 0),
        uses: list,
      };
    }),
    parts: pattern.parts.map(({ id }) => ({ id, count: pieces.get(id) ?? 0 })),
    accessories: pattern.accessories.map(({ id, placements }) => ({
      id,
      count: countPlaced(placements, pieces),
    })),
  };
};
