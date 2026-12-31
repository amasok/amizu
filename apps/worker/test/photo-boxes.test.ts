// 写真から読んだ枠と、3D を同じように写した枠を比べるところ
import {
  assemblePattern,
  type Frame,
  parsePattern,
  type Pattern,
  photograph,
} from '@amizu/pattern';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  compareWithPhoto,
  type Comparison,
  type PhotoBoxes,
  photoSchema,
} from '../src/mcp/photo-boxes.ts';
import { bear } from './support/agent.ts';
import { call, type Connected, connect, tokenOf } from './support/mcp.ts';
import { count, Server } from './support/server.ts';

type Loose = Omit<typeof bear, 'parts'> & { parts: { id: string; [key: string]: unknown }[] };
const copy = () => structuredClone(bear) as unknown as Loose;
const patternOf = (value: unknown): Pattern => {
  const parsed = parsePattern(value);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.pattern;
};
const partOf = (pattern: Loose, id: string) => {
  const part = pattern.parts.find((one) => one.id === id);
  if (!part) throw new Error(id);
  return part as unknown as { rounds: object[]; placements: Record<string, number>[] };
};
/** 1 か所を変えた編み図 */
const changed = (change: (pattern: Loose) => void) => {
  const pattern = copy();
  change(pattern);
  return patternOf(pattern);
};
const BEAR = patternOf(bear);
const sc = (n: number) => ({ yarn: 'A', ops: [{ st: 'sc', n }] });

/** 実物が `pattern` の形のときに、写真から読める枠。写真は縦長で、作品は高さの半分ほどに写る */
const PHOTO = { width: 1200, height: 1600 };
function read(pattern: Pattern, view: PhotoBoxes['view'] = 'front', pitch = 8): PhotoBoxes {
  const assembly = assemblePattern(pattern, { stitches: false });
  const seen = photograph(pattern, assembly, view, pitch);
  if (seen === null) throw new Error('写らない');
  const scale = 0.5 / (seen.whole.top - seen.whole.bottom);
  const middle = (seen.whole.top + seen.whole.bottom) / 2;
  const at = (x: number, y: number) => ({
    x: 0.45 + (x * scale * PHOTO.height) / PHOTO.width,
    y: 0.55 - (y - middle) * scale,
  });
  const box = ({ left, right, bottom, top }: Frame) => {
    const [a, b] = [at(left, top), at(right, bottom)];
    return { left: a.x, top: a.y, right: b.x, bottom: b.y };
  };
  const group = <T>(ids: string[], items: (T | null)[]) =>
    [...new Set(ids)].flatMap((id) => {
      const own = items.filter((item, i): item is T => item !== null && ids[i] === id);
      return own.length > 0 ? [{ id, own }] : [];
    });
  return photoSchema.parse({
    view,
    size: PHOTO,
    whole: box(seen.whole),
    parts: group(
      assembly.pieces.map(({ part }) => part),
      seen.pieces,
    ).map(({ id, own }) => ({ id, boxes: own.map(({ frame }) => box(frame)) })),
    accessories: group(
      assembly.accessories.map(({ accessory }) => accessory),
      seen.accessories,
    ).map(({ id, own }) => ({ id, points: own.map(({ x, y }) => at(x, y)) })),
  });
}
const compare = (made: Pattern, photo: PhotoBoxes): Comparison => {
  const result = compareWithPhoto(made, assemblePattern(made, { stitches: false }), photo);
  if (!result.ok) throw new Error(result.message);
  if ('note' in result.comparison) throw new Error(result.comparison.note);
  return result.comparison;
};
const idsOf = ({ differences }: Comparison) =>
  differences.map((one) => ('part' in one ? one.part : one.accessory));
const differenceOf = (comparison: Comparison, id: string) => {
  const found = comparison.differences.find((one) => 'part' in one && one.part === id);
  if (!found || !('part' in found)) throw new Error(`${id} の差がない`);
  return found;
};

describe('合っているとき', () => {
  it.each(['front', 'side', 'side-left', 'back'] as const)('%s: 差を返さない', (view) => {
    const comparison = compare(BEAR, read(BEAR, view));
    expect(comparison.differences).toEqual([]);
    expect(comparison.unseen).toBeUndefined();
    expect(comparison.matched.parts).toContain('head');
    expect(comparison.wholeNote).toContain('目数や段数を変えない');
  });

  it('見下ろす角度が 0 度でも 15 度でも、省いたままで合う', () => {
    for (const pitch of [0, 15]) {
      expect(idsOf(compare(BEAR, read(BEAR, 'front', pitch)))).toEqual([]);
    }
  });

  it('大きさだけが違う (同じ割合の) 写真でも合う。縮尺は写真から決める', () => {
    const large = changed((pattern) => {
      pattern.gauge = { stitchMm: 7.5, roundMm: 7.5 };
    });
    expect(idsOf(compare(BEAR, read(large)))).toEqual([]);
  });
});

describe('違うところ', () => {
  describe.each(['front', 'side'] as const)('胴の段だけが違う (%s)', (view) => {
    const tall = changed((pattern) => {
      partOf(pattern, 'body').rounds.splice(6, 0, ...Array.from({ length: 5 }, () => sc(30)));
      for (const { placements } of pattern.parts as { placements?: Record<string, unknown>[] }[]) {
        for (const at of placements ?? []) {
          if (at.to === 'body' && Number(at.round) > 6) at.round = Number(at.round) + 5;
        }
      }
    });

    it.each([
      ['足りない', BEAR, tall, -1],
      ['多い', tall, BEAR, 1],
    ] as const)(
      '%s: 胴だけを、違う高さで返す。付いている部品は一緒に動いただけ',
      (_, made, real, sign) => {
        const comparison = compare(made, read(real, view));
        expect(idsOf(comparison)).toEqual(['body']);
        const { offBy, step } = differenceOf(comparison, 'body');
        const rounds = (sign * (offBy[0]?.height ?? 0)) / step.round.up;
        expect(rounds).toBeGreaterThan(3.5);
        expect(rounds).toBeLessThan(6.5);
        expect(Math.abs(offBy[0]?.width ?? 99)).toBeLessThan(5);
      },
    );
  });

  it('付ける向きだけが違う部品が全体の高さを変えても、ほかの部品の大きさは違うと言わない', () => {
    const straight = changed((pattern) => {
      for (const at of partOf(pattern, 'leg').placements) at.tilt = -40;
    });
    const spread = changed((pattern) => {
      for (const at of partOf(pattern, 'leg').placements) at.tilt = 60;
    });
    const comparison = compare(spread, read(straight));
    expect(idsOf(comparison)).toContain('leg');
    expect(comparison.matched.parts).toEqual(expect.arrayContaining(['head', 'body']));
    expect(comparison.whole.height).toBeLessThan(-5);
    expect(comparison.wholeNote).toBeUndefined();
  });

  it('太さの差を step.stitch で割ると、違う目数に近い', () => {
    const photo = read(BEAR);
    const body = photo.parts.find(({ id }) => id === 'body')?.boxes[0];
    const seen = photograph(BEAR, assemblePattern(BEAR, { stitches: false }), 'front');
    if (!body || !seen) throw new Error('胴がない');
    // 円周が 6 目分 (5 mm ずつ) 長い胴の太さ
    const wider = (6 * 5) / Math.PI;
    const perMm = 0.5 / (seen.whole.top - seen.whole.bottom);
    const extra = (wider * perMm * PHOTO.height) / PHOTO.width / 2;
    body.left -= extra;
    body.right += extra;
    const { offBy, step } = differenceOf(compare(BEAR, photo), 'body');
    const stitches = (offBy[0]?.width ?? 0) / step.stitch;
    expect(stitches).toBeLessThan(-5);
    expect(stitches).toBeGreaterThan(-7);
  });

  it('目の位置だけが違えば、付属品だけを、向きの付いた mm で返す', () => {
    const photo = read(BEAR);
    const eyes = photo.accessories.find(({ id }) => id === 'eye');
    for (const point of eyes?.points ?? []) point.y += 0.06;
    const comparison = compare(BEAR, photo);
    expect(idsOf(comparison)).toEqual(['eye']);
    const [eye] = comparison.differences;
    expect(eye?.offBy).toHaveLength(2);
    for (const { up, right } of eye?.offBy ?? []) {
      expect(up).toBeGreaterThan(8);
      expect(Math.abs(right)).toBeLessThan(1);
    }
  });

  it('横の写真は、正面の向きで読み分ける', () => {
    const photo = read(BEAR, 'side-left');
    expect(idsOf(compare(BEAR, { ...photo, view: 'side' })).length).toBeGreaterThan(0);
  });

  it('多くても 5 つまで、土台に近い順。残りは数だけ', () => {
    const photo = read(BEAR);
    // 土台のほかを、ばらばらに動かす
    [...photo.parts.filter(({ id }) => id !== 'body')].forEach(({ boxes }, i) => {
      for (const box of boxes) {
        const move = (i % 2 === 0 ? 1 : -1) * 0.06;
        box.top += move;
        box.bottom += move;
        box.right += 0.08;
      }
    });
    for (const [i, { points }] of photo.accessories.entries()) {
      for (const point of points) point.y += i % 2 === 0 ? 0.08 : -0.08;
    }
    const comparison = compare(BEAR, photo);
    expect(comparison.differences.length).toBeLessThanOrEqual(5);
    const parents = new Map(
      BEAR.parts.map(({ id, placements }) => [id, placements[0]?.to ?? null] as const),
    );
    const levelOf = (id: string): number => {
      const parent = parents.get(id) ?? null;
      return parent === null ? 0 : 1 + levelOf(parent);
    };
    const levels = comparison.differences.flatMap((one) =>
      'part' in one ? [levelOf(one.part)] : [],
    );
    expect(levels).toEqual(levels.toSorted((a, b) => a - b));
    const known =
      comparison.differences.length +
      (comparison.more ?? 0) +
      comparison.matched.parts.length +
      comparison.matched.accessories.length;
    expect(known).toBe(photo.parts.length + photo.accessories.length);
  });

  it('写真にある 2 つが 3D で足りなければ、個数で伝える', () => {
    const one = changed((pattern) => {
      partOf(pattern, 'leg').placements.pop();
    });
    expect(compare(one, read(BEAR)).unseen).toEqual([{ part: 'leg', photo: 2, seen: 1 }]);
  });
});

describe('edit_pattern', () => {
  let server: Server;
  let client: Connected;
  let workId: string;
  beforeEach(async () => {
    server = new Server();
    workId = (await server.person('a@example.com').create()).id;
    client = await connect(server, (await tokenOf(server, 'a@example.com', 'write')).secret);
  });
  const edit = (
    base: number,
    more: object,
    changes: unknown = [{ action: 'set_pattern', pattern: bear }],
  ) => call(client, 'edit_pattern', { workId, base, reason: '書いた', changes, ...more });
  const messageOf = (result: unknown) => {
    const { isError, first } = result as { isError: boolean; first: { text: string } };
    expect(isError).toBe(true);
    return first.text;
  };

  it('試し計算では保存せずに、保存したときは版と一緒に、差を返す', async () => {
    const photo = read(BEAR);
    const expected = {
      comparison: { differences: [], matched: { parts: expect.any(Array) as unknown } },
    };
    expect(await edit(0, { photo, dryRun: true })).toMatchObject({ saved: false, ...expected });
    expect(await count('pattern_versions')).toBe(0);
    expect(await edit(0, { photo })).toMatchObject({ saved: true, ...expected });
    // いまの版と同じ内容でも、試し計算なら比べられる
    const same = [{ action: 'restore_version', version: 1 }];
    expect(await edit(1, { photo, dryRun: true }, same)).toMatchObject(expected);
    expect(messageOf(await edit(1, { photo }, same))).toContain('同じ内容');
    expect(await count('pattern_versions')).toBe(1);
    expect(
      await edit(1, { dryRun: true }, [{ action: 'remove_accessory', id: 'eye' }]),
    ).not.toHaveProperty('comparison');
  });

  it('知らない ID・重なった ID・離れた枠は、場所で断り、保存しない。書いた文字列は返さない', async () => {
    const photo = read(BEAR);
    const [first] = photo.parts;
    if (!first) throw new Error('部品がない');
    const far = { left: 0.9, top: 0.01, right: 0.99, bottom: 0.05 };
    const wrong: [object, string][] = [
      [{ parts: [first, { ...first, id: 'secret-name' }] }, 'photo.parts[1] の id は'],
      [{ parts: [first, first] }, '重なっています'],
      [{ parts: [{ ...first, boxes: [far] }] }, 'whole から離れています'],
      [
        { accessories: [{ id: 'ear', points: [{ x: 0.5, y: 0.5 }] }] },
        'photo.accessories[0] の id は',
      ],
    ];
    for (const [change, message] of wrong) {
      const text = messageOf(await edit(0, { photo: { ...photo, ...change } }));
      expect(text).toContain(message);
      expect(text).toContain('invalid_photo');
      expect(text).not.toContain('secret-name');
    }
    expect(await count('pattern_versions')).toBe(0);
  });

  it('左右や上下が逆の枠、範囲の外、知らない欄、多すぎる枠は、形で断る', async () => {
    const photo = read(BEAR);
    const { whole } = photo;
    const wrong: [object, string][] = [
      [{ whole: { ...whole, left: whole.right, right: whole.left } }, 'left < right'],
      [{ whole: { ...whole, top: whole.bottom, bottom: whole.top } }, 'top < bottom'],
      [{ whole: { ...whole, right: 512 } }, 'photo.whole.right'],
      [{ ratio: 0.6 }, '知らない欄'],
      [{ parts: [{ id: 'body', boxes: Array.from({ length: 13 }, () => whole) }] }, 'photo.parts'],
      [{ size: { width: 0, height: 100 } }, 'photo.size.width'],
    ];
    for (const [change, message] of wrong) {
      expect(messageOf(await edit(0, { photo: { ...photo, ...change } }))).toContain(message);
    }
  });

  it('大きい編み図では、比べられないと伝えて、保存はする', async () => {
    const parts = Array.from({ length: 3 }, (_, i) => ({
      id: `p${String(i)}`,
      name: '筒',
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'none',
      rounds: Array.from({ length: 80 }, () => sc(6)),
    }));
    const box = { left: 0.2, top: 0.2, right: 0.6, bottom: 0.9 };
    const photo = { view: 'front', size: PHOTO, whole: box, parts: [{ id: 'p0', boxes: [box] }] };
    const pattern = { ...bear, parts, accessories: [] };
    const result = await edit(0, { photo }, [{ action: 'set_pattern', pattern }]);
    expect(result).toMatchObject({ saved: true });
    expect((result as { comparison: { note: string } }).comparison.note).toContain(
      '比べられません',
    );
  });
});

it('この向きから厚みがほとんど写らない編み図では、比べられないと伝える', () => {
  const thin = patternOf({
    ...bear,
    gauge: { stitchMm: 1, roundMm: 1 },
    parts: [
      {
        id: 'mat',
        name: '敷物',
        start: { type: 'ring' },
        mode: 'spiral',
        stuffing: 'none',
        rounds: [sc(6), { yarn: 'A', ops: [{ repeat: 6, ops: [{ st: 'inc' }] }] }],
      },
    ],
    accessories: [],
  });
  const box = { left: 0.2, top: 0.5, right: 0.8, bottom: 0.6 };
  const photo = photoSchema.parse({
    view: 'side',
    size: PHOTO,
    pitch: 0,
    whole: box,
    parts: [{ id: 'mat', boxes: [box] }],
  });
  const result = compareWithPhoto(thin, assemblePattern(thin, { stitches: false }), photo);
  expect(result).toMatchObject({
    ok: true,
    comparison: { note: expect.stringContaining('平ら') as unknown },
  });
});
