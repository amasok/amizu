import { PATTERN_LIMITS } from './limits.ts';

export type IssueCode =
  /** JSON にできない値 */
  | 'not_json'
  | 'too_large'
  | 'too_deep'
  /** 欄の型・範囲・書き方が違う、欄が足りない */
  | 'invalid_shape'
  | 'unknown_key'
  | 'duplicate_id'
  | 'unknown_yarn'
  | 'unknown_part'
  | 'unknown_round'
  | 'placement_cycle'
  | 'too_many_pieces'
  /** 使う目の合計が、前の段の目数と違う */
  | 'stitch_mismatch'
  | 'too_many_stitches'
  /** できる目がない段 */
  | 'empty_round'
  /** わに編み入れる 1 段目に書けない操作 */
  | 'not_in_ring'
  /** 鎖編みしかない `same` */
  | 'empty_same';

export type PatternIssue = {
  code: IssueCode;
  /** 日本語の文。入力にある名前やメモは入れない */
  message: string;
  /** 直す所。例 `['parts', 0, 'rounds', 2, 'ops']` */
  path: (string | number)[];
  /** 部品の ID。ID が読めないときは null (`path` に番号がある) */
  part: string | null;
  /** 段。1 から数える */
  round: number | null;
  expected: string | number | null;
  actual: string | number | null;
};

type Found = Pick<PatternIssue, 'code' | 'message' | 'path'> &
  Partial<Pick<PatternIssue, 'part' | 'round' | 'expected' | 'actual'>>;

/** 上限までためる。超えた分は数えずに捨てる */
export const collectIssues = () => {
  const issues: PatternIssue[] = [];
  let truncated = false;
  const add = ({ message, part = null, round = null, ...found }: Found) => {
    if (issues.length >= PATTERN_LIMITS.issues) {
      truncated = true;
      return;
    }
    const where = [
      ...(part === null ? [] : [`部品 ${part} `]),
      ...(round === null ? [] : [`${String(round)} 段目`]),
    ]
      .join('の ')
      .trimEnd();
    issues.push({
      expected: null,
      actual: null,
      ...found,
      part,
      round,
      message: where === '' ? message : `${where}: ${message}`,
    });
  };
  return {
    add,
    /** もう 1 つでも見つかれば、続きがあると知らせて終わってよい */
    full: () => truncated,
    result: () => ({ issues, truncated }),
  };
};
export type Collector = ReturnType<typeof collectIssues>;
