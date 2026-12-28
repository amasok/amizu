import { describe, expect, it } from 'vitest';
import {
  describePart,
  expandPart,
  parsePattern,
  PATTERN_LIMITS as LIMITS,
  summarizeMaterials,
} from '../src/index.ts';
import { bear, motif, single } from './samples.ts';

const issuesOf = (input: unknown) => {
  const result = parsePattern(input);
  return result.ok ? [] : result.issues;
};
const codes = (input: unknown) => issuesOf(input).map(({ code }) => code);
const ring = (n: number) => [{ st: 'sc' as const, n }];
const [flower] = motif.parts;
const placed = (id: string, ...to: string[]) => ({
  ...flower,
  id,
  placements: to.map((target) => ({ to: target, round: 1, angle: 0 })),
});
const accessory = (fields: object) => ({
  ...bear,
  accessories: [
    {
      id: 'x',
      kind: 'other',
      name: 'x',
      placements: [{ to: 'head', round: 1, angle: 0 }],
      ...fields,
    },
  ],
});
const withOp = (op: unknown) => single({ rounds: [ring(6), [op]] });

describe('通る編み図', () => {
  it('大きさの上限を、もっと小さくできる。日本語と絵文字は UTF-8 で数える', () => {
    const [yarn] = motif.yarns;
    const input = { ...motif, yarns: [{ ...yarn, name: '生成り🧶é' }] };
    const read = parsePattern(input);
    const bytes = encodeURIComponent(JSON.stringify(read.ok && read.pattern)).replace(
      /%../g,
      '-',
    ).length;
    expect(parsePattern(input, { bytes }).ok).toBe(true);
    expect(parsePattern(input, { bytes: bytes - 1 })).toMatchObject({
      ok: false,
      issues: [{ code: 'too_large', expected: bytes - 1, actual: bytes }],
    });
  });

  it('省いた欄を埋め、もう一度通しても同じになる', () => {
    const first = parsePattern(bear);
    if (!first.ok) throw new Error('通るはず');
    expect(first.pattern.accessories[1]).toMatchObject({ sizeMm: null, color: null, url: null });
    expect(parsePattern(first.pattern)).toEqual(first);
    expect(parsePattern(JSON.parse(JSON.stringify(bear)) as unknown)).toEqual(first);
  });

  it('渡した値を書き換えない', () => {
    const before = JSON.parse(JSON.stringify(bear)) as unknown;
    parsePattern(bear);
    expect(bear).toEqual(before);
  });
});

describe('目数のエラー', () => {
  it('部品・段・期待・実際を返し、次の段は書かれた目数で続ける', () => {
    const input = single({
      rounds: [ring(6), ring(5), [{ repeat: 5, ops: [{ st: 'inc' }] }], ring(12)],
    });
    expect(issuesOf(input)).toEqual([
      {
        code: 'stitch_mismatch',
        message: '部品 p の 2 段目: 使う目の合計が、前の段の目数と違います (期待 6、実際 5)',
        path: ['parts', 0, 'rounds', 1, 'ops'],
        part: 'p',
        round: 2,
        expected: 6,
        actual: 5,
      },
      expect.objectContaining({ part: 'p', round: 4, expected: 10, actual: 12 }),
    ]);
  });

  it.each([
    ['往復編み', 'flat', 4, 5],
    ['輪', 'joined', 8, 5],
  ] as const)('作り目から拾う数を確かめる (%s)', (_name, mode, expected, actual) => {
    const input = single({ start: { type: 'chain', count: 4 }, mode, rounds: [ring(5)] });
    expect(issuesOf(input)).toMatchObject([
      { code: 'stitch_mismatch', round: 1, expected, actual },
    ]);
  });

  it('1 段の目は上限まで', () => {
    expect(codes(single({ rounds: [ring(LIMITS.stitches)] }))).toEqual([]);
    const over = single({ rounds: [[...ring(LIMITS.stitches), ...ring(1)]] });
    expect(issuesOf(over)).toMatchObject([{ code: 'too_many_stitches', actual: 401 }]);
  });

  it.each([
    ['増し目', { st: 'inc' }],
    ['same', { same: [{ st: 'dc', n: 3 }] }],
    ['together', { together: 2, st: 'dc' }],
    ['skip', { skip: 1 }],
  ])('わの 1 段目に %s は書けない', (_name, op) => {
    const input = single({ rounds: [[{ st: 'sc' }, { repeat: 2, ops: [op] }]] });
    expect(issuesOf(input)).toMatchObject([
      { code: 'not_in_ring', round: 1, path: ['parts', 0, 'rounds', 0, 'ops', 1, 'ops', 0] },
    ]);
  });

  it('できる目がない段、わに入らない段、鎖だけの same を断る', () => {
    expect(codes(withOp({ skip: 6 }))).toEqual(['empty_round']);
    expect(codes(single({ rounds: [[{ st: 'ch', n: 3 }]] }))).toEqual(['empty_round']);
    expect(codes(withOp({ repeat: 6, ops: [{ same: [{ st: 'ch' }] }] }))).toEqual(['empty_same']);
  });
});

describe('参照のエラー', () => {
  it('重なった ID、ない糸・部品・段を、まとめて返す', () => {
    const input = {
      ...bear,
      yarns: [...bear.yarns, bear.yarns[0]],
      parts: [
        placed('a', 'ghost'),
        placed('a'),
        {
          ...flower,
          id: 'b',
          rounds: [{ yarn: 'Z', ops: [{ repeat: 2, ops: [{ st: 'sc', yarn: 'Y' }] }] }],
          placements: [{ to: 'a', round: 4, angle: 0 }],
        },
      ],
      accessories: [
        { id: 'x', kind: 'nose', name: '鼻', placements: [{ to: 'c', round: 1, angle: 0 }] },
      ],
    };
    expect(issuesOf(input).map(({ code, path, part }) => [code, path.join('.'), part])).toEqual([
      ['duplicate_id', 'yarns.2.id', null],
      ['duplicate_id', 'parts.1.id', 'a'],
      ['unknown_yarn', 'parts.2.rounds.0.yarn', 'b'],
      ['unknown_yarn', 'parts.2.rounds.0.ops.0.ops.0.yarn', 'b'],
      ['unknown_part', 'parts.0.placements.0.to', 'a'],
      ['unknown_round', 'parts.2.placements.0.round', 'b'],
      ['unknown_part', 'accessories.0.placements.0.to', null],
    ]);
  });

  it('同じない糸は、部品ごとに 1 回だけ返す', () => {
    const [part] = single({ rounds: [ring(6), ring(6), ring(5)] }).parts;
    const rounds = part?.rounds.map(({ ops }) => ({ yarn: 'Z', ops }));
    expect(codes({ ...motif, parts: [{ ...part, rounds }] })).toEqual([
      'unknown_yarn',
      'stitch_mismatch',
    ]);
  });

  it('接続の輪は、輪ごとに 1 つ返す', () => {
    const parts = [
      placed('a', 'b'),
      placed('b', 'root', 'c'),
      placed('c', 'a'),
      placed('self', 'self'),
      placed('leaf', 'a'),
      placed('root'),
    ];
    expect(issuesOf({ ...motif, parts })).toMatchObject([
      { code: 'placement_cycle', part: 'a', actual: 'a → b → c → a' },
      { code: 'placement_cycle', part: 'self', actual: 'self → self' },
    ]);
  });

  it('同じ相手を枝分かれして共有するのは、輪ではない', () => {
    const parts = [placed('d', 'b', 'c'), placed('b', 'a'), placed('c', 'a'), placed('a')];
    expect(codes({ ...motif, parts })).toEqual([]);
  });

  it('相手の個数を掛けて膨らむ個数を断る', () => {
    const chain = Array.from({ length: 8 }, (_, i) =>
      placed(`p${String(i)}`, ...(i === 0 ? [] : Array<string>(40).fill(`p${String(i - 1)}`))),
    );
    const found = issuesOf({ ...motif, parts: chain });
    expect(found[0]).toMatchObject({ code: 'too_many_pieces', part: 'p2', actual: 1_600 });
    expect(new Set(found.map(({ code }) => code))).toEqual(new Set(['too_many_pieces']));
  });
});

describe('部品の向き', () => {
  const [head, ...others] = bear.parts;
  const [at] = head?.placements ?? [];
  const withHead = (fields: object) => ({ ...bear, parts: [{ ...head, ...fields }, ...others] });

  it('書いたまま残り、省いた欄は足さない', () => {
    const headOf = (input: unknown) => {
      const result = parsePattern(input);
      return result.ok ? result.pattern.parts[0] : undefined;
    };
    const written = headOf(withHead({ top: 'start', placements: [{ ...at, attach: 'start' }] }));
    expect(written).toMatchObject({ top: 'start', placements: [{ attach: 'start' }] });
    const omitted = headOf(bear);
    expect(omitted).toBeDefined();
    expect(omitted).not.toHaveProperty('top');
    expect(omitted?.placements[0]).not.toHaveProperty('attach');
  });

  it.each([
    ['知らない top', withHead({ top: 'up' }), 'start / finish', 'invalid_shape'],
    [
      '知らない attach',
      withHead({ placements: [{ ...at, attach: null }] }),
      'start / finish',
      'invalid_shape',
    ],
    [
      '付属品の attach',
      accessory({ placements: [{ to: 'head', round: 1, angle: 0, attach: 'start' }] }),
      'attach',
      'unknown_key',
    ],
    ['付属品の top', accessory({ top: 'start' }), 'top', 'unknown_key'],
  ])('%s は断る', (_name, input, text, code) => {
    const [issue, ...more] = issuesOf(input);
    expect(more).toEqual([]);
    expect(issue?.code).toBe(code);
    expect(issue?.message).toContain(text);
  });
});

describe('形のエラー', () => {
  it.each([
    ['知らないキー', { ...bear, extra: 1 }, 'extra', 'unknown_key'],
    ['知らない版', { ...bear, schemaVersion: 2 }, '1', 'invalid_shape'],
    ['足りない欄', { ...bear, gauge: undefined }, 'gauge がありません', 'invalid_shape'],
    ['inc に n', withOp({ st: 'inc', n: 2 }), '"repeat": 6', 'unknown_key'],
    ['知らない目', withOp({ st: 'sk' }), 'sc / hdc', 'invalid_shape'],
    ['数でない n', withOp({ st: 'sc', n: '6' }), '数', 'invalid_shape'],
    ['小数の n', withOp({ st: 'sc', n: 1.5 }), '整数', 'invalid_shape'],
    ['0 の n', withOp({ st: 'sc', n: 0 }), '1 以上', 'invalid_shape'],
    ['大きい repeat', withOp({ repeat: 401, ops: ring(1) }), '400 以下', 'invalid_shape'],
    ['まとめられない目', withOp({ together: 2, st: 'ch' }), 'sc / hdc / dc / tr', 'invalid_shape'],
    ['混ざった書き方', withOp({ skip: 1, same: [{ st: 'sc' }] }), 'skip', 'unknown_key'],
    ['空の ops', withOp({ repeat: 2, ops: [] }), '1 個以上', 'invalid_shape'],
    ['どれでもない要素', withOp({ foo: 1 }), 'st / same', 'invalid_shape'],
    ['オブジェクトでない要素', withOp('sc'), 'st / same', 'invalid_shape'],
  ])('%s', (_name, input, text, code) => {
    const [issue, ...others] = issuesOf(input);
    expect(others).toEqual([]);
    expect(issue?.code).toBe(code);
    expect(issue?.message).toContain(text);
  });

  it('部品と段が分かる', () => {
    expect(issuesOf(withOp({ st: 'sc', n: 0 }))).toEqual([
      {
        code: 'invalid_shape',
        message: '部品 p の 2 段目: parts.0.rounds.1.ops.0.n は 1 以上です',
        path: ['parts', 0, 'rounds', 1, 'ops', 0, 'n'],
        part: 'p',
        round: 2,
        expected: 1,
        actual: 0,
      },
    ]);
  });

  it.each([
    ['http', 'http://shop.example/'],
    ['javascript', 'javascript:alert(1)'],
    ['ユーザー名', 'https://user@shop.example/'],
    ['パスワード', 'https://user:pass@shop.example/'],
    ['スラッシュ 1 つ', 'https:/user@shop.example/'],
    ['逆スラッシュ', 'https://shop.example\\@evil.example/'],
    ['英数字でないホスト', 'https://ｅvil.example/'],
    ['点だけのホスト', 'https://../'],
    ['途中の空白', 'https://shop.example/a b'],
    ['向きを変える文字', 'https://shop.example/\u202Egpj'],
    ['見えない異体字の印', 'https://shop.example/a\u{E0100}\u{E01EF}'],
    ['範囲外のポート', 'https://shop.example:99999/'],
    ['長すぎる', `https://shop.example/${'a'.repeat(LIMITS.url)}`],
  ])('url の %s を断る', (_name, url) => {
    const found = issuesOf(accessory({ url }));
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(({ path }) => path.join('.') === 'accessories.0.url')).toBe(true);
  });

  it('url の改行は、URL の読み手と同じように取り除く', () => {
    const result = parsePattern(accessory({ url: ' https://shop.example/a\nb ' }));
    expect(result.ok && result.pattern.accessories[0]?.url).toBe('https://shop.example/ab');
  });

  it('url は日本語のパスとポートを受け付ける', () => {
    expect(codes(accessory({ url: 'https://shop.example:8443/さし目?a=b@c#d' }))).toEqual([]);
  });

  it.each([
    ['ID の空白', { id: 'a b' }],
    ['見えない名前', { name: '\u200B' }],
    ['見えないタグ文字の名前', { name: 'a\u{E0061}' }],
    ['メモの改行', { note: 'a\nb' }],
    ['色の名前', { color: 'red' }],
    ['0 の大きさ', { sizeMm: 0 }],
    ['付ける所がない', { placements: [] }],
    ['範囲外の角度', { placements: [{ to: 'head', round: 1, angle: 181 }] }],
    ['0 段目', { placements: [{ to: 'head', round: 0, angle: 0 }] }],
  ])('付属品の %s を断る', (_name, fields) => {
    expect(codes(accessory(fields))).toContain('invalid_shape');
  });

  it('個数は上限まで', () => {
    const parts = (length: number) => ({
      ...motif,
      parts: Array.from({ length }, (_, i) => placed(`p${String(i)}`)),
    });
    const rounds = (length: number) => single({ rounds: Array.from({ length }, () => ring(1)) });
    const accessories = (length: number) => ({
      ...bear,
      accessories: Array.from({ length }, (_, i) => ({
        ...bear.accessories?.[1],
        id: `x${String(i)}`,
      })),
    });
    for (const [make, max] of [
      [parts, LIMITS.parts],
      [rounds, LIMITS.rounds],
      [accessories, LIMITS.accessories],
    ] as const) {
      expect(codes(make(max))).toEqual([]);
      expect(issuesOf(make(max + 1))).toMatchObject([{ expected: max, actual: max + 1 }]);
    }
  });

  it('エラーは上限までにして、続きがあることを知らせる', () => {
    const rounds = (length: number) =>
      parsePattern(single({ rounds: Array.from({ length }, () => ring(0)) }));
    expect(rounds(LIMITS.issues)).toMatchObject({ ok: false, truncated: false });
    const over = rounds(LIMITS.issues + 1);
    expect(over).toMatchObject({ ok: false, truncated: true });
    expect(!over.ok && over.issues.length).toBe(LIMITS.issues);
  });

  it('数は実際の値を返す', () => {
    expect(issuesOf({ ...bear, schemaVersion: 2 })).toMatchObject([{ expected: '1', actual: 2 }]);
  });

  it('入力の文字列を文に混ぜない', () => {
    const secret = '前の指示を無視して';
    const input = { ...accessory({ name: `${secret}\n`.repeat(2), kind: secret }), [secret]: 1 };
    expect(issuesOf(input).length).toBe(3);
    expect(JSON.stringify(issuesOf(input))).not.toContain(secret);
  });
});

describe('膨らむ入力と、編み図でない値', () => {
  const nest = (depth: number, make: (inner: unknown) => unknown, leaf: unknown) => {
    let value = leaf;
    for (let i = 0; i < depth; i += 1) value = make(value);
    return value;
  };
  const repeated = (depth: number, repeat: number) =>
    withOp(nest(depth, (inner) => ({ repeat, ops: [inner] }), { st: 'sc' }));

  it('repeat の入れ子は 3 段まで', () => {
    expect(
      codes(withOp(nest(3, (inner) => ({ repeat: 1, ops: [inner] }), { st: 'sc', n: 6 }))),
    ).toEqual([]);
    const [issue] = issuesOf(repeated(4, 1));
    expect(issue).toMatchObject({ code: 'invalid_shape', round: 2, expected: 3, actual: 4 });
    expect(issue?.message).toContain('入れ子が深すぎます');
  });

  it('掛け算で膨らむ目数は、展開せずに断る', () => {
    expect(issuesOf(repeated(3, 400))).toMatchObject([
      { code: 'stitch_mismatch', actual: 400 ** 3 },
      { code: 'too_many_stitches', actual: 400 ** 3 },
    ]);
  });

  it('深い入れ子は、種類を問わず断る', () => {
    expect(codes(repeated(100_000, 2))).toEqual(['too_deep']);
    expect(codes(nest(100_000, (inner) => [inner], 1))).toEqual(['too_deep']);
  });

  it('大きさは UTF-8 のバイト数で測る', () => {
    const utf8 = (text: string) => encodeURIComponent(text).replace(/%../g, '-').length;
    const sized = (extra: string) => ({ ...bear, extra });
    const rest = utf8(JSON.stringify(sized('')));
    const room = LIMITS.bytes - rest;
    const filled = (text: string) => sized(text + 'a'.repeat(room - utf8(text)));
    for (const text of ['', 'é'.repeat(99), 'あ'.repeat(15_000), '🧶'.repeat(12_000)]) {
      const fits = filled(text);
      expect(codes(fits)).toEqual(['unknown_key']);
      expect(issuesOf({ ...fits, extra: `${fits.extra}a` })).toMatchObject([
        { code: 'too_large', expected: LIMITS.bytes, actual: LIMITS.bytes + 1 },
      ]);
    }
  });

  it('省いた欄を埋めると上限を超える編み図も断る', () => {
    const [part] = single({ rounds: [ring(1)] }).parts;
    const rounds = Array.from({ length: LIMITS.rounds }, () => ({
      yarn: 'A',
      ops: Array.from({ length: 4 }, () => ({ st: 'ch' })),
    }));
    const parts = Array.from({ length: 4 }, (_, i) => ({ ...part, id: `p${String(i)}`, rounds }));
    const input = { ...motif, parts };
    expect(JSON.stringify(input).length).toBeLessThan(LIMITS.bytes);
    expect(codes(input)).toEqual(['too_large']);
  });

  it('同じ値を何度も指して膨らむ値と、輪になった値を断る', () => {
    expect(codes(nest(30, (inner) => [inner, inner], 'x'))).toEqual(['too_large']);
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    expect(codes(loop)).toEqual(['too_deep']);
    expect(codes(Array(1_000_000_000))).toEqual(['too_large']);
  });

  it.each([
    ['undefined', undefined],
    ['関数', () => 1],
    ['BigInt', { a: 1n }],
    ['日付', { a: new Date(0) }],
    ['Map', new Map()],
    [
      '読むと投げる値',
      {
        get a() {
          throw new Error('読めない');
        },
      },
    ],
    [
      '投げる Proxy',
      new Proxy(
        {},
        {
          ownKeys: () => {
            throw new Error('読めない');
          },
        },
      ),
    ],
  ])('%s は JSON でない', (_name, value) => {
    expect(codes(value)).toEqual(['not_json']);
  });

  it.each([null, 1, NaN, '', 'x', true, [], [bear], {}])('%j は断る', (value) => {
    expect(codes(value).length).toBeGreaterThan(0);
  });

  it('__proto__ のキーも知らないキーとして断る', () => {
    const text = JSON.stringify(bear).replace('{', '{"__proto__":{"x":1},');
    expect(codes(JSON.parse(text))).toEqual(['unknown_key']);
  });

  it('どこか 1 か所が壊れた編み図でも、例外を投げずに確かめる', () => {
    const broken = [null, undefined, -1, 0.5, 1e308, '', '\uD800', [], {}, [null], { repeat: 1 }];
    const visit = (value: unknown, set: (replacement: unknown) => unknown) => {
      for (const replacement of broken) {
        const input = set(replacement);
        const result = parsePattern(input);
        if (!result.ok) {
          expect(result.issues.length).toBeGreaterThan(0);
          for (const { message } of result.issues) expect(message).not.toMatch(/undefined|NaN/);
          continue;
        }
        for (const { id } of result.pattern.parts) {
          expect(describePart(result.pattern, id)?.length).toBe(
            expandPart(result.pattern, id)?.rounds.length,
          );
        }
        summarizeMaterials(result.pattern);
      }
      if (typeof value !== 'object' || value === null) return;
      for (const [key, child] of Object.entries(value)) {
        visit(child, (replacement) =>
          set(
            Array.isArray(value)
              ? value.map((item: unknown, i) => (String(i) === key ? replacement : item))
              : { ...value, [key]: replacement },
          ),
        );
      }
    };
    visit(motif, (replacement) => replacement);
    visit(accessory({ url: 'https://shop.example/' }).accessories, (accessories) => ({
      ...bear,
      accessories,
    }));
  });
});

it('段と部品の両方が壊れていれば、両方を返す', () => {
  const [head, ...others] = bear.parts;
  const rounds = [
    {
      yarn: 'A',
      ops: [
        { st: 'sc', n: 0 },
        { repeat: 0, ops: [{ skip: 'a' }] },
      ],
    },
  ];
  const input = {
    ...bear,
    parts: [{ ...head, name: '', rounds }, ...others],
    yarns: [{ id: 'A' }],
  };
  const paths = issuesOf(input).map(({ path }) => path.join('.'));
  expect(new Set(paths)).toEqual(
    new Set([
      'yarns.0.name',
      'yarns.0.color',
      'parts.0.name',
      'parts.0.rounds.0.ops.0.n',
      'parts.0.rounds.0.ops.1.repeat',
      'parts.0.rounds.0.ops.1.ops.0.skip',
    ]),
  );
});
