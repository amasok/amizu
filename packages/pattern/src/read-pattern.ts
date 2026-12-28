import type { z } from 'zod';
import type { Collector } from './issues.ts';
import { PATTERN_LIMITS as LIMITS } from './limits.ts';
import { readOp, roundReader } from './read-round.ts';
import {
  accessoryShell,
  flatOpSchema,
  partShell,
  patternShell,
  partPlacementSchema,
  type PatternData,
  placementSchema,
  repeatShell,
  roundShell,
  yarnSchema,
} from './schema.ts';
import { addShapeIssues, isRecord, type Path } from './shape.ts';

/**
 * 形を確かめて、省いた欄を埋める。受け付ける形は `patternSchema` と同じ。
 * 全部を 1 度に zod へ渡すと、壊れた編み図のエラーを何千も作って時間がかかる。
 * そのため、外側・部品・段の順に小さく分けて渡し、エラーが上限を超えたらやめる
 */
export const readPattern = (collector: Collector, root: unknown): PatternData | null => {
  const { full } = collector;
  const readRound = roundReader();

  const check = <T>(schema: z.ZodType<T>, value: unknown, path: Path): T | null => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    addShapeIssues(collector, root, path, parsed.error.issues);
    return null;
  };
  /** 1 つでも読めなければ null。読めないものがあっても、エラーが上限を超えるまで続ける */
  const each = <T>(
    values: readonly unknown[],
    path: Path,
    read: (value: unknown, path: Path) => T | null,
  ): T[] | null => {
    const list: T[] = [];
    for (const [index, value] of values.entries()) {
      if (full()) return null;
      const one = read(value, [...path, index]);
      if (one !== null) list.push(one);
    }
    return list.length === values.length ? list : null;
  };
  /** 外側が読めなくても、中の配列のエラーを続けて返せるように取り出す */
  const listIn = (value: unknown, key: string, max: number): unknown[] => {
    const found = isRecord(value) ? value[key] : undefined;
    return Array.isArray(found) ? found.slice(0, max) : [];
  };

  const explainOps = (ops: readonly unknown[], path: Path, depth: number) => {
    each(ops, path, (op, at): null => {
      if (readOp(op, depth) !== null) return null;
      if (depth > 0 && isRecord(op) && Object.hasOwn(op, 'repeat')) {
        check(repeatShell, op, at);
        explainOps(listIn(op, 'ops', LIMITS.ops), [...at, 'ops'], depth - 1);
      } else {
        const same = listIn(op, 'same', LIMITS.same + 1);
        check(flatOpSchema, same.length > LIMITS.same && isRecord(op) ? { ...op, same } : op, at);
      }
      return null;
    });
  };
  const round = (value: unknown, path: Path) => {
    const read = readRound(value);
    if (read !== null) return read;
    check(roundShell, value, path);
    explainOps(listIn(value, 'ops', LIMITS.ops), [...path, 'ops'], LIMITS.repeatDepth);
    return null;
  };

  const placementsOf = <T>(schema: z.ZodType<T>, value: unknown, path: Path) =>
    each(listIn(value, 'placements', LIMITS.placements), [...path, 'placements'], (placement, at) =>
      check(schema, placement, at),
    );

  const part = (value: unknown, path: Path) => {
    const shell = check(partShell, value, path);
    const rounds = each(listIn(value, 'rounds', LIMITS.rounds), [...path, 'rounds'], round);
    const placements = placementsOf(partPlacementSchema, value, path);
    return shell && rounds && placements && { ...shell, rounds, placements };
  };
  const accessory = (value: unknown, path: Path) => {
    const shell = check(accessoryShell, value, path);
    const placements = placementsOf(placementSchema, value, path);
    return shell && placements && { ...shell, placements };
  };

  const shell = check(patternShell, root, []);
  const yarns = each(listIn(root, 'yarns', LIMITS.yarns), ['yarns'], (value, path) =>
    check(yarnSchema, value, path),
  );
  const parts = each(listIn(root, 'parts', LIMITS.parts), ['parts'], part);
  const accessories = each(
    listIn(root, 'accessories', LIMITS.accessories),
    ['accessories'],
    accessory,
  );
  return shell && yarns && parts && accessories && { ...shell, yarns, parts, accessories };
};
