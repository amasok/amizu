import { startPlaces, tallyOps } from './count.ts';
import { collectIssues, type Collector, type PatternIssue } from './issues.ts';
import { PATTERN_LIMITS as LIMITS } from './limits.ts';
import { countPieces, countPlaced, findCycles } from './placements.ts';
import { readPattern } from './read-pattern.ts';
import { type Op, type Part, type Pattern, type PatternData, type Placement } from './schema.ts';

export type ParseResult =
  | { ok: true; pattern: Pattern }
  /** `truncated` は、上限を超えて返さなかったエラーがあるとき true */
  | { ok: false; issues: PatternIssue[]; truncated: boolean };

/** JSON の入れ子。正しい編み図はこれより浅い */
const MAX_DEPTH = 32;

/** `JSON.stringify` の結果を測る。サロゲートの片割れは `\ud800` の形に直っているので、必ず 2 つで 1 文字 (4 バイト) */
const utf8Length = (json: string) => {
  let bytes = json.length;
  for (let i = 0; i < json.length; i += 1) {
    const code = json.charCodeAt(i);
    if (code < 0x80) continue;
    bytes += code < 0x800 || (code >= 0xd800 && code < 0xe000) ? 1 : 2;
  }
  return bytes;
};

/** JSON にしても安全かを、再帰せずに確かめる。同じ値を何度も指す入力と輪も、大きさか深さで止まる */
const scan = (root: unknown, limit: number): 'not_json' | 'too_large' | 'too_deep' | null => {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }];
  let size = 0;
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { value, depth } = item;
    size += typeof value === 'string' ? value.length : 1;
    if (depth > MAX_DEPTH) return 'too_deep';
    if (typeof value === 'object' && value !== null) {
      const proto: unknown = Object.getPrototypeOf(value);
      if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return 'not_json';
      if (Array.isArray(value) && value.length > limit) return 'too_large';
      for (const [key, child] of Object.entries(value)) {
        if (!Array.isArray(value)) size += key.length;
        stack.push({ value: child, depth: depth + 1 });
      }
    } else if (['bigint', 'function', 'symbol'].includes(typeof value)) {
      return 'not_json';
    }
    if (size > limit) return 'too_large';
  }
  return null;
};

const MESSAGES = {
  not_json: () => '編み図は JSON の値で渡します',
  too_large: (limit: number) => `編み図が大きすぎます (JSON で ${String(limit)} バイトまで)`,
  too_deep: () => '編み図の入れ子が深すぎます',
} as const;

/**
 * 編み図を確かめる。形のエラーがあれば形だけを、なければ目数と参照のエラーをまとめて返す。
 * どんな値を渡しても例外を投げない。返す `pattern` は、省いた欄を埋めた写し。
 * `bytes` で、大きさの上限をさらに小さくできる
 */
export const parsePattern = (
  input: unknown,
  { bytes: limit = LIMITS.bytes }: { bytes?: number } = {},
): ParseResult => {
  const collector = collectIssues();
  const { add, result } = collector;
  const failed = (): ParseResult => ({ ok: false, ...result() });
  const reject = (code: keyof typeof MESSAGES, actual: number | null = null) => {
    const expected = { not_json: null, too_large: limit, too_deep: MAX_DEPTH }[code];
    add({ code, message: MESSAGES[code](limit), path: [], expected, actual });
    return failed();
  };

  let value: unknown;
  try {
    const problem = scan(input, limit);
    if (problem !== null) return reject(problem);
    const text = JSON.stringify(input);
    const bytes = utf8Length(text);
    if (bytes > limit) return reject('too_large', bytes);
    value = JSON.parse(text);
  } catch {
    return reject('not_json');
  }

  const data = readPattern(collector, value);
  if (data === null) return failed();
  // 省いた欄を埋めると大きくなる。保存した編み図を読み直しても通るように、もう一度測る
  const bytes = utf8Length(JSON.stringify(data));
  if (bytes > limit) return reject('too_large', bytes);

  checkIds(add, data);
  data.parts.forEach((part, index) => {
    checkRounds(add, data, part, index);
  });
  checkPlacements(add, data);
  return result().issues.length > 0 ? failed() : { ok: true, pattern: data as Pattern };
};

const checkIds = (add: Collector['add'], data: PatternData) => {
  for (const [key, label] of [
    ['yarns', '糸'],
    ['parts', '部品'],
    ['accessories', '付属品'],
  ] as const) {
    const seen = new Set<string>();
    data[key].forEach(({ id }, index) => {
      if (seen.has(id)) {
        add({
          code: 'duplicate_id',
          message: `${label}の ID ${id} が重なっています`,
          path: [key, index, 'id'],
          part: key === 'parts' ? id : null,
          actual: id,
        });
      }
      seen.add(id);
    });
  }
};

const checkRounds = (add: Collector['add'], data: PatternData, part: Part, index: number) => {
  const yarns = new Set(data.yarns.map(({ id }) => id));
  const missing = new Set<string>();
  let previous = startPlaces(part);
  part.rounds.forEach((round, at) => {
    const base = ['parts', index, 'rounds', at];
    const where = { part: part.id, round: at + 1 };
    const inRing = at === 0 && part.start.type !== 'chain';

    const checkYarn = (yarn: string | undefined, path: (string | number)[]) => {
      if (yarn === undefined || yarns.has(yarn) || missing.has(yarn)) return;
      // 同じ糸のエラーで上限を使い切らないように、部品ごとに初めの 1 か所だけを返す
      missing.add(yarn);
      add({
        code: 'unknown_yarn',
        message: `糸 ${yarn} は yarns にありません`,
        path: [...path, 'yarn'],
        ...where,
        expected: [...yarns].join(' / '),
        actual: yarn,
      });
    };
    const checkOps = (ops: readonly Op[], opsPath: (string | number)[]) => {
      ops.forEach((op, i) => {
        const path = [...opsPath, i];
        if ('repeat' in op) {
          checkOps(op.ops, [...path, 'ops']);
          return;
        }
        if ('same' in op) {
          op.same.forEach(({ yarn }, j) => {
            checkYarn(yarn, [...path, 'same', j]);
          });
          if (op.same.every(({ st }) => st === 'ch')) {
            add({
              code: 'empty_same',
              message: 'same には、鎖編みでない目が 1 つは要ります',
              path: [...path, 'same'],
              ...where,
            });
          }
        } else if (!('skip' in op)) {
          checkYarn(op.yarn, path);
        }
        if (inRing && !('n' in op)) {
          add({
            code: 'not_in_ring',
            message:
              'わに編み入れる 1 段目には、st と n (sc・dc など) と repeat だけを書けます。増し目・減らし目・same・together・skip は 2 段目からです',
            path,
            ...where,
          });
        }
      });
    };

    checkYarn(round.yarn, base);
    const opsPath = [...base, 'ops'];
    checkOps(round.ops, opsPath);

    const { uses, makes } = tallyOps(round.ops);
    if (previous !== null && uses !== previous) {
      const source =
        at > 0
          ? '前の段の目数'
          : part.mode === 'flat'
            ? '作り目の鎖の数'
            : '作り目の鎖の両側から拾う数 (鎖の数の 2 倍)';
      add({
        code: 'stitch_mismatch',
        message: `使う目の合計が、${source}と違います (期待 ${String(previous)}、実際 ${String(uses)})`,
        path: opsPath,
        ...where,
        expected: previous,
        actual: uses,
      });
    }
    if (makes > LIMITS.stitches) {
      add({
        code: 'too_many_stitches',
        message: `1 段の目が多すぎます (${String(LIMITS.stitches)} 目まで、実際 ${String(makes)})`,
        path: opsPath,
        ...where,
        expected: LIMITS.stitches,
        actual: makes,
      });
    }
    if (makes === 0 || (inRing && uses === 0)) {
      add({
        code: 'empty_round',
        message: inRing ? 'わに編み入れる目がありません' : 'できる目がありません',
        path: opsPath,
        ...where,
        expected: 1,
        actual: 0,
      });
    }
    // 間違いのある段の次からも、書かれたとおりの目数で続けて確かめる
    previous = makes;
  });
};

const checkPlacements = (add: Collector['add'], data: PatternData) => {
  // ID が重なっているときは、先に書いた部品を指すものとして確かめる
  const parts = data.parts.filter(
    ({ id }, index) => data.parts.findIndex((part) => part.id === id) === index,
  );
  const rounds = new Map(parts.map((part) => [part.id, part.rounds.length]));

  const check = (
    placements: readonly Placement[],
    base: (string | number)[],
    part: string | null,
  ) => {
    placements.forEach(({ to, round }, index) => {
      const path = [...base, 'placements', index];
      const count = rounds.get(to);
      if (count === undefined) {
        add({
          code: 'unknown_part',
          message: `付ける相手の部品 ${to} は parts にありません`,
          path: [...path, 'to'],
          part,
          expected: [...rounds.keys()].join(' / '),
          actual: to,
        });
      } else if (round > count) {
        add({
          code: 'unknown_round',
          message: `付ける相手の部品 ${to} は ${String(count)} 段までで、${String(round)} 段目はありません`,
          path: [...path, 'round'],
          part,
          expected: count,
          actual: round,
        });
      }
    });
  };
  data.parts.forEach(({ id, placements }, index) => {
    check(placements, ['parts', index], id);
  });
  data.accessories.forEach(({ placements }, index) => {
    check(placements, ['accessories', index], null);
  });

  const cycles = findCycles(parts);
  for (const cycle of cycles) {
    const first = cycle[0] ?? '';
    add({
      code: 'placement_cycle',
      message: `付ける相手をたどると元の部品に戻ります (${[...cycle, first].join(' → ')})`,
      path: ['parts', data.parts.findIndex(({ id }) => id === first), 'placements'],
      part: first,
      actual: [...cycle, first].join(' → '),
    });
  }
  const resolved = [...data.parts, ...data.accessories].every(({ placements }) =>
    placements.every(({ to }) => rounds.has(to)),
  );
  if (!resolved || cycles.length > 0) return;

  const pieces = countPieces(parts);
  const checkCount = (count: number, path: (string | number)[], part: string | null) => {
    if (count <= LIMITS.pieces) return;
    add({
      code: 'too_many_pieces',
      message: `相手の個数を掛けた数が多すぎます (${String(LIMITS.pieces)} 個まで)`,
      path: [...path, 'placements'],
      part,
      expected: LIMITS.pieces,
      actual: count,
    });
  };
  parts.forEach(({ id }) => {
    const index = data.parts.findIndex((part) => part.id === id);
    checkCount(pieces.get(id) ?? 0, ['parts', index], id);
  });
  data.accessories.forEach(({ placements }, index) => {
    checkCount(countPlaced(placements, pieces), ['accessories', index], null);
  });
};
