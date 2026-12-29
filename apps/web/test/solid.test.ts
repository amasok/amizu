import type { Photo } from '@amizu/contract';
import { assemblePattern, type Pattern, parsePattern, ringPoint, shapePart } from '@amizu/pattern';
import {
  type BufferGeometry,
  DoubleSide,
  InstancedMesh,
  type Material,
  Raycaster,
  Vector3,
} from 'three';
import { describe, expect, it, vi } from 'vitest';
import { bear, motif } from '../../../packages/pattern/test/samples.ts';
import { surfaceGeometry } from '../src/solid/geometry.ts';
import {
  calculatedText,
  jointsOf,
  lineOf,
  noticesOf,
  photoNames,
  placeLabels,
  sortPhotos,
} from '../src/solid/labels.ts';
import { buildModel, type Mode, onlyPart } from '../src/solid/model.ts';
import { createStage, drawOnce, type Renderer } from '../src/solid/stage.ts';
import { describeStitch, glyphsOf, marksIn } from '../src/solid/symbols.ts';
import { between, clampLook, DIRECTIONS, distanceFor, frameOf, whole } from '../src/solid/views.ts';

const read = (input: unknown): Pattern => {
  const parsed = parsePattern(input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.pattern;
};
const BEAR = read(bear);
const MOTIF = read(motif);
const modelOf = (pattern: Pattern) => buildModel(pattern, assemblePattern(pattern));
const meshesOf = (model: ReturnType<typeof modelOf>) =>
  model.root.children.filter((child): child is InstancedMesh => child instanceof InstancedMesh);

/** 描いた回数を数えるだけの道具と、手で進める時計 */
const setUp = (pattern = BEAR) => {
  const calls = { render: 0, dispose: 0, lose: 0 };
  const renderer: Renderer = {
    setPixelRatio: () => undefined,
    setSize: () => undefined,
    render: () => (calls.render += 1),
    dispose: () => (calls.dispose += 1),
    forceContextLoss: () => (calls.lose += 1),
  };
  const waiting = new Map<number, (time: number) => void>();
  let next = 1;
  const model = modelOf(pattern);
  const stage = createStage({
    renderer,
    model,
    look: DIRECTIONS.front,
    clock: {
      request: (callback) => {
        waiting.set(next, callback);
        return next++;
      },
      cancel: (id) => waiting.delete(id),
    },
    onDraw: () => undefined,
  });
  /** 頼まれた分だけ描く */
  const tick = (time: number) => {
    const callbacks = [...waiting.values()];
    waiting.clear();
    for (const callback of callbacks) callback(time);
  };
  return { stage, model, calls, waiting, tick };
};

describe('立体を見る向き', () => {
  it('写真の方向に合わせる。側面は、正面が右を向く', () => {
    const { stage } = setUp();
    stage.resize(400, 400, 1);
    // 作品の正面 (z の手前) と背中を、画面の座標で比べる
    const [min, max] = [assemblePattern(BEAR).bounds.min, assemblePattern(BEAR).bounds.max];
    const y = (min[1] + max[1]) / 2;
    const at = () => [stage.locate([0, y, 40], null).x, stage.locate([0, y, -40], null).x] as const;
    stage.turnTo(DIRECTIONS.side, false);
    stage.resize(400, 400, 1);
    const [face, back] = at();
    expect(face).toBeGreaterThan(back + 50);
    stage.turnTo(DIRECTIONS.back, false);
    stage.resize(400, 400, 1);
    expect(stage.locate([20, y, 0], null).x).toBeLessThan(200);
    // 真上から見ると、正面が画面の下
    stage.turnTo(DIRECTIONS.top, false);
    stage.resize(400, 400, 1);
    expect(stage.locate([0, y, 40], null).y).toBeGreaterThan(stage.locate([0, y, -40], null).y);
  });

  it('真上を越えず、全体が見えている間は動かず、近いほうに回る', () => {
    const look = clampLook({ yaw: 9, pitch: 9, zoom: 0.1, x: 50, y: -50 }, 100);
    expect(look).toEqual({ yaw: 9, pitch: Math.PI / 2, zoom: 1, x: 0, y: -0 });
    expect(clampLook({ yaw: 0, pitch: 0, zoom: 2, x: 999, y: 0 }, 100).x).toBe(50);
    const from = { ...whole(DIRECTIONS.front), yaw: 3 };
    expect(between(from, { ...from, yaw: -3 }, 1).yaw).toBeCloseTo(2 * Math.PI - 3);
  });

  it('縦長の画面では、横が収まるまで離れる', () => {
    const frame = frameOf({ min: [-50, 0, -10], max: [50, 60, 10] });
    expect(frame.center).toEqual([0, 30, 0]);
    expect(distanceFor(frame, 0.3, 0.5)).toBeGreaterThan(distanceFor(frame, 0.3, 1));
  });
});

describe('描き直しと片付け', () => {
  it('変わったときだけ描き、動き終わると止まる', () => {
    const { stage, calls, waiting, tick } = setUp();
    stage.resize(300, 300, 1);
    expect([calls.render, waiting.size]).toEqual([1, 0]);
    stage.turnBy(10, 0);
    stage.zoomBy(2);
    expect(waiting.size).toBe(1);
    tick(0);
    expect([calls.render, waiting.size]).toEqual([2, 0]);
    stage.turnTo(DIRECTIONS.back, true);
    tick(0);
    tick(100);
    expect(waiting.size).toBe(1);
    tick(1_000);
    expect([calls.render, waiting.size]).toEqual([5, 0]);
    expect(stage.look()).toMatchObject({ pitch: DIRECTIONS.back.pitch, zoom: 1 });
    // もうその向きなら、動かさない
    stage.turnTo(DIRECTIONS.back, false);
    tick(1_100);
    expect(waiting.size).toBe(0);
  });

  it('大きさが分かるまでは描かない', () => {
    const { stage, calls, tick } = setUp();
    stage.show('part', null);
    tick(0);
    expect(calls.render).toBe(0);
  });

  it('閉じると、頼んだ描き直しをやめ、作った GPU の資源を全部放す', () => {
    const { stage, model, calls, waiting, tick } = setUp();
    stage.resize(300, 300, 1);
    for (const mode of ['yarn', 'part', 'symbol'] satisfies Mode[]) stage.show(mode, 'ear');
    tick(0);
    const meshes = meshesOf(model);
    const parts = new Set<BufferGeometry | Material | InstancedMesh>(
      meshes.flatMap((mesh): (BufferGeometry | Material | InstancedMesh)[] => [
        mesh,
        mesh.geometry,
        mesh.material as Material,
      ]),
    );
    const freed = vi.fn();
    for (const part of parts) {
      (part as BufferGeometry).addEventListener('dispose', () => {
        freed(part);
      });
    }
    stage.turnTo(DIRECTIONS.side, true);
    stage.dispose();
    expect(new Set(freed.mock.calls.flat())).toEqual(parts);
    expect(calls).toMatchObject({ dispose: 1, lose: 1 });
    expect(waiting.size).toBe(0);
    stage.turnBy(5, 5);
    expect(waiting.size).toBe(0);
  });

  it('1 枚だけ描くときも、向きを決めて 1 回で描く', () => {
    const { calls } = setUp();
    const render = vi.fn();
    drawOnce(
      {
        setPixelRatio: () => undefined,
        setSize: () => undefined,
        render,
        dispose: () => undefined,
        forceContextLoss: () => undefined,
      },
      modelOf(MOTIF),
      DIRECTIONS.front,
      200,
    );
    expect(render).toHaveBeenCalledTimes(1);
    expect(calls.render).toBe(0);
  });
});

describe('立体の中身', () => {
  const shown = (model: ReturnType<typeof modelOf>) =>
    meshesOf(model).filter(({ visible }) => visible).length;

  it('目の数だけ並べ、見せ方で入れ替える', () => {
    const model = modelOf(BEAR);
    model.show('yarn', null);
    const stitches = meshesOf(model).reduce((max, { count }) => Math.max(max, count), 0);
    expect(stitches).toBe(assemblePattern(BEAR).shapes[0]?.stitchCount);
    const before = shown(model);
    model.show('symbol', null);
    expect(shown(model)).not.toBe(before);
    model.show('yarn', null);
    expect(shown(model)).toBe(before);
    for (const mesh of meshesOf(model)) {
      expect(mesh.instanceMatrix.array.every(Number.isFinite)).toBe(true);
      expect(mesh.geometry.getAttribute('position').array.every(Number.isFinite)).toBe(true);
      expect(mesh.geometry.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
    }
  });

  it('正面から押すと、部品と目が分かる。何もない所では null', () => {
    const model = modelOf(BEAR);
    const assembly = assemblePattern(BEAR);
    model.root.updateMatrixWorld(true);
    const body = assembly.pieces.find(({ part }) => part === 'body');
    const y = (body?.position[1] ?? 0) + 30;
    const hit = model.hit(new Raycaster(new Vector3(0, y, 500), new Vector3(0, 0, -1)));
    expect(assembly.pieces[hit?.piece ?? -1]?.part).toBe('body');
    expect(hit?.point[2]).toBeGreaterThan(0);
    const shape = assembly.shapes[1];
    if (!shape || hit?.stitch == null) throw new Error('目がない');
    expect(describeStitch(shape, hit.stitch)).toEqual({
      where: expect.stringMatching(/^[5-9] 段目、1[4-7] 目め$/) as string,
      how: '細編み',
    });
    expect(model.hit(new Raycaster(new Vector3(500, y, 500), new Vector3(0, 0, -1)))).toBeNull();
  });

  it('付属品の分も、見える範囲に入れる', () => {
    const ring = {
      id: 'ring',
      kind: 'ring' as const,
      name: 'リング',
      sizeMm: 30,
      placements: [{ to: 'head', round: 1, angle: 0 }],
    };
    const pattern = read({ ...bear, accessories: [ring] });
    const { bounds } = modelOf(pattern);
    expect(bounds.max[1]).toBeGreaterThan(assemblePattern(pattern).bounds.max[1] + 20);
  });

  it('記号は、増し目の 2 目を 1 つの V に、減らし目を逆の V にする', () => {
    const head = shapePart(BEAR, 'head');
    if (!head) throw new Error('頭がない');
    const counts = Object.fromEntries(
      glyphsOf(BEAR, head).map(({ glyph, scales }) => [glyph.mark, scales.length]),
    );
    // 6 目ずつ増やす段が 5 つ、減らす段が 3 つ
    expect(counts).toMatchObject({ inc: 30, dec: 18 });
    expect(marksIn([head])).toEqual(['sc', 'inc', 'dec']);
    const flower = shapePart(MOTIF, 'flower');
    expect(flower && marksIn([flower])).toEqual(['ch', 'sc', 'dc']);
  });

  it('山のある段の面は、絵と寸法に使う輪郭と重なる。目と記号も、その上に並ぶ', () => {
    const hill = [
      { st: 'sl', n: 1 },
      {
        same: [
          { st: 'dc', n: 1 },
          { st: 'tr', n: 2 },
          { st: 'dc', n: 1 },
        ],
      },
    ];
    const pattern = read({
      ...motif,
      parts: [
        {
          ...motif.parts[0],
          start: { type: 'ring' },
          rounds: [
            { yarn: 'A', ops: [{ st: 'sc', n: 8 }] },
            { yarn: 'A', ops: [{ st: 'sc', n: 8 }] },
            { yarn: 'A', ops: [{ repeat: 4, ops: hill }] },
          ],
        },
      ],
    });
    const shape = shapePart(pattern, 'flower');
    if (shape?.form !== 'tube' || !shape.stitches) throw new Error('輪に編む部品ではない');
    const edge = shape.rings.at(-1);
    if (edge === undefined) throw new Error('輪がない');
    expect(edge.lobes).toBeDefined();
    const around = 48;
    const geometry = surfaceGeometry(shape, {
      offset: 0,
      around,
      seam: 0.75,
      paint: () => [1, 1, 1],
    });
    const points = geometry.getAttribute('position');
    const normals = geometry.getAttribute('normal');
    const last = points.count - 2 * (around + 1);
    const aways: number[] = [];
    for (let j = 0; j <= around; j += 1) {
      const at = last + 2 * j + 1;
      const { x, y, z } = ringPoint(edge, j / around);
      expect(points.getX(at)).toBeCloseTo(x, 3);
      expect(points.getY(at)).toBeCloseTo(y, 3);
      expect(points.getZ(at)).toBeCloseTo(z, 3);
      const normal = [normals.getX(at), normals.getY(at), normals.getZ(at)];
      expect(Math.hypot(...normal)).toBeCloseTo(1, 3);
      aways.push(Math.hypot(x, z));
    }
    expect(Math.max(...aways) - Math.min(...aways)).toBeGreaterThan(5);
    // 縁より外へ離れた記号はない
    for (const { positions } of glyphsOf(pattern, shape)) {
      for (let i = 0; i < positions.length; i += 3) {
        const [x = 0, , z = 0] = positions.slice(i, i + 3);
        expect(Math.hypot(x, z)).toBeLessThan(Math.max(...aways));
      }
    }
  });

  it('段と個数が多くても、面の数と、隠れた印を調べる手間を抑える', () => {
    const rounds = Array.from({ length: 200 }, () => ({ yarn: 'A', ops: [{ st: 'sc', n: 6 }] }));
    const [body] = bear.parts.filter(({ id }) => id === 'body');
    const at = (to: string, i: number) => ({ to, round: (i % 13) + 1, angle: (i * 7) % 180 });
    const crowd = (id: string, to: string) => ({
      id,
      name: id,
      start: { type: 'ring' },
      mode: 'spiral',
      stuffing: 'none',
      rounds,
      placements: Array.from({ length: 25 }, (_, i) => at(to, i)),
    });
    const pattern = read({
      ...bear,
      parts: [body, crowd('p', 'body'), crowd('q', 'p')],
      accessories: [],
    });
    const assembly = assemblePattern(pattern);
    expect(assembly.pieces.length).toBeGreaterThan(600);
    expect(jointsOf(pattern, assembly, 'q')).toHaveLength(30);

    const model = buildModel(pattern, assembly);
    const triangles = meshesOf(model)
      .filter(({ material }) => (material as Material).side === DoubleSide)
      .reduce((sum, { geometry, count }) => sum + ((geometry.index?.count ?? 0) / 3) * count, 0);
    expect(triangles).toBeLessThan(6_000_000);

    const intersect = vi.spyOn(Raycaster.prototype, 'intersectObject');
    const effort = { left: 100_000 };
    for (const { point, except } of jointsOf(pattern, assembly, 'q')) {
      const origin = new Vector3(0, 60, 5_000);
      const way = new Vector3(...point).sub(origin).normalize();
      model.isHidden(new Raycaster(origin, way), point, except, effort);
    }
    const checked = intersect.mock.calls.reduce(
      (sum, [mesh]) =>
        sum + ((mesh as unknown as { geometry: BufferGeometry }).geometry.index?.count ?? 0) / 3,
      0,
    );
    intersect.mockRestore();
    expect(checked).toBeGreaterThan(0);
    expect(checked).toBeLessThan(125_000);
    // 使い切ったら、調べずに隠れたことにする
    const front = new Raycaster(new Vector3(0, 30, 5_000), new Vector3(0, 0, -1));
    expect(model.isHidden(front, [0, 30, -5_000], null, { left: 0 })).toBe(true);
  });

  it('手前に部品のある点だけを、隠れたことにする', () => {
    const model = modelOf(BEAR);
    const ray = new Raycaster(new Vector3(0, 40, 500), new Vector3(0, 0, -1));
    const isHidden = (z: number) => model.isHidden(ray, [0, 40, z], null, { left: 100_000 });
    expect([isHidden(200), isHidden(-200)]).toEqual([false, true]);
  });

  it('部品 1 つだけを、付ける相手なしで組み立てる', () => {
    const { pieces, accessories } = assemblePattern(onlyPart(BEAR, 'ear'));
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({ part: 'ear', anchor: null });
    expect(accessories).toEqual([]);
  });

  it('部品だけの立体も、土台なら上下の指定に従い、付ける部品では使わない', () => {
    const turned = (id: string) => {
      const parts = BEAR.parts.map((part) => ({ ...part, top: 'start' as const }));
      const alone = (from: Pattern) => assemblePattern(onlyPart(from, id)).pieces[0]?.quaternion;
      return [alone(read({ ...BEAR, parts })), alone(BEAR)];
    };
    const [ear, plainEar] = turned('ear');
    expect(ear).toEqual(plainEar);
    const [body, plainBody] = turned('body');
    expect(body).not.toEqual(plainBody);
  });
});

describe('立体のまわりの文', () => {
  it('計算した寸法を、約を付けて出す', () => {
    expect(calculatedText({ height: 97.6, width: 62.2, depth: 58 }).replaceAll('\u00a0', ' ')).toBe(
      '高さ 約 98、幅 約 62、奥行き 約 58 mm',
    );
  });

  it('付けた所の印は、選ばなければ部品ごとに 1 つ、選べばその部品の全部', () => {
    const assembly = assemblePattern(BEAR);
    expect(jointsOf(BEAR, assembly, null).map(({ text }) => text)).toEqual(
      expect.arrayContaining(['頭と胴 13 段目', '耳 5 段目、40 度']),
    );
    expect(jointsOf(BEAR, assembly, null)).toHaveLength(5);
    expect(jointsOf(BEAR, assembly, 'ear')).toHaveLength(2);
    expect(jointsOf(BEAR, assembly, 'body')).toEqual([]);
  });

  it('文は左右の端に出し、重なる文と、隠れた印は出さない', () => {
    const mark = (key: string, x: number, y: number, isHidden = false) => ({
      key,
      text: '耳 5 段目、40 度',
      x,
      y,
      isHidden,
    });
    const spots = placeLabels(
      [mark('a', 180, 60), mark('b', 185, 70), mark('c', 185, 65), mark('d', 100, 200, true)],
      390,
      400,
    );
    expect(spots.map(({ key }) => key)).toEqual(['a', 'b', 'c']);
    // 2 つ目は反対の側に出し、3 つ目はどちらにも出せない
    expect(spots.map(({ label }) => label !== null)).toEqual([true, true, false]);
    const [a, b] = spots;
    expect(a?.label?.x).toBe(8);
    expect(b?.label && b.label.x + b.label.width).toBe(382);
    expect(a && lineOf(a)?.width).toBeGreaterThan(0);
  });

  it('省いた所を知らせる。省いていなければ何も出さない', () => {
    const assembly = assemblePattern(BEAR);
    expect(noticesOf(assembly)).toEqual([]);
    const notices = noticesOf({
      ...assembly,
      detail: 'surface',
      omitted: { pieces: 1_200, accessories: 3 },
    });
    expect(notices[0]).toContain('輪郭だけ');
    expect(notices[1]).toContain('部品 1,200 個と、付属品 3 個は描いていません');
  });

  it('写真は正面から順に並べ、同じ方向には番号を付ける', () => {
    const photos = (['other', 'side', 'front', 'side'] as const).map((view, i): Photo => ({
      id: String(i),
      view,
      note: '',
      marks: {},
    }));
    const sorted = sortPhotos(photos);
    expect(photoNames(sorted)).toEqual(['正面', '側面 1', '側面 2', 'その他']);
  });
});
