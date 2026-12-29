// 底やふたを、閉じた編み始めの側で開いた縁に付けたときの警告
import { parsePattern, type Pattern } from '@amizu/pattern';
import { describe, expect, it } from 'vitest';
import { EXAMPLE } from '../src/mcp/guide.ts';
import { outwardCovers } from '../src/mcp/summary.ts';
import { bear } from './support/agent.ts';

const round = (...ops: object[]) => ({ yarn: 'A', ops });
const sc = (n: number) => round({ st: 'sc', n });
/** わから 6 目ずつ増やす平らな円。`count` 段で 6 × count 目 */
const disc = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    i === 0
      ? sc(6)
      : round({ repeat: 6, ops: [...(i > 1 ? [{ st: 'sc', n: i - 1 }] : []), { st: 'inc' }] }),
  );
const times = (count: number, value: object) => Array.from({ length: count }, () => value);

const part = (id: string, rounds: object[], more: object = {}) => ({
  id,
  name: id,
  start: { type: 'ring' },
  mode: 'spiral',
  stuffing: 'firm',
  rounds,
  ...more,
});
const on = (to: string, at: number, more: object = {}) => ({
  placements: [{ to, round: at, angle: 0, attach: 'start', ...more }],
});
const patternOf = (...parts: object[]): Pattern => {
  const result = parsePattern({
    schemaVersion: 1,
    gauge: { stitchMm: 5, roundMm: 5 },
    yarns: [{ id: 'A', name: '青', color: '#2050a0' }],
    parts,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.pattern;
};

/** てっぺんから編み、裾が開いたつりがね。12 段 */
const bell = part('bell', [...disc(5), ...times(7, sc(30))], { top: 'start' });
const RIM = 12;
const base = (more: object = on('bell', RIM)) => part('base', disc(5), more);

describe('警告する', () => {
  it('裾に、わから編んだ底を編み始めの側で付けた', () => {
    const [warning, ...others] = outwardCovers(patternOf(bell, base()));
    expect(others).toEqual([]);
    for (const text of ['base', 'bell', '12 段目', 'attach']) expect(warning).toContain(text);
  });

  it('縁に山のある底', () => {
    const shells = round({ repeat: 6, ops: [{ st: 'sl', n: 4 }, { same: [{ st: 'dc', n: 4 }] }] });
    const wavy = part('base', [...disc(5), shells], on('bell', RIM));
    expect(outwardCovers(patternOf(bell, wavy))).toHaveLength(1);
  });

  it('長円の底と、鎖の輪から編んだ筒の編み始め', () => {
    const chain = { start: { type: 'chain', count: 8 } };
    const box = part('box', times(8, sc(16)), { start: { type: 'chain-ring', count: 16 } });
    const oval = part('oval', [sc(16)], { ...chain, ...on('box', 8) });
    expect(outwardCovers(patternOf(box, oval))).toHaveLength(1);
    const lid = part('lid', disc(3), on('box', 1));
    expect(outwardCovers(patternOf(box, lid))).toHaveLength(1);
  });
});

describe('警告しない', () => {
  const quiet = (...parts: object[]) => {
    expect(outwardCovers(patternOf(...parts))).toEqual([]);
  };

  it('見本とくま、attach を省いた底', () => {
    for (const sample of [EXAMPLE, bear]) {
      const result = parsePattern(sample);
      expect(result.ok && outwardCovers(result.pattern)).toEqual([]);
    }
    quiet(bell, base({ placements: [{ to: 'bell', round: RIM, angle: 0 }] }));
  });

  it('閉じたてっぺんに付けたカップと皿', () => {
    quiet(bell, part('cup', [...disc(3), ...times(4, sc(18))], on('bell', 1)));
    quiet(bell, base(on('bell', 1)));
    quiet(bell, base(on('bell', 7)));
  });

  it('開いた縁に底で載せた深いカップ', () => {
    quiet(bell, part('cup', [...disc(5), ...times(6, sc(30))], on('bell', RIM)));
  });

  it('太さが違う、口をすぼめた、口が開いていない', () => {
    quiet(bell, base({ ...on('bell', RIM), rounds: disc(9) }));
    const closing = (from: number) =>
      round({ repeat: 6, ops: [{ st: 'sc', n: from }, { st: 'dec' }] });
    const ball = [...disc(5), closing(3), closing(2), closing(1)];
    quiet(bell, part('base', ball, on('bell', RIM)));
    quiet(part('ball', [...ball.slice(0, 5), ...times(6, sc(30)), ...ball.slice(5)]), {
      ...base(on('ball', 14)),
    });
  });

  it('相手も平らな飾り、傾けたふた、左右に 2 枚', () => {
    quiet(part('plate', disc(5)), base(on('plate', 5)));
    quiet(bell, base(on('bell', RIM, { tilt: 40 })));
    const [one] = on('bell', RIM).placements;
    quiet(bell, base({ placements: [one, { ...one, angle: 90 }] }));
  });

  it('相手がその縁で、別の部品に付いている', () => {
    const { rounds } = bell;
    const joined = (attach: object) =>
      part('lower', rounds, { placements: [{ to: 'bell', round: RIM, angle: 0, ...attach }] });
    quiet(bell, joined({}), base(on('lower', RIM)));
    // 反対の端で付いていて、口が開いたままなら警告する
    const hanging = patternOf(bell, joined({ attach: 'start' }), base(on('lower', RIM)));
    expect(outwardCovers(hanging)).toHaveLength(1);
  });

  it('ほかの底がもうふさいでいるか、部品の縁をほかの部品がふさぐ', () => {
    const sole = part('sole', disc(5), { placements: [{ to: 'bell', round: RIM, angle: 0 }] });
    quiet(bell, sole, base());
    quiet(bell, base(), part('lid', disc(5), { placements: [{ to: 'base', round: 5, angle: 0 }] }));
  });
});
