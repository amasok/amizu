import { describe, expect, it } from 'vitest';
import {
  describePart,
  expandPart,
  generateRounds,
  parsePattern,
  shapePart,
  type GenerateInput,
  type ShapeRequest,
} from '../src/index.ts';

const gauge = { stitchMm: 5, roundMm: 5 };
const make = (request: ShapeRequest, more: Partial<GenerateInput> = {}) => {
  const made = generateRounds({ ...request, gauge, yarn: 'A', ...more } as GenerateInput);
  if (!made.ok) throw new Error(JSON.stringify(made.issues));
  const result = parsePattern({
    schemaVersion: 1,
    gauge: more.gauge ?? gauge,
    yarns: [{ id: 'A', name: '白', color: '#ffffff' }],
    parts: [{ id: 'p', name: '部品', ...made.part }],
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const { pattern } = result;
  const rounds = describePart(pattern, 'p') ?? [];
  return { ...made, pattern, rounds, counts: rounds.map(({ stitches }) => stitches) };
};
const fail = (input: object) => {
  const made = generateRounds({ gauge, yarn: 'A', ...input } as GenerateInput);
  return made.ok ? [] : made.issues.map(({ code, field }) => [code, field]);
};

describe('標準の段', () => {
  it('球は、6 目から増やして同じ数だけ減らす', () => {
    const { counts, rounds, part } = make({ shape: 'sphere', diameter: 57 });
    expect(counts).toEqual([6, 12, 18, 24, 30, 30, 36, 36, 36, 30, 30, 24, 18, 12, 6]);
    expect(rounds[2]?.text).toBe('（細編み 1、増し目 1）×6');
    expect(rounds[3]?.text).toBe('（細編み 1、増し目 1、細編み 1）×6');
    expect(part).toMatchObject({ start: { type: 'ring' }, mode: 'spiral', stuffing: 'firm' });
  });

  it.each<ShapeRequest>([
    ...[30, 40, 57, 80, 100, 150, 300].map((diameter) => ({ shape: 'sphere' as const, diameter })),
    { shape: 'ellipsoid', diameter: 40, height: 70 },
    { shape: 'sphere', diameter: 600 },
    { shape: 'cylinder', diameter: 100, height: 900 },
    { shape: 'cylinder', diameter: 13, height: 40 },
    { shape: 'cylinder', diameter: 50, height: 60 },
    { shape: 'cone', diameter: 40, height: 60 },
    { shape: 'disc', diameter: 100 },
  ])('できた寸法の差は、1 段か、寸法の 5% までに収まる: %o', (request) => {
    const { size, difference, pattern } = make(request);
    const near = (mm: number) => Math.max(5, mm * 0.05);
    expect(Math.abs(difference.diameter)).toBeLessThanOrEqual(near(request.diameter));
    const height =
      request.shape === 'disc' ? null : 'height' in request ? request.height : request.diameter;
    if (height !== null) {
      expect(Math.abs(difference.height ?? NaN)).toBeLessThanOrEqual(near(height));
      expect(size.height).toBeCloseTo(height + (difference.height ?? NaN));
    } else {
      expect([size.height, difference.height]).toEqual([null, null]);
    }
    // 返す寸法は、できた段から形を計算し直した寸法と同じ
    const shape = shapePart(pattern, 'p');
    expect(shape?.size.width).toBeCloseTo(size.diameter, 5);
    // 部品の高さは、端で内側へ出る編み地の厚みを含む
    const rim = (shape?.size.height ?? NaN) - (size.height ?? 0);
    expect(rim).toBeGreaterThanOrEqual(-1e-9);
    expect(rim).toBeLessThanOrEqual(shape?.thickness ?? NaN);
  });

  it('浅い円すいは、縦長の目のゲージでも、頼んだ高さから大きく外れない', () => {
    for (const [stitchMm, roundMm, diameter, height] of [
      [4.2, 4.5, 150, 45],
      [3.8, 4.5, 80, 30],
      [3.8, 4.5, 160, 60],
    ] as const) {
      for (const stuffing of ['firm', 'none'] as const) {
        const { difference } = make(
          { shape: 'cone', diameter, height },
          { stuffing, gauge: { stitchMm, roundMm } },
        );
        const text = `${String(stitchMm)} × ${String(roundMm)} ${String(diameter)} ${stuffing}`;
        // 平らに近いので、1 段の違いで高さが 1 段より大きく動く
        expect(Math.abs(difference.height ?? NaN), text).toBeLessThan(1.5 * roundMm);
      }
    }
  });

  it('増し目と減らし目は、間に平らな段を挟んでも、すぐ前の増減と縦に並ばない', () => {
    const { pattern } = make({ shape: 'ellipsoid', diameter: 80, height: 200 });
    const rounds = expandPart(pattern, 'p')?.rounds ?? [];
    /** 減らし目のある所 (一回りを 1 とする)。増し目は、編み入れた目の所 */
    const places = rounds.map(({ stitches }, i) => {
      const before = rounds[i - 1]?.stitches.length ?? 1;
      return stitches.flatMap(({ into }, j) => {
        const [place = 0] = into;
        const again = into.length === 1 && stitches[j - 1]?.into[0] === place;
        return again || into.length > 1 ? [(place + into.length / 2) / before] : [];
      });
    });
    let compared = 0;
    let before: number[] = [];
    let apart = 0;
    places.forEach((now, i) => {
      if (now.length === 0) return;
      // 目の少ない段では、増し目どうしが近いので比べない
      if (before.length > 0 && (rounds[i - 1]?.stitches.length ?? 0) >= 18) {
        const closest = Math.min(...now.flatMap((a) => before.map((b) => Math.abs(a - b))));
        compared += 1;
        if (closest > 1 / 36) apart += 1;
      }
      before = now;
    });
    // 増し目から減らし目に変わる所だけは、重なってよい
    expect(apart).toBeGreaterThanOrEqual(compared - 1);
    expect(compared).toBeGreaterThan(5);
  });

  it('どの寸法とゲージでも、編み図として通るか、エラーを返す', () => {
    let made = 0;
    for (const [stitchMm, roundMm] of [
      [0.1, 0.1],
      [2, 2.4],
      [5, 5],
      [5, 1],
      [1, 5],
      [200, 0.1],
      [0.1, 200],
      [200, 200],
    ] as const) {
      for (const diameter of [0.01, 3, 11, 47, 210, 1_000]) {
        for (const height of [0.01, 7, 120, 1_000]) {
          for (const shape of ['sphere', 'ellipsoid', 'cylinder', 'cone', 'disc'] as const) {
            for (const stuffing of ['firm', 'none'] as const) {
              const input = {
                shape,
                diameter,
                height,
                stuffing,
                yarn: 'A',
                gauge: { stitchMm, roundMm },
              };
              const result = generateRounds(input);
              if (!result.ok) {
                expect(result.issues.length).toBeGreaterThan(0);
                continue;
              }
              made += 1;
              expect(Number.isFinite(result.size.diameter + (result.size.height ?? 0))).toBe(true);
              const parsed = parsePattern({
                schemaVersion: 1,
                gauge: input.gauge,
                yarns: [{ id: 'A', name: '白', color: '#ffffff' }],
                parts: [{ id: 'p', name: '部品', ...result.part }],
              });
              expect(parsed.ok, JSON.stringify(input)).toBe(true);
            }
          }
        }
      }
    }
    expect(made).toBeGreaterThan(200);
  });

  it('2 回作っても同じ', () => {
    const request = { shape: 'ellipsoid', diameter: 61, height: 83 } as const;
    expect(make(request).part).toEqual(make(request).part);
  });

  it('作れない入力は、直す欄を付けて返す', () => {
    expect(fail({ shape: 'cube', diameter: 10 })).toEqual([['invalid_value', 'shape']]);
    expect(fail({ shape: 'sphere', diameter: NaN })).toEqual([['invalid_value', 'diameter']]);
    expect(fail({ shape: 'cone', diameter: -1, height: Infinity })).toEqual([
      ['invalid_value', 'diameter'],
      ['invalid_value', 'height'],
    ]);
    expect(fail({ shape: 'cylinder', diameter: 10 })).toEqual([['invalid_value', 'height']]);
    expect(fail({ shape: 'sphere', diameter: 50, yarn: 'a b', stuffing: 'x' })).toEqual([
      ['invalid_value', 'yarn'],
      ['invalid_value', 'stuffing'],
    ]);
    expect(fail({ shape: 'sphere', diameter: 50, gauge: { stitchMm: 0, roundMm: 5 } })).toEqual([
      ['invalid_value', 'gauge'],
    ]);
    for (const wrong of [undefined, null, {}, { stitchMm: '5', roundMm: '5' }]) {
      expect(fail({ shape: 'sphere', diameter: 50, gauge: wrong })).toEqual([
        ['invalid_value', 'gauge'],
      ]);
    }
    expect(fail({ shape: 'sphere', diameter: 3 })).toEqual([['too_small', 'diameter']]);
    expect(fail({ shape: 'sphere', diameter: 900 })).toEqual([['too_many_rounds', 'diameter']]);
    expect(fail({ shape: 'disc', diameter: 900 })).toEqual([['too_many_stitches', 'diameter']]);
    expect(
      fail({ shape: 'cylinder', diameter: 20, height: 1_000, gauge: { stitchMm: 5, roundMm: 2 } }),
    ).toEqual([['too_many_rounds', 'height']]);
  });
});
