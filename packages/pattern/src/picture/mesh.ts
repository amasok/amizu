import type { Accessory, Op, Part, Pattern } from '../schema.ts';
import type { Assembly } from '../shape3d/assemble.ts';
import { ringFacing, ringPoint, rowPoint, seamOf, type PartShape } from '../shape3d/part.ts';
import type { Ring } from '../shape3d/profile.ts';

/**
 * 輪を積んだ閉じた面。輪 `i` と `i + 1` の間が、帯 `i`。
 * 輪は、進む向きを上にして見たときに、右 (x) から手前 (z) へ回る。だから、外の面がいつも同じ向きに回る
 */
export type Mesh = {
  loops: number;
  /** 1 つの輪の点の数 */
  around: number;
  /** 1 点に x・y・z の 3 つ */
  points: Float32Array;
  normals: Float32Array;
  /** 帯の 1 区切りごとの、色の番号 */
  colors: Uint8Array;
  /** 帯ごとの面の種類 */
  kinds: Uint8Array;
};
export const FACE = {
  smooth: 0,
  /** 編んだ段。段の筋を付ける */
  round: 1,
  /** 編み地の内側の面。暗くする */
  inside: 2,
  /** 描かない。縫い合わせた縁の先は、相手の面がふさぐ */
  hidden: 3,
} as const;

/** 広がった口とみなす太さ (いちばん太い所に対する割合)。これより細い端は、絞って閉じたことにする */
const OPEN = 0.3;

/** 輪郭の 1 点。`out` は面の外の向きの横の成分、`up` は縦の成分。`inset` だけ内側へ寄せる */
type Station = {
  ring: Ring;
  inset: number;
  out: number;
  up: number;
  /** 場所ごとに向きが違う輪だけが持つ、前後の輪。`side` が -1 なら、編み地の内側の面 */
  between?: { before: Ring; after: Ring; side: 1 | -1 };
};
/** `rounds` は、帯ごとの段の番号 (0 から)。端をふさぐ帯は、隣の段 */
type Built = { mesh: Mesh; rounds: number[] };

/**
 * 山や張り出しのある部品で、輪を何倍に細かく分けるか。輪郭の点の半分か同じだけを使い、
 * 山の先が、分ける点の間に落ちないようにする
 */
export const finenessOf = (shape: PartShape): number => {
  if (shape.form === 'sheet') return 1;
  const lobes = shape.rings.find((ring) => ring.lobes)?.lobes;
  return lobes === undefined ? 1 : lobes.out.length / 24;
};

/** 見える口があれば、編み地の内側の面も描く */
export const openEnds = (
  { placements, stuffing }: Part,
  shape: PartShape,
): { start: boolean; finish: boolean } => {
  if (shape.form === 'sheet') return { start: false, finish: false };
  const { rings, sewn } = shape;
  const wide = Math.max(...rings.map(({ radius }) => radius));
  const limit = (stuffing === 'none' ? 0.02 : OPEN) * wide;
  const isOpen = (end: 'start' | 'finish') => {
    if (sewn?.[end] === 'hollow') return true;
    // 相手に縫い付けた端は、外から見えない
    const isSewn =
      placements.length > 0 && placements.every(({ attach = 'finish' }) => attach === end);
    return !isSewn && !sewn?.[end] && (rings.at(end === 'start' ? 0 : -1)?.radius ?? 0) > limit;
  };
  return { start: isOpen('start'), finish: isOpen('finish') };
};

/**
 * 部品 1 つの面。`colorOf` は、糸の ID から色の番号を引く。
 * `stride` が 2 以上なら、その数の段をまとめて 1 つの帯にする
 */
export const partMesh = (
  part: Part,
  shape: PartShape,
  { around, stride }: { around: number; stride: number },
  colorOf: (yarn: string) => number,
): Mesh => {
  const last = part.rounds.length;
  const picks = Array.from({ length: Math.ceil(last / stride) + 1 }, (_, i) =>
    Math.min(i * stride, last),
  );
  const built =
    shape.form === 'tube'
      ? tubeMesh(shape, picks, around, openEnds(part, shape))
      : sheetMesh(shape, picks, around);
  paint(built, part, shape.form === 'tube', colorOf);
  return built.mesh;
};

/** 面の細かさ。CPU 時間に収めるため、面が多ければ粗くする */
const DETAIL = {
  /** 部品の輪を何角形で描くか。面の数が `faces` を超えなければ、細かいほうを使う */
  around: [24, 16, 12, 8],
  faces: 6_000,
  /** いちばん粗い輪でもこれを超えるなら、段をまとめる */
  mostFaces: 10_000,
} as const;

/** `shapes` と同じ順の、部品ごとの面 */
export const partMeshes = (
  pattern: Pattern,
  { shapes, pieces }: Pick<Assembly, 'shapes' | 'pieces'>,
  colorOf: (yarn: string) => number,
): (Mesh | undefined)[] => {
  const bands = shapes.map((shape, i) => {
    const part = pattern.parts[i];
    if (part === undefined) return 0;
    const { start, finish } = openEnds(part, shape);
    return part.rounds.length * (start || finish ? 2 : 1) * finenessOf(shape);
  });
  const total = pieces.reduce((sum, { shape }) => sum + (bands[shape] ?? 0), 0);
  const around = DETAIL.around.find((sides) => sides * total <= DETAIL.faces) ?? 8;
  const stride = Math.max(1, Math.ceil((around * total) / DETAIL.mostFaces));
  return shapes.map((shape, i) => {
    const part = pattern.parts[i];
    return part && partMesh(part, shape, { around: around * finenessOf(shape), stride }, colorOf);
  });
};

const emptyMesh = (loops: number, around: number): Mesh => ({
  loops,
  around,
  points: new Float32Array(loops * around * 3),
  normals: new Float32Array(loops * around * 3),
  colors: new Uint8Array((loops - 1) * around),
  kinds: new Uint8Array(loops - 1),
});

/** 帯ごとの段。まとめた段では、真ん中の段の色にする */
const roundsBetween = (picks: readonly number[]) =>
  picks.slice(1).map((pick, i) => {
    const before = picks[i] ?? 0;
    return before + ((pick - before) >> 1);
  });

/**
 * 縫い合わせた縁から `steps` 本目の輪の、内側の面へ寄せる割合。縁では 2 枚の外側の面が重なるので、
 * 厚みの分だけ寄せると、内側の面が相手の面を突き抜ける
 */
const insetAt = (steps: number) => [0, 0.4][steps] ?? 1;

const tubeMesh = (
  { rings, thickness, sewn }: PartShape & { form: 'tube' },
  picks: readonly number[],
  around: number,
  open: { start: boolean; finish: boolean },
): Built => {
  const end = rings.length - 1;
  const outer = picks.flatMap((i): Station[] => {
    const [ring, before, after] = [
      rings[i],
      rings[Math.max(0, i - 1)],
      rings[Math.min(end, i + 1)],
    ];
    if (!ring || !before || !after) return [];
    const [dr, dy] = [after.radius - before.radius, after.y - before.y];
    const length = Math.sqrt(dr * dr + dy * dy);
    const [out, up] = length > 1e-6 ? [dy / length, -dr / length] : [1, 0];
    const isUneven = ring.lobes ?? before.lobes ?? after.lobes;
    const between = { before, after, side: 1 as const };
    return [{ ring, inset: 0, out, up, ...(isUneven && { between }) }];
  });
  const last = outer.length - 1;

  const stations = [...outer];
  const rounds = roundsBetween(picks);
  const kinds: number[] = rounds.map(() => FACE.round);
  const cap = (station: Station | undefined, up: number): Station => ({
    ring: { y: station?.ring.y ?? 0, radius: 0, straight: station?.ring.straight ?? 0 },
    inset: 0,
    out: 0,
    up,
  });
  const [startKind, finishKind] = [sewn?.start, sewn?.finish].map((seam) =>
    seam ? FACE.hidden : FACE.smooth,
  ) as [number, number];
  if (open.start || open.finish) {
    // 口が見える部品は、内側の面と縁も張る
    const inner = outer.map((station, i): Station => ({
      ...station,
      inset:
        thickness * Math.min(sewn?.start ? insetAt(i) : 1, sewn?.finish ? insetAt(last - i) : 1),
      out: -station.out,
      up: -station.up,
      ...(station.between && { between: { ...station.between, side: -1 as const } }),
    }));
    stations.push(...inner.toReversed());
    kinds.push(finishKind, ...rounds.map(() => FACE.inside));
    rounds.push(rounds.at(-1) ?? 0, ...rounds.toReversed());
    if (open.start && outer[0]) {
      stations.push(outer[0]);
      rounds.push(0);
      kinds.push(startKind);
    }
  } else {
    stations.unshift(cap(outer[0], -1));
    stations.push(cap(outer[last], 1));
    rounds.unshift(0);
    rounds.push(rounds.at(-1) ?? 0);
    kinds.unshift(startKind);
    kinds.push(finishKind);
  }

  const mesh = emptyMesh(stations.length, around);
  mesh.kinds.set(kinds);
  let at = 0;
  for (const { ring, inset, out, up, between } of stations) {
    if (between !== undefined) {
      const { before, after, side } = between;
      for (let j = 0; j < around; j += 1) {
        const point = ringPoint(ring, j / around);
        const normal = ringFacing(before, after, j / around).out;
        // `inset` は内側の面だけにある
        const inward = inset > 0 ? -Math.min(inset, 0.9 * ring.radius) : 0;
        mesh.points[at] = point.x + normal[0] * inward;
        mesh.points[at + 1] = point.y + normal[1] * inward;
        mesh.points[at + 2] = point.z + normal[2] * inward;
        mesh.normals[at] = normal[0] * side;
        mesh.normals[at + 1] = normal[1] * side;
        mesh.normals[at + 2] = normal[2] * side;
        at += 3;
      }
      continue;
    }
    // 内側へ動かしても、反対の側へ突き抜けないようにする
    const inward = Math.max(inset * out, -0.9 * ring.radius);
    const y = ring.y + inset * up;
    for (let j = 0; j < around; j += 1) {
      const point = ringPoint(ring, j / around);
      mesh.points[at] = point.x + point.out[0] * inward;
      mesh.points[at + 1] = y;
      mesh.points[at + 2] = point.z + point.out[2] * inward;
      mesh.normals[at] = point.out[0] * out;
      mesh.normals[at + 1] = up;
      mesh.normals[at + 2] = point.out[2] * out;
      at += 3;
    }
  }
  return { mesh, rounds };
};

const sheetMesh = (
  { rows, thickness }: PartShape & { form: 'sheet' },
  picks: readonly number[],
  around: number,
): Built => {
  const half = around / 2;
  const last = picks.length - 1;
  const mesh = emptyMesh(picks.length + 2, around);
  const between = roundsBetween(picks);
  const rounds: number[] = [];
  let at = 0;
  // 両端の辺は、厚みの真ん中に寄せた輪を足してふさぐ
  for (let i = -1; i <= last + 1; i += 1) {
    const index = Math.min(Math.max(i, 0), last);
    const [own, first] = [rows[picks[index] ?? 0], rows[1]];
    if (own === undefined || first === undefined) continue;
    // わから広がる扇の、編み始めの辺は、1 段目と同じ角度の弧にする
    const row = index === 0 && first.sweep > 0 ? { ...first, y: own.y } : own;
    const cap = i !== index;
    for (let j = 0; j < around; j += 1) {
      const front = j < half;
      const u = front ? 0.5 - j / (half - 1) : (j - half) / (half - 1) - 0.5;
      const [x, y] = rowPoint(row, u);
      mesh.points[at] = x;
      mesh.points[at + 1] = y;
      mesh.points[at + 2] = cap ? 0 : front ? thickness / 2 : -thickness / 2;
      mesh.normals[at + 1] = cap ? (i < 0 ? -1 : 1) : 0;
      mesh.normals[at + 2] = cap ? 0 : front ? 1 : -1;
      at += 3;
    }
    if (i <= last) {
      mesh.kinds[i + 1] = cap || i === last ? FACE.smooth : FACE.round;
      rounds.push(between[Math.min(index, last - 1)] ?? 0);
    }
  }
  return { mesh, rounds };
};

/** 段の途中で糸を替えるか。`repeat` の入れ子は 3 段まで */
const changesYarn = (ops: readonly Op[]): boolean =>
  ops.some((op) => {
    if ('repeat' in op) return changesYarn(op.ops);
    if ('same' in op) return op.same.some(({ yarn }) => yarn !== undefined);
    return 'yarn' in op;
  });

/** 1 目ごとの色を `out` に並べて、次の番号を返す */
const spread = (
  ops: readonly Op[],
  yarn: string,
  colorOf: (yarn: string) => number,
  out: number[],
): void => {
  const put = (of: string | undefined, n: number) => {
    const color = colorOf(of ?? yarn);
    for (let i = 0; i < n; i += 1) out.push(color);
  };
  for (const op of ops) {
    if ('repeat' in op) {
      const from = out.length;
      spread(op.ops, yarn, colorOf, out);
      const once = out.length - from;
      for (let i = once; i < once * op.repeat; i += 1) out.push(out[from + i - once] ?? 0);
    } else if ('same' in op) {
      for (const { yarn: own, n } of op.same) put(own, n);
    } else if ('together' in op) {
      put(op.yarn, 1);
    } else if (!('skip' in op)) {
      put(op.yarn, op.st === 'inc' ? 2 : op.st === 'dec' ? 1 : op.n);
    }
  }
};

const paint = (
  { mesh: { colors, around }, rounds }: Built,
  part: Part,
  isTube: boolean,
  colorOf: (yarn: string) => number,
) => {
  const seam = seamOf(part);
  const stitches: number[] = [];
  let spreadOf = -1;
  rounds.forEach((index, band) => {
    const round = part.rounds[index];
    if (round === undefined) return;
    const from = band * around;
    if (!changesYarn(round.ops)) {
      colors.fill(colorOf(round.yarn), from, from + around);
      return;
    }
    if (spreadOf !== index) {
      stitches.length = 0;
      spread(round.ops, round.yarn, colorOf, stitches);
      spreadOf = index;
    }
    const own = colorOf(round.yarn);
    for (let j = 0; j < around; j += 1) {
      const { place, width } = isTube
        ? { place: ((j + 0.5) / around - seam + 1) % 1, width: 1 / around }
        : placeOnRow(j, around / 2, index % 2 === 0);
      colors[from + j] = pickColor(stitches, place, width, own);
    }
  });
};

/** 往復に編む段の、`j` 番目の区切りの真ん中 (編み始めが 0、終わりが 1) と幅。左右の縁は幅を 0 にする */
const placeOnRow = (j: number, half: number, fromRight: boolean) => {
  // 手前の面は右から左へ、奥の面は左から右へ回り、それぞれの終わりに縁が 1 つある
  const along = Math.min(1, ((j % half) + 0.5) / (half - 1));
  const across = j < half ? along : 1 - along;
  const isEdge = j % half === half - 1;
  // 奇数段は、右から左へ編む
  return { place: fromRight ? across : 1 - across, width: isEdge ? 0 : 1 / (half - 1) };
};

/**
 * 1 区切りの色。中に入る目のどれかが段の糸と違う色なら、それを選ぶ。1 目だけの色替えも絵に残すため。
 * どの目も、ちょうど 1 つの区切りに入る。目より細かい区切りでは、真ん中にある目の色
 */
const pickColor = (stitches: readonly number[], place: number, width: number, own: number) => {
  const count = stitches.length;
  // 目の真ん中が境目に重なっても、隣り合う区切りが同じ側に決めるように、少しずらす
  const indexAt = (edge: number) => Math.max(0, Math.ceil(edge * count - 0.5 - 1e-6));
  const to = Math.min(count, indexAt(place + width / 2));
  for (let i = indexAt(place - width / 2); i < to; i += 1) {
    const color = stitches[i];
    if (color !== undefined && color !== own) return color;
  }
  return stitches[Math.min(count - 1, Math.floor(place * count))] ?? own;
};

/** 丸い付属品の、横・縦・奥行きと、面からの高さ。大きさ 1 で、付ける面が z = 0 */
const ROUND_SHAPES = {
  'safety-eye': [1, 1, 0.62, 0.12],
  button: [1, 1, 0.2, 0.08],
  nose: [1, 0.72, 0.6, 0.12],
  embroidery: [1, 0.16, 0.16, 0.04],
  other: [1, 0.52, 0.36, 0.12],
} as const;

/** 付属品 1 つの面。大きさ 1 で、付ける面が z = 0、外の向きが z、上の向きが y */
export const accessoryMesh = (
  { kind, name }: Pick<Accessory, 'kind' | 'name'>,
  color: number,
): Mesh => {
  const [loops, around] = kind === 'ring' ? [13, 6] : [6, 10];
  const mesh = emptyMesh(loops, around);
  mesh.colors.fill(color);
  let at = 0;
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    mesh.points.set([x, y, z], at);
    mesh.normals.set([nx, ny, nz], at);
    at += 3;
  };
  if (kind === 'ring') {
    // 面から立てて、輪の面を上下に向ける (Web の 3D と同じ)
    for (let i = 0; i < loops; i += 1) {
      const turn = (2 * Math.PI * i) / (loops - 1);
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      for (let j = 0; j < around; j += 1) {
        const angle = (2 * Math.PI * j) / around;
        const [out, up] = [Math.cos(angle), Math.sin(angle)];
        const reach = 0.44 + 0.07 * out;
        put(reach * cos, 0.07 * up, 0.42 + reach * sin, out * cos, up, out * sin);
      }
    }
    return mesh;
  }
  // 刺しゅうは、名前が鼻なら面、ほかは線にする (Web の 3D と同じ)
  const isNose = kind === 'nose' || (kind === 'embroidery' && /鼻|nose/i.test(name));
  const [width, height, depth, lift] = ROUND_SHAPES[isNose ? 'nose' : kind];
  for (let i = 0; i < loops; i += 1) {
    const up = -Math.cos((Math.PI * i) / (loops - 1));
    const reach = Math.sqrt(Math.max(0, 1 - up * up));
    // 鼻は、上が広く、下がすぼまる
    const taper = isNose ? 0.78 + 0.22 * up : 1;
    for (let j = 0; j < around; j += 1) {
      const angle = (2 * Math.PI * j) / around;
      const [x, z] = [reach * Math.cos(angle), reach * Math.sin(angle)];
      const [nx, ny, nz] = [x / width, up / height, z / depth];
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
      put(
        (x * width * taper) / 2,
        (up * height) / 2,
        lift + (z * depth) / 2,
        nx / length,
        ny / length,
        nz / length,
      );
    }
  }
  return mesh;
};
