// 極端な編み図の絵
import { describe, expect, it } from 'vitest';
import { drawPattern, parsePattern } from '../src/index.ts';

let seed = 11;
const random = (most: number) => {
  seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
  return Math.floor((seed / 2 ** 32) * most);
};

const yarns = Array.from({ length: 20 }, (_, i) => ({
  id: `Y${String(i)}`,
  name: 'y',
  color: `#${(0x101010 + i * 0x0b0d07).toString(16)}`,
}));
const pick = <T>(values: readonly T[]) => values[random(values.length)] as T;

/** 目数の合う段を並べた部品 */
const part = (id: string, placements: object[]) => {
  const type = pick(['ring', 'chain', 'chain-ring'] as const);
  const mode = pick(['spiral', 'joined', 'flat'] as const);
  const chain = 2 + random(pick([3, 30, 199]));
  let count = type === 'chain' ? (mode === 'flat' ? chain : 2 * chain) : 1 + random(12);
  const rounds: object[] = [{ yarn: pick(yarns).id, ops: [{ st: 'sc', n: count }] }];
  const length = pick([1, 2, 3, 12, 49, 200]);
  while (rounds.length < length) {
    const change = pick(['same', 'inc', 'dec', 'stripe'] as const);
    let ops: object[] = [{ st: pick(['sc', 'sl', 'tr', 'popcorn']), n: count }];
    if (change === 'inc' && count * 2 <= 400) {
      ops = [{ repeat: count, ops: [{ st: 'inc', yarn: pick(yarns).id }] }];
      count *= 2;
    } else if (change === 'dec' && count % 2 === 0) {
      count /= 2;
      ops = [{ repeat: count, ops: [{ st: 'dec' }] }];
    } else if (change === 'stripe' && count > 1) {
      ops = [
        { st: 'sc', n: 1, yarn: pick(yarns).id },
        { st: 'sc', n: count - 1 },
      ];
    }
    rounds.push({ yarn: pick(yarns).id, ops });
  }
  return {
    id,
    name: id,
    start: type === 'ring' ? { type } : { type, count: chain },
    mode,
    stuffing: pick(['firm', 'light', 'none']),
    ...(random(2) === 0 && { top: pick(['start', 'finish']) }),
    rounds,
    placements,
  };
};

describe('極端な編み図', () => {
  it('ゲージ・形・付属品を端の値まで振っても、例外を出さず、番号がパレットに収まる', () => {
    let drawn = 0;
    const failures: string[] = [];
    for (let trial = 0; trial < 120; trial += 1) {
      seed = trial * 7919 + 1;
      const parts = [part('p0', [])];
      const extra = random(3);
      for (let i = 1; i <= extra; i += 1) {
        const to = pick(parts);
        parts.push(
          part(`p${String(i)}`, [
            {
              to: to.id,
              round: 1 + random(to.rounds.length),
              angle: pick([-180, -90, 0, 90, 180]),
              tilt: pick([-180, 0, 90]),
              attach: pick(['start', 'finish']),
            },
          ]),
        );
      }
      // 色を 60 まで使う
      const accessories = Array.from({ length: pick([0, 1, 40]) }, (_, i) => ({
        id: `a${String(i)}`,
        kind: pick(['safety-eye', 'button', 'nose', 'embroidery', 'ring', 'other']),
        name: '飾り',
        sizeMm: pick([0.1, 8, 1_000]),
        color: `#${(0x200000 + i * 40_009).toString(16)}`,
        placements: [{ to: 'p0', round: 1, angle: pick([-180, 0, 45]) }],
      }));
      const data = {
        schemaVersion: 1,
        gauge: { stitchMm: pick([0.1, 5, 200]), roundMm: pick([0.1, 5, 200]) },
        yarns,
        parts,
        accessories,
      };
      const parsed = parsePattern(data);
      if (!parsed.ok) continue;
      try {
        const picture = drawPattern(parsed.pattern);
        if (picture === null) continue;
        drawn += 1;
        const { rows, palette, width, height } = picture;
        const most = rows.reduce((a, b) => Math.max(a, b), 0);
        if (rows.length !== (width + 1) * height) failures.push(`${String(trial)}: 長さ`);
        if (palette.length > 768 || most * 3 >= palette.length) {
          failures.push(`${String(trial)}: パレット`);
        }
        for (let y = 0; y < height; y += 1) {
          if (rows[y * (width + 1)] !== 0) failures.push(`${String(trial)}: 行の先頭`);
        }
      } catch (error) {
        failures.push(`${String(trial)}: ${String(error)}`);
      }
    }
    expect(failures).toEqual([]);
    // 確かめた数が減っていないこと
    expect(drawn).toBeGreaterThan(50);
  });
});
