// 絵の向き (`view`) と、付ける段の警告を、壊しにいく
import { parsePattern, type Pattern } from '@amizu/pattern';
import { describe, expect, it } from 'vitest';
import { movedPlacements } from '../src/mcp/summary.ts';
import { signPictureUrl } from '../src/photos/signed-url.ts';
import { Agent } from './support/agent.ts';
import { ORIGIN, outcome, Server } from './support/server.ts';

const KEY = 'example-key-for-tests-0123456789abcdef';

describe('絵の向き', () => {
  it('似せた名前や空白は断り、署名がなければ view より先に 403', async () => {
    const server = new Server({ PHOTO_URL_KEY: KEY });
    const work = await server.person('a@example.com').create();
    await new Agent(server, 'a@example.com').save(work, 0);
    const url = new URL(
      (await signPictureUrl({ key: KEY, origin: ORIGIN }, work.id, 1, server.time)) ?? '',
    );
    const open = async (query: string) =>
      outcome(await server.fetch(`${url.pathname}${url.search}${query}`));
    for (const query of [
      '&view=__proto__',
      '&view=constructor',
      '&view=front%20',
      '&view=front%00',
      '&view=front,back',
      '&view=front&view=front',
      '&view',
    ]) {
      expect(await open(query), query).toEqual([400, 'invalid_request']);
    }
    server.time += 16 * 60 * 1000;
    expect(await open('&view=left')).toEqual([403, 'forbidden']);
  });
});

describe('付ける段の警告', () => {
  const pattern = (
    rounds: number,
    placements: { to: string; round: number }[],
    ofPart: { to: string; round: number }[] = [],
  ): Pattern => {
    const part = (id: string, count: number, more: object = {}) => ({
      id,
      name: id,
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'firm',
      rounds: Array.from({ length: count }, () => ({ yarn: 'A', ops: [{ st: 'sc', n: 6 }] })),
      ...more,
    });
    const result = parsePattern({
      schemaVersion: 1,
      gauge: { stitchMm: 5, roundMm: 5 },
      yarns: [{ id: 'A', name: '赤', color: '#d02020' }],
      parts: [
        part('a', rounds),
        part('b', 2, { placements: ofPart.map((one) => ({ ...one, angle: 0 })) }),
      ],
      // 部品と同じ ID の付属品
      accessories: [
        {
          id: 'b',
          kind: 'button',
          name: 'b',
          placements: placements.map((one) => ({ ...one, angle: 0 })),
        },
      ],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.pattern;
  };
  const at = (...rounds: number[]) => rounds.map((round) => ({ to: 'a', round }));

  it('部品と同じ ID の付属品も、直していなければ警告し、直せば警告しない', () => {
    const before = pattern(10, at(5));
    expect(movedPlacements(before, pattern(11, at(5)))).toHaveLength(1);
    expect(movedPlacements(before, pattern(11, at(6)))).toEqual([]);
  });

  it('部品と付属品が同じ ID でも、それぞれの前の段と比べる', () => {
    const before = pattern(10, at(5), at(6));
    const [warning] = movedPlacements(before, pattern(11, at(5), at(6)));
    expect(warning).toContain('b・b');
  });

  it.each([
    ['前に足した', [5], [3, 5]],
    ['前を消した', [3, 5], [5]],
    ['並べ替えただけ', [3, 5], [5, 3]],
    ['片方だけ直した', [3, 5], [3, 6]],
  ])('%s ときは、直していない段が残るので警告する', (_, old, rounds) => {
    expect(movedPlacements(pattern(10, at(...old)), pattern(11, at(...rounds)))).toHaveLength(1);
  });

  it('続いた段に付くものを、1 段ずつ動かしたときは警告しない', () => {
    expect(movedPlacements(pattern(10, at(5, 6)), pattern(11, at(6, 7)))).toEqual([]);
  });

  it('前の版がないときと、段の数が同じときは、警告しない', () => {
    expect(movedPlacements(null, pattern(11, at(5)))).toEqual([]);
    expect(movedPlacements(pattern(10, at(5)), pattern(10, at(5)))).toEqual([]);
  });
});
