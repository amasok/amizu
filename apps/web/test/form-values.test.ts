import { type Work, workFieldsSchema } from '@amizu/contract';
import { describe, expect, it } from 'vitest';
import { EMPTY_FORM, EMPTY_YARN, type FormValues, toFields, toForm } from '../src/form-values.ts';

const form = (changed: Partial<FormValues>) => toFields({ ...EMPTY_FORM, name: 'a', ...changed });
const size = (heightMm: string) => ({ heightMm, widthMm: '', depthMm: '' });

describe('送る形にする', () => {
  it('名前だけなら、ほかは空にする', () => {
    expect(form({})).toEqual(workFieldsSchema.parse({ name: 'a' }));
  });

  it('全角の数字と小数点を読む', () => {
    expect(form({ size: size(' １２．５ ') }).size.heightMm).toBe(12.5);
  });

  it.each(['0', '-1', '1e3', '0x10', '12cm', '5001', 'たかさ'])('寸法の %s は断る', (text) => {
    expect(() => form({ size: size(text) })).toThrow('高さは、1 から 5000 までの数');
  });

  it('名前がなければ断る', () => {
    expect(() => form({ name: ' 　' })).toThrow('名前を入れて');
  });

  it('貼り付けに混ざった見えない文字は、除いて送る', () => {
    const pasted = (text: string) => `\uFEFF${text}\u200B`;
    const yarn = { name: pasted('並太'), color: pasted('茶'), weight: pasted('') };
    const invisible = { name: '\u200B', color: '', weight: '' };
    const fields = form({
      name: pasted('葛\u{E0100}のくま'),
      memo: pasted('一\n二'),
      hookSize: pasted('5/0 号'),
      stitchMm: pasted('5'),
      yarns: [yarn, invisible],
    });
    expect(fields).toMatchObject({
      name: '葛のくま',
      memo: '一\n二',
      hookSize: '5/0 号',
      gauge: { stitchMm: 5 },
      yarns: [{ name: '並太', color: '茶', weight: '' }],
    });
    expect(() => form({ name: '\u200B' })).toThrow('名前を入れて');
  });

  it('何も入れていない糸の欄は送らない', () => {
    const yarn = { name: '', color: '茶', weight: '' };
    expect(form({ yarns: [EMPTY_YARN, yarn, { ...EMPTY_YARN, name: ' ' }] }).yarns).toEqual([yarn]);
  });

  it('目標はマスコットのときだけ送る', () => {
    const targetSize = size('100');
    expect(form({ sourceKind: 'mascot', targetSize }).target?.size.heightMm).toBe(100);
    expect(form({ sourceKind: 'mascot' }).target).toBeNull();
    // 隠れている欄の間違いで、保存を止めない
    expect(form({ targetSize: size('x') }).target).toBeNull();
  });
});

it('開いてそのまま保存しても、何も変わらない', () => {
  const fields = workFieldsSchema.parse({
    name: 'ねこ',
    memo: 'a\nb',
    sourceKind: 'mascot',
    size: { heightMm: 0.1 + 2, widthMm: null, depthMm: 3 },
    yarns: [{ name: '並太', color: '', weight: '' }],
    hookSize: '5/0 号',
    gauge: { stitchMm: 5.25, roundMm: null },
    target: {
      size: { heightMm: 10, widthMm: null, depthMm: null },
      yarns: [{ name: '', color: '白', weight: '' }],
    },
  });
  const work: Work = {
    ...fields,
    id: 'x',
    status: 'waiting',
    visibility: 'private',
    mine: true,
    version: 1,
    updatedAt: 0,
    photos: [],
    latestVersion: null,
  };
  expect(toFields(toForm(work))).toEqual(fields);
});
