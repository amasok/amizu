import { expect, it } from 'vitest';
import { roundReader } from '../src/read-round.ts';
import { roundSchema } from '../src/schema.ts';

/** 種から決まる乱数。落ちたときに同じ入力を作れるようにする */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

it('手で書いた読み手は、zod の形と同じものを受け付け、同じ値を返す', () => {
  const next = random(20_261_228);
  const pick = <T>(values: readonly T[]) => values[Math.floor(next() * values.length)] as T;
  /** ときどき、使えない値を混ぜる */
  const often = (value: unknown) =>
    next() < 0.985
      ? value
      : pick([null, 0, -1, 1.5, '', '1', 'A B', 401, [], {}, true, 'x'.repeat(33)]);
  const count = (max: number) => often(Math.ceil(next() * max));
  const optional = (key: string, value: () => unknown) => (next() < 0.3 ? { [key]: value() } : {});
  const yarn = () => optional('yarn', () => often(pick(['A', 'B-1', 'c_2'])));
  const extra = () =>
    next() < 0.01 ? { [pick(['x', 'n', 'st', 'skip', 'repeat', 'yarn'])]: 1 } : {};
  const stitch = () => ({
    st: often(pick(['ch', 'sl', 'sc', 'hdc', 'dc', 'tr', 'popcorn'])),
    ...optional('n', () => count(400)),
    ...yarn(),
    ...extra(),
  });
  const list = (max: number, make: () => unknown) =>
    Array.from({ length: next() < 0.01 ? 0 : Math.ceil(next() * max) }, make);
  const op = (depth: number): unknown =>
    often(
      pick([
        stitch,
        () => ({ st: pick(['inc', 'dec']), ...yarn(), ...extra() }),
        () => ({ same: often(list(3, stitch)), ...extra() }),
        () => ({ together: count(20), st: often(pick(['sc', 'dc', 'ch'])), ...yarn(), ...extra() }),
        () => ({ skip: count(400), ...extra() }),
        // 上限の 3 段を超える入れ子も作る
        () =>
          depth > 4
            ? stitch()
            : { repeat: count(400), ops: often(list(2, () => op(depth + 1))), ...extra() },
      ])(),
    );

  const seen = { accepted: 0, refused: 0 };
  const read = roundReader();
  for (let i = 0; i < 20_000; i += 1) {
    const round = { yarn: often('A'), ops: often(list(3, () => op(1))), ...extra() };
    const expected = roundSchema.safeParse(round);
    const actual = read(round);
    // 欄の順も同じにする。保存する JSON が変わらないようにするため
    expect(JSON.stringify(actual), JSON.stringify(round)).toBe(
      JSON.stringify(expected.data ?? null),
    );
    seen[expected.success ? 'accepted' : 'refused'] += 1;
  }
  expect(Math.min(seen.accepted, seen.refused)).toBeGreaterThan(2_000);
});

it.each([
  ['21 個の same', { same: Array.from({ length: 21 }, () => ({ st: 'sc' })) }],
  ['401 個の ops', { repeat: 1, ops: Array.from({ length: 401 }, () => ({ st: 'sc' })) }],
  ['__proto__', JSON.parse('{"st":"sc","__proto__":{"n":1}}')],
  ['配列', [{ st: 'sc' }]],
])('%s は読まない', (_name, op: unknown) => {
  const round = { yarn: 'A', ops: [op] };
  expect(roundSchema.safeParse(round).success).toBe(false);
  expect(roundReader()(round)).toBeNull();
});
