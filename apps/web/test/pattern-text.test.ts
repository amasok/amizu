import { parsePattern } from '@amizu/pattern';
import { describe, expect, it } from 'vitest';
import { bear } from '../../../packages/pattern/test/samples.ts';
import {
  hasLooseParts,
  momentText,
  rangesText,
  stripOf,
  writerText,
  yarnUseText,
} from '../src/pattern-text.ts';

const at = (month: number, day: number, hour: number, minute: number, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).getTime();

describe('編み図の文', () => {
  it('エージェントの名前は、利用者が付けた文字と分かるように書く', () => {
    expect(writerText({ by: 'person', agentName: null })).toBe('人');
    expect(writerText({ by: 'agent', agentName: null })).toBe('エージェント');
    expect(writerText({ by: 'agent', agentName: '人' })).toBe('エージェント「人」');
  });

  it.each([
    [at(12, 28, 0, 5), '今日 0:05'],
    [at(12, 27, 21, 14), 'きのう 21:14'],
    [at(12, 26, 9, 0), '12 月 26 日 9:00'],
    [at(12, 31, 9, 0, 2025), '2025 年 12 月 31 日 9:00'],
    // 端末の時計が遅れていても、今日とは書かない
    [at(12, 29, 1, 0), '12 月 29 日 1:00'],
  ])('時刻 %i は「%s」', (time, text) => {
    expect(momentText(time, at(12, 28, 12, 0))).toBe(text);
  });

  it('続く段をまとめる', () => {
    expect([[], [3], [1, 2, 3, 5, 7, 8]].map(rangesText)).toEqual(['', '3', '1〜3、5、7〜8']);
  });

  it('糸を使う所は、すべての段で使う部品なら名前だけ', () => {
    const result = parsePattern(bear);
    const parts = result.ok ? result.pattern.parts : [];
    expect(yarnUseText({ part: 'body', rounds: [6, 7], stitches: 60 }, parts)).toBe('胴の 6〜7 段');
    expect(yarnUseText({ part: 'muzzle', rounds: [1, 2], stitches: 18 }, parts)).toBe('口もと');
  });

  it('外れるものがあるときだけ、小さな子への注意を出す', () => {
    const result = parsePattern(bear);
    const [eye, nose] = result.ok ? result.pattern.accessories : [];
    if (!eye || !nose) throw new Error('見本に付属品がない');
    expect([[], [nose], [nose, eye]].map(hasLooseParts)).toEqual([false, false, true]);
  });

  it('編み目の帯は、色の割合を保って 44 個までに間引く', () => {
    const yarns = (a: number, b: number) => [
      ...Array.from({ length: a }, () => 'A'),
      ...Array.from({ length: b }, () => 'B'),
    ];
    expect(stripOf([])).toEqual([]);
    expect(stripOf(yarns(2, 1))).toEqual([
      { yarn: 'A', from: 0, count: 2 },
      { yarn: 'B', from: 2, count: 1 },
    ]);
    expect(stripOf(yarns(300, 100))).toEqual([
      { yarn: 'A', from: 0, count: 33 },
      { yarn: 'B', from: 33, count: 11 },
    ]);
  });
});
