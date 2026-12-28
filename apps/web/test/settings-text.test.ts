import { describe, expect, it } from 'vitest';
import { deviceOf } from '../src/passkey.ts';
import { bytesText, passkeyText, tokenText } from '../src/settings-text.ts';

const at = (month: number, day: number, hour = 12, year = 2026) =>
  new Date(year, month - 1, day, hour).getTime();

describe('設定の文', () => {
  it.each([
    [null, '未使用'],
    [at(12, 28, 0), '今日使用'],
    [at(12, 27, 23), 'きのう使用'],
    [at(12, 26), '12 月 26 日に使用'],
    [at(12, 26, 12, 2025), '2025 年 12 月 26 日に使用'],
  ])('最後に使った日 %s は「%s」', (lastUsedAt, text) => {
    const passkey = { id: 'x', device: 'phone', createdAt: at(12, 20), lastUsedAt } as const;
    expect(passkeyText(passkey, at(12, 28, 1))).toBe(`12 月 20 日に登録、${text}`);
  });

  it.each([
    [null, 82, 'まだ使っていません', 'あと 82 日', false],
    [at(12, 27, 23), 8, '最後に使った日 きのう', 'あと 8 日', false],
    [at(12, 26), 7, '最後に使った日 12 月 26 日', 'あと 7 日', true],
    [at(12, 28, 0), 0.01, '最後に使った日 今日', 'あと 1 日', true],
    [null, 0, 'まだ使っていません', '期限が切れました', true],
  ])('トークンの最後に使った日 %s と、残り %s 日', (lastUsedAt, days, used, expiry, soon) => {
    const now = at(12, 28, 1);
    const expiresAt = now + days * 24 * 60 * 60 * 1000;
    const token = { id: 'x', name: 'x', scope: 'read', expiresAt, lastUsedAt } as const;
    expect(tokenText(token, now)).toEqual({ used, expiry, soon });
  });

  it('写真の量', () => {
    expect([0, 1, 1_000_000, 140_400_000, 900_000_000, 1_000_000_000].map(bytesText)).toEqual([
      '0 MB',
      '1 MB 未満',
      '1 MB',
      '140 MB',
      '900 MB',
      '1 GB',
    ]);
  });

  it('端末の種類', () => {
    const device = (userAgent: string, maxTouchPoints = 0) =>
      deviceOf({ userAgent, maxTouchPoints });
    expect([
      device('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)'),
      device('Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143 Mobile Safari/537.36'),
      device('Mozilla/5.0 (Linux; Android 16; Tab) Chrome/143 Safari/537.36'),
      device('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5),
      device('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'),
    ]).toEqual(['phone', 'phone', 'tablet', 'tablet', 'computer']);
  });
});
