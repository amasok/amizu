import { VERSION_LIMITS } from '@amizu/contract';
import { idSchema, PATTERN_LIMITS } from '@amizu/pattern';
import { z } from 'zod';
import { STRICT } from './results.ts';

/** 中身は、変更を全部当てた後に `parsePattern` が確かめる。ここで確かめると、直す所の分からないエラーになる */
const fields = z.record(z.string(), z.unknown());
const id = idSchema.describe('ID');
const part = idSchema.describe('部品の ID');
const round = z.int().min(1).max(PATTERN_LIMITS.rounds);
const rounds = z
  .array(fields)
  .min(1)
  .max(PATTERN_LIMITS.rounds)
  .describe('段の並び。1 段は { "yarn", "ops" }');
const from = round.describe('初めの段。1 から数える');
const to = round.describe('終わりの段。この段も含む');

/** `edit_pattern` の変更。1 つの `action` に 1 つの形だけを決めて、書き間違いを減らす */
export const changeSchema = z.discriminatedUnion('action', [
  z
    .strictObject({ action: z.literal('set_pattern'), pattern: fields }, STRICT)
    .describe('編み図の全体を置き換える。初めての版はこれで書く。changes の先頭にだけ書ける'),
  z
    .strictObject(
      {
        action: z.literal('restore_version'),
        version: z.int().min(1).max(VERSION_LIMITS.perWork).describe('前の版の番号'),
      },
      STRICT,
    )
    .describe('前の版の内容に戻す。続けて直せる。changes の先頭にだけ書ける'),
  z
    .strictObject({ action: z.literal('set_gauge'), gauge: fields }, STRICT)
    .describe('ゲージ { "stitchMm", "roundMm" } を置き換える'),
  z
    .strictObject(
      {
        action: z.enum(['add_yarn', 'add_part', 'add_accessory']),
        value: fields.describe('足すもの。id も入れる'),
      },
      STRICT,
    )
    .describe('糸・部品・付属品を 1 つ足す。同じ ID があれば断る'),
  z
    .strictObject(
      {
        action: z.enum(['replace_yarn', 'replace_part', 'replace_accessory']),
        value: fields.describe('置き換えた後の全部の欄。id で相手を選ぶ'),
      },
      STRICT,
    )
    .describe('同じ ID の糸・部品・付属品を、丸ごと置き換える'),
  z
    .strictObject(
      { action: z.enum(['remove_yarn', 'remove_part', 'remove_accessory']), id },
      STRICT,
    )
    .describe('糸・部品・付属品を 1 つ消す'),
  z
    .strictObject(
      {
        action: z.literal('update_part'),
        part,
        set: fields.describe('変える欄だけ。name・start・mode・stuffing・top・placements'),
      },
      STRICT,
    )
    .describe('部品の、段のほかの欄を変える'),
  z
    .strictObject({ action: z.literal('replace_rounds'), part, from, to, rounds }, STRICT)
    .describe('from〜to 段目を rounds に置き換える。段の数が変わってもよい'),
  z
    .strictObject(
      {
        action: z.literal('insert_rounds'),
        part,
        after: z.int().min(0).max(PATTERN_LIMITS.rounds).describe('この段の後に入れる。0 なら先頭'),
        rounds,
      },
      STRICT,
    )
    .describe('段を差し込む'),
  z
    .strictObject({ action: z.literal('remove_rounds'), part, from, to }, STRICT)
    .describe('from〜to 段目を消す'),
]);
export type Change = z.output<typeof changeSchema>;
/** 1 回に書ける変更 */
export const MAX_CHANGES = 50;

type Fields = Record<string, unknown>;
type Key = 'yarns' | 'parts' | 'accessories';
const LABELS: Record<Key, string> = { yarns: '糸', parts: '部品', accessories: '付属品' };
const KEYS = { yarn: 'yarns', part: 'parts', accessory: 'accessories' } as const;

export type Applied =
  | { ok: true; pattern: unknown }
  /** `change` は、当てられなかった変更の番号 (0 から) */
  | { ok: false; change: number; message: string };

/** 当てられない変更。文には、確かめた ID と番号だけを入れる */
class Unusable extends Error {}

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const idOf = (value: unknown) => (isFields(value) ? value['id'] : undefined);

/** 付属品の `kind` の、よくある書き間違い。商品の呼び名から書かれる */
const KIND_ALIASES = new Map<unknown, string>([['safety-nose', 'nose']]);
const withKnownKind = (accessory: unknown) => {
  const kind = isFields(accessory) ? KIND_ALIASES.get(accessory['kind']) : undefined;
  return isFields(accessory) && kind !== undefined ? { ...accessory, kind } : accessory;
};
/** 決まった名前に直す。形の間違いは、後で `parsePattern` が断る */
const withKnownKinds = (pattern: unknown) =>
  isFields(pattern) && Array.isArray(pattern['accessories'])
    ? { ...pattern, accessories: pattern['accessories'].map(withKnownKind) }
    : pattern;

/**
 * 変更を上から順に当てる。`before` は書き換えない。`restored` は、`restore_version` で戻す版の編み図。
 * 段の番号は、前の変更を当てた後の番号。1 つでも当てられなければ、そこでやめる
 */
export function applyChanges(
  before: unknown,
  changes: readonly Change[],
  restored: unknown = null,
): Applied {
  let pattern = before;
  for (const [index, change] of changes.entries()) {
    try {
      const { action } = change;
      if ((action === 'set_pattern' || action === 'restore_version') && index > 0) {
        throw new Unusable(`${action} は、changes の先頭にだけ書けます`);
      }
      if (action === 'restore_version' && !isFields(restored)) {
        throw new Unusable('その版はありません。いまの版の番号より小さい番号を書いてください');
      }
      pattern = action === 'restore_version' ? restored : apply(pattern, change);
    } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      return { ok: false, change: index, message: error.message };
    }
  }
  return { ok: true, pattern: withKnownKinds(pattern) };
}

function apply(before: unknown, change: Exclude<Change, { action: 'restore_version' }>): unknown {
  if (change.action === 'set_pattern') return change.pattern;
  if (!isFields(before)) {
    throw new Unusable('まだ編み図がありません。先頭に set_pattern を書いてください');
  }
  switch (change.action) {
    case 'set_gauge':
      return { ...before, gauge: change.gauge };
    case 'add_yarn':
    case 'add_part':
    case 'add_accessory': {
      const key = keyOf(change.action);
      const id = readId(change.value);
      const items = itemsOf(before, key);
      if (items.some((item) => idOf(item) === id)) {
        throw new Unusable(
          `${LABELS[key]} ${id} は、もうあります。置き換えるなら replace_ を使ってください`,
        );
      }
      return { ...before, [key]: [...items, change.value] };
    }
    case 'replace_yarn':
    case 'replace_part':
    case 'replace_accessory':
      return replaced(before, keyOf(change.action), readId(change.value), [change.value]);
    case 'remove_yarn':
    case 'remove_part':
    case 'remove_accessory':
      return replaced(before, keyOf(change.action), change.id, []);
    case 'update_part': {
      const wrong = ['id', 'rounds'].find((key) => Object.hasOwn(change.set, key));
      if (wrong !== undefined) {
        throw new Unusable(
          `update_part では ${wrong} を変えられません。段は replace_rounds などで、ID は remove_part と add_part で変えてください`,
        );
      }
      const part = find(before, 'parts', change.part);
      return replaced(before, 'parts', change.part, [{ ...part, ...change.set }]);
    }
    case 'replace_rounds':
      return withRounds(before, change.part, (rounds) => {
        checkRange(change, rounds.length);
        return rounds.toSpliced(change.from - 1, change.to - change.from + 1, ...change.rounds);
      });
    case 'insert_rounds':
      return withRounds(before, change.part, (rounds) => {
        if (change.after > rounds.length) {
          throw new Unusable(
            `部品 ${change.part} は ${String(rounds.length)} 段までです。after は 0〜${String(rounds.length)} で書いてください`,
          );
        }
        return rounds.toSpliced(change.after, 0, ...change.rounds);
      });
    case 'remove_rounds':
      return withRounds(before, change.part, (rounds) => {
        checkRange(change, rounds.length);
        return rounds.toSpliced(change.from - 1, change.to - change.from + 1);
      });
  }
}

const keyOf = (action: `${string}_${keyof typeof KEYS}`): Key =>
  KEYS[action.slice(action.indexOf('_') + 1) as keyof typeof KEYS];

const readId = (value: Fields): string => {
  const { data } = idSchema.safeParse(value['id']);
  if (data === undefined) {
    throw new Unusable('value の id を、英数字で始まる英数字・_・- だけの文字列で書いてください');
  }
  return data;
};

function itemsOf(pattern: Fields, key: Key): unknown[] {
  const items = pattern[key] ?? [];
  if (!Array.isArray(items)) throw new Unusable(`set_pattern の ${key} を配列で書いてください`);
  return items;
}

function find(pattern: Fields, key: Key, id: string): Fields {
  const items = itemsOf(pattern, key);
  const found = items.find((item) => idOf(item) === id);
  if (isFields(found)) return found;
  const known = items.flatMap((item) => idSchema.safeParse(idOf(item)).data ?? []);
  throw new Unusable(
    `${LABELS[key]} ${id} はありません。${known.length > 0 ? `あるのは ${known.join(' / ')} です` : `${LABELS[key]}は 1 つもありません`}`,
  );
}

function replaced(pattern: Fields, key: Key, id: string, by: Fields[]): Fields {
  const found = find(pattern, key, id);
  return {
    ...pattern,
    [key]: itemsOf(pattern, key).flatMap((item) => (item === found ? by : [item])),
  };
}

function withRounds(pattern: Fields, id: string, edit: (rounds: unknown[]) => unknown[]): Fields {
  const part = find(pattern, 'parts', id);
  const { rounds } = part;
  if (!Array.isArray(rounds)) throw new Unusable(`部品 ${id} の rounds を配列で書いてください`);
  return replaced(pattern, 'parts', id, [{ ...part, rounds: edit(rounds) }]);
}

function checkRange({ part, from, to }: { part: string; from: number; to: number }, count: number) {
  if (from <= to && to <= count) return;
  throw new Unusable(
    `部品 ${part} は ${String(count)} 段までです。from と to は、1〜${String(count)} の中で小さい順に書いてください`,
  );
}
