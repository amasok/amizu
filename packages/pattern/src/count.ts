import type { Op, Part } from './schema.ts';

/** 前の段から使う目と、できる目 */
export type Tally = { uses: number; makes: number };

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** 展開せずに掛け算で数える。`repeat` をいくら重ねても、かかる時間は書かれた要素の数だけ */
export const tallyOps = (ops: readonly Op[]): Tally => {
  const tallies = ops.map(tallyOp);
  return { uses: sum(tallies.map((t) => t.uses)), makes: sum(tallies.map((t) => t.makes)) };
};

/** 段ごとの、できる目。展開しないので、大きい部品でも速い */
export const stitchCounts = ({ rounds }: Pick<Part, 'rounds'>): number[] =>
  rounds.map(({ ops }) => tallyOps(ops).makes);

const tallyOp = (op: Op): Tally => {
  if ('repeat' in op) {
    const once = tallyOps(op.ops);
    return { uses: op.repeat * once.uses, makes: op.repeat * once.makes };
  }
  if ('same' in op) return { uses: 1, makes: sum(op.same.map(({ n }) => n)) };
  if ('skip' in op) return { uses: op.skip, makes: 0 };
  if ('together' in op) return { uses: op.together, makes: 1 };
  if (op.st === 'inc') return { uses: 1, makes: 2 };
  if (op.st === 'dec') return { uses: 2, makes: 1 };
  return { uses: op.st === 'ch' ? 0 : op.n, makes: op.n };
};

/**
 * 1 段目が拾う場所の数。わと、鎖を輪にしたものは、いくつでも編み入れられるので null。
 * 往復編みは鎖の片側 (鎖の数)、輪に編むときは鎖の両側 (鎖の数の 2 倍) を拾う
 */
export const startPlaces = ({ start, mode }: Pick<Part, 'start' | 'mode'>): number | null => {
  if (start.type !== 'chain') return null;
  return mode === 'flat' ? start.count : start.count * 2;
};
