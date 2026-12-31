// 写真から読んだ比率と、3D を同じ向きから見た比率を比べるところ
import { assemblePattern, parsePattern, type Pattern } from '@amizu/pattern';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Comparison, compareWithPhoto, measuredSchema } from '../src/mcp/comparison.ts';
import { bear } from './support/agent.ts';
import { call, type Connected, connect, tokenOf } from './support/mcp.ts';
import { count, Server } from './support/server.ts';

const round = (...ops: object[]) => ({ yarn: 'A', ops });
const sc = (n: number) => round({ st: 'sc', n });
/** わから 6 目ずつ増やす平らな円 */
const disc = (rounds: number) =>
  Array.from({ length: rounds }, (_, i) =>
    i === 0
      ? sc(6)
      : round({ repeat: 6, ops: [...(i > 1 ? [{ st: 'sc', n: i - 1 }] : []), { st: 'inc' }] }),
  );
const times = (n: number, value: object) => Array.from({ length: n }, () => value);

/** てっぺんから編むドームに、底と耳と目を付けた、架空の作品 */
const dome = ({
  straight = 8,
  wide = 6,
  eye = 9,
  angle = 25,
  ear = 2,
  extra = [] as object[],
} = {}) => ({
  schemaVersion: 1,
  gauge: { stitchMm: 5, roundMm: 5 },
  yarns: [{ id: 'A', name: '青', color: '#2050a0' }],
  parts: [
    {
      id: 'dome',
      name: 'ひみつの名前',
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'firm',
      top: 'start',
      rounds: [...disc(wide), ...times(straight, sc(6 * wide))],
    },
    {
      id: 'base',
      name: '底',
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'none',
      rounds: disc(wide),
      placements: [{ to: 'dome', round: wide + straight, angle: 0 }],
    },
    {
      id: 'ear',
      name: '耳',
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'none',
      rounds: [...disc(ear), ...times(2, sc(6 * ear))],
      placements: [
        { to: 'dome', round: 4, angle: -60 },
        { to: 'dome', round: 4, angle: 60 },
      ],
    },
    ...extra,
  ],
  accessories: [
    {
      id: 'eye',
      kind: 'safety-eye',
      name: 'さし目',
      sizeMm: 6,
      placements: [
        { to: 'dome', round: eye, angle: -angle },
        { to: 'dome', round: eye, angle },
      ],
    },
  ],
});
const read = (input: unknown): Pattern => {
  const result = parsePattern(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.pattern;
};
const compare = (input: unknown, measured: unknown): Comparison => {
  const pattern = read(input);
  const assembly = assemblePattern(pattern, { stitches: false });
  const result = compareWithPhoto(pattern, assembly, measuredSchema.parse(measured));
  if (!result.ok) throw new Error(result.message);
  return result.comparison;
};
const itemOf = ({ items = [] }: Comparison, name: string) => {
  const found = items.find(({ item }) => item === name);
  if (!found) throw new Error(`${name} がない`);
  return found;
};
const hintsOf = ({ items = [] }: Comparison) =>
  items.flatMap(({ item, hint }) => (hint === undefined ? [] : [item]));

/** `dome()` の形のものを正面から撮り、目分量で読んだつもりの値 */
const PHOTO = {
  view: 'front',
  whole: { width: 0.94, widestFromBottom: 0.3 },
  parts: [
    { id: 'dome', width: 1, height: 0.9 },
    { id: 'ear', width: 0.37, height: 0.29 },
  ],
  accessories: [{ id: 'eye', fromBottom: 0.46, gap: 0.42 }],
};

it('3D の値は、組み立てた作品の寸法と付ける点に合う', () => {
  for (const input of [dome(), bear]) {
    const pattern = read(input);
    const { size, accessories, pieces } = assemblePattern(pattern, { stitches: false });
    for (const [view, width] of [
      ['front', size.width],
      ['side', size.depth],
      ['back', size.width],
    ] as const) {
      const { model } = itemOf(compare(input, { view, whole: { width: 1 } }), 'whole.width');
      expect(Math.abs((model ?? 0) / (width / size.height) - 1)).toBeLessThan(0.02);
    }
    const eyes = accessories.filter(({ accessory }) => accessory === 'eye');
    const compared = compare(input, {
      view: 'front',
      accessories: [{ id: 'eye', fromBottom: 0.5, gap: 0.5 }],
    });
    const [left, right] = eyes;
    if (!left || !right) throw new Error('目がない');
    expect(pieces.length).toBeGreaterThan(0);
    const height = itemOf(compared, 'accessories.eye.fromBottom').model ?? 0;
    expect(Math.abs(height - left.position[1] / size.height)).toBeLessThan(0.02);
    const gap = itemOf(compared, 'accessories.eye.gap').model ?? 0;
    const own = Math.abs(left.position[0] - right.position[0]) / size.width;
    expect(Math.abs(gap - own)).toBeLessThan(0.02);
  }
});

describe('差と手がかり', () => {
  it('比率が合えば、手がかりを出さず、絵で確かめるように伝える', () => {
    const compared = compare(dome(), PHOTO);
    expect(compared.items).toHaveLength(8);
    expect(hintsOf(compared)).toEqual([]);
    expect(compared.note).toContain('絵で確かめて');
  });

  it('3 段分高ければ「約 3 段」と出し、そのとおり直すと差が消える', () => {
    const tall = compare(dome({ straight: 11 }), PHOTO);
    const { difference, hint } = itemOf(tall, 'whole.width');
    expect(difference).toBeLessThan(-0.1);
    expect(hint).toContain('縦に長い');
    expect(hint).toContain('dome の増減のない段を、約 3 段減らす');
    // 目の高さの差は、高さを直せば消える。先に動かさせない
    expect(Math.abs(itemOf(tall, 'accessories.eye.fromBottom').difference ?? 0)).toBeGreaterThan(
      0.05,
    );
    expect(hintsOf(tall)).toEqual(['whole.width']);
    expect(tall.note).toContain('もう一度比べて');
    expect(tall.note).toContain('優先');
    expect(hintsOf(compare(dome({ straight: 11 - 3 }), PHOTO))).toEqual([]);

    const short = itemOf(compare(dome({ straight: 5 }), PHOTO), 'whole.width').hint;
    // 低い筒は端の丸みの割合が大きいので、1 段ずれることがある
    expect(short).toMatch(/dome の増減のない段を、約 [34] 段増やす/);
  });

  it('太すぎれば、いちばん太い段の目の数で出す', () => {
    const { model, hint = '' } = itemOf(
      compare(dome({ wide: 8, straight: 6 }), PHOTO),
      'whole.width',
    );
    const stitches = Number(/約 (\d+) 目減らす/.exec(hint)?.[1]);
    // 高さをそのままにして、48 目をその数だけ減らすと、写真の比になる
    const after = ((model ?? 0) * (48 - stitches)) / 48;
    expect(Math.abs(after - PHOTO.whole.width)).toBeLessThan(0.05);
  });

  it('目の高さは付ける段、間隔は angle で出し、そのとおり直すと差が消える', () => {
    const low = compare(dome({ eye: 11, angle: 40 }), PHOTO);
    // 間隔は、付ける段の太さでも変わるので、高さを直してから出す
    expect(hintsOf(low)).toEqual(['accessories.eye.fromBottom']);
    const height = itemOf(low, 'accessories.eye.fromBottom').hint ?? '';
    expect(height).toContain('約 2 段分上へ');
    const moved = Number(/から (\d+) 段目あたり/.exec(height)?.[1]);
    expect(moved).toBe(9);
    const wide = compare(dome({ eye: moved, angle: 40 }), PHOTO);
    const turned = Number(/から ±(\d+) /.exec(itemOf(wide, 'accessories.eye.gap').hint ?? '')?.[1]);
    expect(hintsOf(compare(dome({ eye: moved, angle: turned }), PHOTO))).toEqual([]);

    const high = itemOf(compare(dome({ eye: 7 }), PHOTO), 'accessories.eye.fromBottom').hint;
    expect(high).toContain('下へ');
  });

  it('部品の幅のずれを出す', () => {
    const { difference, hint } = itemOf(compare(dome({ ear: 3 }), PHOTO), 'parts.ear.width');
    expect(difference).toBeGreaterThan(0.05);
    expect(hint).toContain('ear が大きく見える');
  });

  it('いちばん太い所の高さは、まっすぐな所のどこと比べても差にしない', () => {
    const at = (widestFromBottom: number) =>
      itemOf(
        compare(dome(), { view: 'front', whole: { widestFromBottom } }),
        'whole.widestFromBottom',
      );
    for (const inside of [0.05, 0.25, 0.5]) expect(at(inside).hint).toBeUndefined();
    expect(at(0.95).hint).toContain('上へ');
  });

  it('その向きから見えないものは、比べずに、見えないと伝える', () => {
    const { items = [] } = compare(dome(), {
      view: 'back',
      accessories: [{ id: 'eye', fromBottom: 0.46, gap: 0.42 }],
    });
    expect(items.map(({ model }) => model)).toEqual([null, null]);
    for (const { hint } of items) expect(hint).toContain('見え');
  });

  it('全体に入れずに測った飾りを、without で外せる', () => {
    const string = {
      id: 'string',
      name: 'ひも',
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'none',
      rounds: times(8, sc(4)),
      placements: [{ to: 'dome', round: 1, angle: 0 }],
    };
    const input = dome({ extra: [string] });
    expect(hintsOf(compare(input, PHOTO))).toContain('whole.width');
    expect(hintsOf(compare(input, { ...PHOTO, without: ['string'] }))).toEqual([]);
    const without = ['dome', 'base', 'ear', 'string'];
    expect(compare(input, { ...PHOTO, without })).not.toHaveProperty('items');
  });

  it('どの向き・どの比率でも、名前を文に混ぜず、数は有限', () => {
    for (const input of [dome(), bear]) {
      const { parts, accessories } = read(input);
      for (const view of ['front', 'side', 'back']) {
        for (const value of [0.01, 0.5, 1]) {
          const compared = compare(input, {
            view,
            whole: { width: value * 20, widestFromBottom: value },
            parts: parts.map(({ id }) => ({ id, width: value, height: value })),
            accessories: accessories.map(({ id }) => ({ id, fromBottom: value, gap: value })),
          });
          const text = JSON.stringify(compared);
          for (const { name } of [...parts, ...accessories]) expect(text).not.toContain(`"${name}`);
          expect(text).not.toContain('ひみつの名前');
          expect(text).not.toMatch(/NaN|Infinity|undefined/);
        }
      }
    }
  });
});

describe('まぎらわしい形', () => {
  const part = (id: string, rounds: object[], more: object = {}) => ({
    id,
    name: id,
    start: { type: 'ring' },
    mode: 'spiral',
    stuffing: 'firm',
    rounds,
    ...more,
  });
  const work = (...parts: object[]) => ({ ...dome(), parts, accessories: [] });
  const ball = (wide: number, straight: number) => [
    ...disc(wide),
    ...times(straight, sc(6 * wide)),
    ...Array.from({ length: wide - 2 }, (_, i) =>
      round({ repeat: 6, ops: [{ st: 'sc', n: wide - 2 - i }, { st: 'dec' }] }),
    ),
  ];
  /** `input` を正面から撮った写真を、間違えずに読んだ値 */
  const readPhoto = (input: { parts: object[] }) => {
    const ids = read(input).parts.map(({ id }) => id);
    const all = compare(input, {
      view: 'front',
      whole: { width: 1 },
      parts: ids.map((id) => ({ id, width: 1, height: 1 })),
    });
    const of = (name: string) => Math.min(1, itemOf(all, name).model ?? 1);
    return {
      view: 'front',
      whole: { width: itemOf(all, 'whole.width').model },
      parts: ids.map((id) => ({
        id,
        width: of(`parts.${id}.width`),
        height: of(`parts.${id}.height`),
      })),
    };
  };
  const hintText = ({ items = [] }: Comparison) => items.map(({ hint = '' }) => hint).join('\n');

  it('腕だけが長ければ、合っている胴は直させない', () => {
    const withArms = (length: number) =>
      work(
        part('body', ball(7, 8)),
        part('arm', [...disc(2), ...times(length, sc(12))], {
          placements: [-90, 90].map((angle) => ({ to: 'body', round: 10, angle })),
        }),
      );
    const text = hintText(compare(withArms(12), readPhoto(withArms(8))));
    expect(text).toContain('arm の増減のない段を、約 4 段減らす');
    expect(text).not.toContain('body');
  });

  it('頭だけが短ければ、いちばん高い胴ではなく、頭を直させる', () => {
    const snowman = (straight: number) =>
      work(
        part('body', ball(8, 8)),
        part('head', ball(6, straight), { placements: [{ to: 'body', round: 22, angle: 0 }] }),
      );
    const text = hintText(compare(snowman(2), readPhoto(snowman(6))));
    expect(text).toMatch(/head の増減のない段を、約 [34] 段増やす/);
    expect(text).not.toContain('body');
  });

  it('同じ太さの底も、一緒に直すように伝える', () => {
    const base = part('base', disc(8), {
      stuffing: 'none',
      placements: [{ to: 'dome', round: 16, angle: 0, attach: 'start' }],
    });
    const input = work(part('dome', [...disc(8), ...times(8, sc(48))], { top: 'start' }), base);
    const text = hintText(compare(input, { view: 'front', whole: { width: 0.94 } }));
    expect(text).toMatch(/dome・base のいちばん太い所/);
  });

  it('横から線に見える平らな部品も、全体の幅に入れる', () => {
    const stand = part('stand', disc(9), {
      stuffing: 'none',
      placements: [{ to: 'body', round: 1, angle: 0 }],
    });
    const input = work(part('body', ball(5, 8)), stand);
    const { size } = assemblePattern(read(input), { stitches: false });
    const measured = { view: 'front', whole: { width: 1 }, parts: [{ id: 'stand', width: 1 }] };
    const compared = compare(input, measured);
    const model = itemOf(compared, 'whole.width').model ?? 0;
    expect(Math.abs(model / (size.width / size.height) - 1)).toBeLessThan(0.05);
    expect(itemOf(compared, 'parts.stand.width').model).toBeCloseTo(1, 1);
  });

  it('高さの変わらない段が続くときは、近い段へ動かさせ、部品の陰に入れない', () => {
    const snout = (eye: number) => ({
      ...work(
        part('body', ball(7, 8)),
        part('snout', [...disc(4), ...times(4, sc(24))], {
          placements: [{ to: 'body', round: 11, angle: 0 }],
        }),
      ),
      accessories: [
        {
          ...dome().accessories[0],
          placements: [-40, 40].map((angle) => ({ to: 'snout', round: eye, angle })),
        },
      ],
    });
    const item = 'accessories.eye.fromBottom';
    const at = (eye: number, fromBottom: number) =>
      itemOf(
        compare(snout(eye), { view: 'front', accessories: [{ id: 'eye', fromBottom }] }),
        item,
      );
    const photo = at(6, 0.5).model ?? 0;
    const moved = Number(/から (\d+) 段目あたり/.exec(at(3, photo).hint ?? '')?.[1]);
    expect(moved).toBeGreaterThan(3);
    const after = at(moved, photo);
    expect(after.model).not.toBeNull();
    expect(after.hint).toBeUndefined();
  });

  it('ない段を減らさせず、円の目の数で縦横の比を変えさせない', () => {
    const flat = compare(work(part('body', ball(7, 1))), { view: 'front', whole: { width: 1.8 } });
    expect(hintText(flat)).toContain('増減のない段は 1 段だけ');
    const plate = compare(work(part('plate', disc(8))), { view: 'front', whole: { width: 0.75 } });
    expect(hintText(plate)).toContain('長円');
    expect(hintText(plate)).not.toContain('目減らす');
  });

  it('差が残っているのに手がかりがないときと、比べる項目がないときは、そう伝える', () => {
    const tall = [...disc(4), ...times(3, round({ st: 'tr', n: 24 }))];
    const at = (angle: number) => ({ to: 'body', round: 6, angle });
    const input = {
      ...work(part('body', tall)),
      accessories: [{ ...dome().accessories[0], placements: [at(-25), at(25)] }],
    };
    const model = itemOf(
      compare(input, { view: 'front', accessories: [{ id: 'eye', fromBottom: 0.5 }] }),
      'accessories.eye.fromBottom',
    ).model;
    const accessories = [{ id: 'eye', fromBottom: (model ?? 0) - 0.08 }];
    const compared = compare(input, { view: 'front', accessories });
    expect(hintsOf(compared)).toEqual([]);
    expect(compared.note).toContain('誤差より大きい差');
    expect(compare(dome(), { view: 'front' }).note).toContain('比べる項目がありません');
  });
});

describe('edit_pattern', () => {
  let client: Connected;
  let workId: string;
  beforeEach(async () => {
    const server = new Server();
    workId = (await server.person('a@example.com').create()).id;
    client = await connect(server, (await tokenOf(server, 'a@example.com', 'write')).secret);
  });
  const edit = (pattern: unknown, more: object, base = 0) =>
    call(client, 'edit_pattern', {
      workId,
      base,
      reason: '写真に合わせた',
      changes: [{ action: 'set_pattern', pattern }],
      ...more,
    });
  type Edited = { saved: boolean; comparison?: Comparison };

  it('試し計算でも保存でも同じ比較を返す。省けば、ほかの結果は変わらない', async () => {
    const tried = (await edit(dome({ straight: 11 }), { dryRun: true, measured: PHOTO })) as Edited;
    expect(itemOf(tried.comparison ?? { view: 'front', note: '' }, 'whole.width').hint).toContain(
      '約 3 段',
    );
    const { comparison, ...rest } = tried;
    expect(await edit(dome({ straight: 11 }), { dryRun: true })).toEqual(rest);
    expect(await count('pattern_versions')).toBe(0);

    const saved = (await edit(dome({ straight: 11 }), { measured: PHOTO })) as Edited;
    expect(saved).toMatchObject({ saved: true, comparison });
    const stored = await call(client, 'get_pattern', { workId });
    expect(JSON.stringify(stored)).not.toContain('widestFromBottom');
  });

  it('いまの版は、dryRun と measured がそろうときだけ、そのまま比べられる', async () => {
    await edit(dome(), {});
    const changes = [{ action: 'restore_version', version: 1 }];
    const tried = (await edit(null, { changes, dryRun: true, measured: PHOTO }, 1)) as Edited;
    expect(hintsOf(tried.comparison ?? { view: 'front', note: '' })).toEqual([]);
    for (const more of [{ dryRun: true }, { measured: PHOTO }]) {
      expect(await edit(null, { changes, ...more }, 1)).toMatchObject({ isError: true });
    }
    expect(await count('pattern_versions')).toBe(1);
  });

  it('編み図にない ID・同じ ID・範囲の外の数・知らない欄は、保存せずに断る', async () => {
    const one = { id: 'eye', gap: 0.4 };
    const wrong: [object, string][] = [
      [{ parts: [{ id: 'tail', width: 0.2 }] }, 'dome / base / ear'],
      [{ parts: [{ id: 'constructor', width: 0.2 }] }, 'constructor'],
      [{ without: ['tail'] }, 'measured.without'],
      [{ accessories: [{ id: 'dome', gap: 0.2 }] }, 'あるのは eye'],
      [{ accessories: [one, one] }, '2 つ'],
      [{ whole: { width: 0 } }, 'width'],
      [{ whole: { width: 200 } }, 'width'],
      [{ whole: { widestFromBottom: 1.2 } }, 'widestFromBottom'],
      [{ parts: [{ id: 'ear', height: -0.1 }] }, 'height'],
      [{ parts: [{ id: 'ear', heightMm: 20 }] }, '知らない欄'],
      [{ parts: Array.from({ length: 41 }, () => ({ id: 'ear' })) }, 'parts'],
      [{ view: 'top' }, 'view'],
    ];
    for (const [more, text] of wrong) {
      const measured = { view: 'front', ...more };
      const result = await edit(dome(), { measured });
      expect(result).toMatchObject({ isError: true });
      expect(JSON.stringify(result)).toContain(text);
    }
    expect(await count('pattern_versions')).toBe(0);
  });

  it('作品全体を組み立てない大きさでは、比べられないと伝える', async () => {
    const extra = [{ ...dome().parts[1], id: 'long', rounds: times(190, sc(6)), placements: [] }];
    const large = dome({ extra });
    const tried = (await edit(large, { dryRun: true, measured: PHOTO })) as Edited;
    expect(tried.comparison).not.toHaveProperty('items');
    expect(tried.comparison?.note).toContain('比べられません');
    // ID は、大きくても確かめる
    const measured = { view: 'front', without: ['tail'] };
    expect(await edit(large, { dryRun: true, measured })).toMatchObject({ isError: true });
  });
});
