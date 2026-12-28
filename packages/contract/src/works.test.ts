import { describe, expect, it } from 'vitest';
import { LINE as PATTERN_LINE } from '../../pattern/src/schema.ts';
import { LINE, TEXT, withoutInvisible } from './text.ts';
import { LIMITS, updateWorkSchema, workFieldsSchema } from './works.ts';

const accepts = (value: unknown) => workFieldsSchema.safeParse(value).success;
const yarn = { name: '並太', color: '茶', weight: '並太' };
const size = { heightMm: null, widthMm: null, depthMm: null };

describe('登録', () => {
  it('名前だけで足り、ほかの欄は空になる', () => {
    expect(workFieldsSchema.parse({ name: ' くま ' })).toEqual({
      name: 'くま',
      memo: '',
      sourceKind: 'crochet',
      size,
      yarns: [],
      hookSize: '',
      gauge: { stitchMm: null, roundMm: null },
      target: null,
    });
  });

  it.each([
    ['名前がない', {}],
    ['名前が空白だけ', { name: ' 　' }],
    ['名前に改行', { name: 'く\nま' }],
    ['メモに制御文字', { name: 'a', memo: '\0' }],
    ['見えない文字だけの名前', { name: '\u200B' }],
    ['文字の向きを変える名前', { name: 'a\u202Eb' }],
    ['文字の向きを変えるメモ', { name: 'a', memo: 'a\n\u202Eb' }],
    ['文字の向きを分けるメモ', { name: 'a', memo: '\u2066a\u2069' }],
    ['見えないタグ文字の名前', { name: 'a\u{E0061}' }],
    ['見えないタグ文字のメモ', { name: 'a', memo: 'a\u{E0001}\u{E007F}' }],
    ['行の区切りのある名前', { name: 'a\u2028b' }],
    ['サロゲートの片割れの名前', { name: '\uD800' }],
    ['サロゲートの片割れのメモ', { name: 'a', memo: '\uDC00' }],
    ['状態を渡す', { name: 'a', status: 'confirmed' }],
    ['公開範囲を渡す', { name: 'a', visibility: 'shared' }],
    ['空の糸', { name: 'a', yarns: [{ name: ' ', color: '', weight: '' }] }],
    ['数でない寸法', { name: 'a', size: { ...size, heightMm: '10' } }],
    ['0 の寸法', { name: 'a', size: { ...size, heightMm: 0 } }],
    ['無限の寸法', { name: 'a', size: { ...size, heightMm: Infinity } }],
    ['大きすぎる寸法', { name: 'a', size: { ...size, heightMm: LIMITS.size.max + 1 } }],
    ['大きすぎるゲージ', { name: 'a', gauge: { stitchMm: LIMITS.gauge.max + 1, roundMm: null } }],
    ['マスコットでないのに目標', { name: 'a', target: { size, yarns: [] } }],
  ])('%s のは断る', (_name, value) => {
    expect(accepts(value)).toBe(false);
  });

  it('つないだ絵文字は使える', () => {
    for (const text of ['👩‍👧🧶', '❤️']) {
      expect(accepts({ name: text, memo: `${text}\n\t${text}` })).toBe(true);
      expect(withoutInvisible(text)).toBe(text);
    }
  });

  it.each([
    ['ゼロ幅の空白', '\u200B'],
    ['幅のないつなぎ', '\u2060'],
    ['BOM', '\uFEFF'],
    ['左から右の印', '\u200E'],
    ['右から左の印', '\u200F'],
    ['アラビア文字の印', '\u061C'],
    ['漢字の異体字の印の初め', '\u{E0100}'],
    ['漢字の異体字の印の終わり', '\u{E01EF}'],
  ])('%s は、字にはさんでも断る。除けば使える', (_name, mark) => {
    const text = `葛${mark}の葉`;
    expect(accepts({ name: text })).toBe(false);
    expect(accepts({ name: 'a', memo: text })).toBe(false);
    expect(withoutInvisible(text)).toBe('葛の葉');
  });

  it('長さと個数は、上限までを受け付ける', () => {
    const sized = (key: 'name' | 'memo' | 'hookSize', length: number) =>
      accepts({ name: 'a', [key]: 'あ'.repeat(length) });
    for (const key of ['name', 'memo', 'hookSize'] as const) {
      expect([sized(key, LIMITS[key]), sized(key, LIMITS[key] + 1)]).toEqual([true, false]);
    }
    const yarns = (length: number) =>
      accepts({ name: 'a', yarns: Array.from({ length }, () => yarn) });
    expect([yarns(LIMITS.yarns), yarns(LIMITS.yarns + 1)]).toEqual([true, false]);
  });

  it('マスコットは、目標の寸法と糸を持てる', () => {
    expect(accepts({ name: 'a', sourceKind: 'mascot', target: { size, yarns: [yarn] } })).toBe(
      true,
    );
  });
});

describe('使える文字', () => {
  /** 断る文字 */
  const refusedBy = (pattern: RegExp) =>
    Array.from({ length: 0x110000 }, (_, code) => code).filter(
      (code) => !pattern.test(String.fromCodePoint(code)),
    );

  it('作品と編み図で、1 行の欄に入れられる文字が同じ', () => {
    expect(PATTERN_LINE.flags).toBe(LINE.flags);
    expect(refusedBy(PATTERN_LINE)).toEqual(refusedBy(LINE));
  });

  it('メモで余分に使えるのは、改行・タブと、行と段落の区切りだけ', () => {
    const memo = new Set(refusedBy(TEXT));
    const more = refusedBy(LINE).filter((code) => !memo.has(code));
    expect(more).toEqual([0x09, 0x0a, 0x0d, 0x2028, 0x2029]);
    expect(memo.size).toBe(refusedBy(LINE).length - more.length);
  });
});

it('編集は、欄が欠けていれば断る', () => {
  const all = { ...workFieldsSchema.parse({ name: 'a' }), version: 1 };
  expect(updateWorkSchema.safeParse(all).success).toBe(true);
  for (const key of Object.keys(all)) {
    const rest = Object.fromEntries(Object.entries(all).filter(([name]) => name !== key));
    expect(updateWorkSchema.safeParse(rest).success).toBe(false);
  }
});
