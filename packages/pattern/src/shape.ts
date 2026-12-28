import type { z } from 'zod';
import type { Collector } from './issues.ts';
import { PATTERN_LIMITS } from './limits.ts';
import { STITCHES } from './schema.ts';

type Issue = z.core.$ZodIssue;
export type Path = (string | number)[];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const at = (root: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (value, key) => (isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined),
    root,
  );

const TYPES: Record<string, string> = {
  string: '文字列',
  number: '数',
  int: '整数',
  boolean: '真偽値',
  array: '配列',
  object: 'オブジェクト',
  null: 'null',
};
const typeName = (value: unknown) => {
  if (value === undefined) return 'なし';
  if (value === null) return 'null';
  return TYPES[Array.isArray(value) ? 'array' : typeof value] ?? '不明';
};

/** 数はそのまま、ほかは種類だけを返す。入力の文字列をエラーに混ぜないため */
const numberOrType = (value: unknown) => (typeof value === 'number' ? value : typeName(value));

const UNITS: Record<string, string> = { string: ' 文字', array: ' 個' };

/** 書き方の決まりがある欄。欄の名前で、求める形を伝える */
const FORMATS: Record<string, string> = {
  id: '英数字で始まり、英数字・_・- だけの ID',
  yarn: '英数字で始まり、英数字・_・- だけの ID',
  to: '英数字で始まり、英数字・_・- だけの ID',
  color: '#8a5a3c の形の色',
  url: 'https:// で始まり、ユーザー名やパスワードを含まない URL',
  name: '目に見える文字のある 1 行の文字列',
  note: '改行や制御文字のない 1 行の文字列',
};

const OP_KEYS = ['same', 'together', 'skip', 'st'] as const;
/** `flatOpSchema` の union に並べた順。`st` は inc / dec と分ける */
const OP_BRANCH = { st: 0, short: 1, same: 2, together: 3, skip: 4 } as const;

const isShortOp = (value: unknown): value is { st: 'inc' | 'dec' } =>
  isRecord(value) && (value['st'] === 'inc' || value['st'] === 'dec');

/** union のうち、書こうとした形に合う枝のエラーを選ぶ。どれでもないときは null */
const chooseBranch = (errors: Issue[][], value: unknown): Issue[] | null => {
  if (!isRecord(value)) return null;
  if (Object.hasOwn(value, 'repeat')) return null;
  const key = OP_KEYS.find((name) => Object.hasOwn(value, name));
  if (key === undefined) return null;
  return errors[OP_BRANCH[key === 'st' && isShortOp(value) ? 'short' : key]] ?? null;
};

/** 入力にあるキーの名前は、読める ASCII のときだけ返す */
const safeKey = (key: string) => (/^[\w-]{1,40}$/.test(key) ? key : '(読めない名前)');

/** zod のエラーを、部品と段の分かる日本語にして足す。`base` は、`root` の中で zod に渡した所 */
export const addShapeIssues = (
  { add, full }: Collector,
  root: unknown,
  base: Path,
  issues: readonly Issue[],
) => {
  const convert = (issue: Issue, base: Path) => {
    const path = [...base, ...issue.path.map((key) => (typeof key === 'symbol' ? '' : key))];
    const value = at(root, path);
    const report = (
      message: string,
      expected: string | number | null,
      actual: string | number | null,
      code: 'invalid_shape' | 'unknown_key' = 'invalid_shape',
    ) => {
      const id = path[0] === 'parts' ? at(root, [...path.slice(0, 2), 'id']) : null;
      const part = typeof id === 'string' && /^[A-Za-z0-9][\w-]{0,31}$/.test(id) ? id : null;
      const inRound = path[0] === 'parts' && path[2] === 'rounds' && typeof path[3] === 'number';
      add({
        code,
        message: `${path.join('.') || '編み図'} ${message}`,
        path,
        part,
        round: inRound ? Number(path[3]) + 1 : null,
        expected,
        actual,
      });
    };

    const last = path.at(-1);
    const isOp = typeof last === 'number' && path.at(-2) === 'ops';

    switch (issue.code) {
      case 'invalid_union': {
        if (!isOp) {
          const expected = 'ring / chain-ring / chain';
          report(`の type は次のどれかです: ${expected}`, expected, typeName(value));
          return;
        }
        const chosen = chooseBranch(issue.errors, value);
        if (chosen !== null) {
          for (const inner of chosen) convert(inner, path);
        } else if (isRecord(value) && Object.hasOwn(value, 'repeat')) {
          const max = PATTERN_LIMITS.repeatDepth;
          report(
            `の repeat は入れ子が深すぎます (${String(max)} 段まで)`,
            max,
            path.filter((key) => key === 'ops').length,
          );
        } else {
          const expected = 'st / same / together / skip / repeat のどれかを持つオブジェクト';
          report(`には、${expected}が必要です`, expected, typeName(value));
        }
        return;
      }
      case 'unrecognized_keys':
        for (const key of issue.keys) {
          if (full()) return;
          const hint =
            key === 'n' && isShortOp(value)
              ? `。${value.st} をくり返すときは { "repeat": 6, "ops": [{ "st": "${value.st}" }] } と書きます`
              : '';
          report(
            `に、知らないキー ${safeKey(key)} があります${hint}`,
            null,
            safeKey(key),
            'unknown_key',
          );
        }
        return;
      case 'invalid_type': {
        const expected = TYPES[issue.expected] ?? issue.expected;
        const message =
          value === undefined ? `がありません (${expected})` : `は${expected}で書きます`;
        report(message, expected, numberOrType(value));
        return;
      }
      case 'invalid_value': {
        const inOps = last === 'st' && typeof path.at(-2) === 'number' && path.at(-3) === 'ops';
        const together = isRecord(at(root, path.slice(0, -1)))
          ? at(root, [...path.slice(0, -1), 'together'])
          : undefined;
        const values = inOps && together === undefined ? [...STITCHES, 'inc', 'dec'] : issue.values;
        const expected = values.map(String).join(' / ');
        report(`は次のどれかです: ${expected}`, expected, numberOrType(value));
        return;
      }
      case 'too_small':
      case 'too_big': {
        const small = issue.code === 'too_small';
        const limit = Number(small ? issue.minimum : issue.maximum);
        const size =
          typeof value === 'string' || Array.isArray(value)
            ? value.length
            : typeof value === 'number'
              ? value
              : null;
        const unit = UNITS[issue.origin] ?? ' ';
        report(`は ${String(limit)}${unit}${small ? '以上' : '以下'}です`, limit, size);
        return;
      }
      default: {
        const expected = FORMATS[String(last)] ?? '決まった書き方';
        report(`は、${expected}で書きます`, expected, typeName(value));
      }
    }
  };
  for (const issue of issues) {
    if (full()) return;
    convert(issue, base);
  }
};
