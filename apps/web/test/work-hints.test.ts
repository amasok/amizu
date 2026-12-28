import { type Work, workFieldsSchema } from '@amizu/contract';
import { describe, expect, it } from 'vitest';
import { hintKeysOf } from '../src/form-values.ts';
import { lacksHints } from '../src/work-text.ts';

const EMPTY_SIZE = { heightMm: null, widthMm: null, depthMm: null };
const yarn = { name: 'コットン', color: '赤', weight: '' };
const work = (changed: Partial<Work>): Work => ({
  ...workFieldsSchema.parse({ name: 'ねこ' }),
  id: 'cat',
  status: 'waiting',
  visibility: 'private',
  mine: true,
  updatedAt: 0,
  version: 1,
  photos: [],
  latestVersion: null,
  ...changed,
});

describe('編み図の手がかり', () => {
  it.each<[string, Partial<Work>]>([
    ['何も入れていない', {}],
    ['幅だけ', { size: { ...EMPTY_SIZE, widthMm: 80 } }],
    ['糸の名前と色だけ', { yarns: [yarn] }],
    ['空白だけ', { hookSize: ' ', yarns: [{ ...yarn, weight: ' ' }] }],
    ['目標はあるが、使いたい糸の名前だけ', { target: { size: EMPTY_SIZE, yarns: [yarn] } }],
  ])('%s なら、ない', (_, changed) => {
    expect(lacksHints(work(changed))).toBe(true);
  });

  it.each<[string, Partial<Work>]>([
    ['高さ', { size: { ...EMPTY_SIZE, heightMm: 120 } }],
    ['2 本目の糸の太さ', { yarns: [yarn, { ...yarn, weight: '合太' }] }],
    ['かぎ針', { hookSize: '4/0 号' }],
    ['目標の高さ', { target: { size: { ...EMPTY_SIZE, heightMm: 100 }, yarns: [] } }],
    ['使いたい糸の太さ', { target: { size: EMPTY_SIZE, yarns: [{ ...yarn, weight: '並太' }] } }],
  ])('%s があれば、ある', (_, changed) => {
    expect(lacksHints(work(changed))).toBe(false);
  });

  it('マスコットだけ、目標の欄を使う', () => {
    expect(hintKeysOf('mascot')).toEqual({ size: 'targetSize', yarns: 'targetYarns' });
    expect(hintKeysOf('crochet')).toEqual({ size: 'size', yarns: 'yarns' });
    expect(hintKeysOf('other')).toEqual({ size: 'size', yarns: 'yarns' });
  });
});
