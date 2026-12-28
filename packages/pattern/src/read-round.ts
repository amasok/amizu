import { PATTERN_LIMITS as LIMITS } from './limits.ts';
import {
  idSchema,
  JOINABLE,
  type Op,
  type Round,
  type StitchKind,
  type StitchOp,
  STITCHES,
} from './schema.ts';

type Fields = Record<string, unknown>;

const STITCH_SET: ReadonlySet<unknown> = new Set(STITCHES);
const JOINABLE_SET: ReadonlySet<unknown> = new Set(JOINABLE);
const isStitch = (value: unknown): value is StitchKind => STITCH_SET.has(value);
const isJoinable = (value: unknown): value is (typeof JOINABLE)[number] => JOINABLE_SET.has(value);
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown, max: number, min = 1): value is number =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
/** 知らない欄がないか。`known` は、あるはずの欄の数 */
const hasOnly = (fields: Fields, known: number) => Object.keys(fields).length === known;

/** 同じ糸の ID を何度も確かめない */
type YarnCheck = (value: unknown) => value is string;
const yarnCheck = (): YarnCheck => {
  const passed = new Set<unknown>();
  return (value): value is string => {
    if (passed.has(value)) return true;
    const ok = idSchema.safeParse(value).success;
    if (ok) passed.add(value);
    return ok;
  };
};

const readStitch = (value: unknown, isYarn: YarnCheck): StitchOp | null => {
  if (!isFields(value) || !isStitch(value['st'])) return null;
  const { st, n = 1, yarn } = value;
  const known = 1 + Number('n' in value) + Number('yarn' in value);
  if (!hasOnly(value, known) || !isCount(n, LIMITS.stitches)) return null;
  if (yarn === undefined) return { st, n };
  return isYarn(yarn) ? { st, n, yarn } : null;
};

const readList = <T>(
  value: unknown,
  max: number,
  read: (item: unknown) => T | null,
): T[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  const list: T[] = [];
  for (const item of value) {
    const one = read(item);
    if (one === null) return null;
    list.push(one);
  }
  return list;
};

/** 正しい `ops` の要素だけを読む。`depth` は、まだ重ねてよい `repeat` の数 */
export const readOp = (value: unknown, depth: number, isYarn = yarnCheck()): Op | null => {
  if (!isFields(value)) return null;
  if ('repeat' in value) {
    const { repeat, ops } = value;
    if (depth === 0 || !hasOnly(value, 2) || !isCount(repeat, LIMITS.stitches)) return null;
    const inside = readOps(ops, depth - 1, isYarn);
    return inside && { repeat, ops: inside };
  }
  if ('same' in value) {
    const same = readList(value['same'], LIMITS.same, (item) => readStitch(item, isYarn));
    return same && hasOnly(value, 1) ? { same } : null;
  }
  if ('skip' in value) {
    const { skip } = value;
    return hasOnly(value, 1) && isCount(skip, LIMITS.stitches) ? { skip } : null;
  }
  const { together, st, yarn } = value;
  const hasTogether = 'together' in value;
  if (!hasTogether && st !== 'inc' && st !== 'dec') return readStitch(value, isYarn);
  const known = 1 + Number(hasTogether) + Number('yarn' in value);
  if (!hasOnly(value, known)) return null;
  if (yarn !== undefined && !isYarn(yarn)) return null;
  const own = yarn === undefined ? {} : { yarn };
  if (!hasTogether) return st === 'inc' || st === 'dec' ? { st, ...own } : null;
  return isCount(together, LIMITS.together, 2) && isJoinable(st) ? { together, st, ...own } : null;
};

const readOps = (value: unknown, depth: number, isYarn: YarnCheck): Op[] | null =>
  readList(value, LIMITS.ops, (item) => readOp(item, depth, isYarn));

/**
 * 正しい段だけを読む。1 か所でも違えば null を返し、わけは `roundSchema` に聞く。
 * 編み図の大半は `ops` なので、zod を通すと、Workers の Free プランの CPU 時間 (1 回 10 ms) に収まらない。
 * 受け付ける形と返す値は `roundSchema` と同じ (test/read-round.test.ts で比べる)
 */
export const roundReader = () => {
  const isYarn = yarnCheck();
  return (value: unknown): Round | null => {
    if (!isFields(value) || !hasOnly(value, 2)) return null;
    const { yarn, ops } = value;
    if (!isYarn(yarn)) return null;
    const read = readOps(ops, LIMITS.repeatDepth, isYarn);
    return read && { yarn, ops: read };
  };
};
