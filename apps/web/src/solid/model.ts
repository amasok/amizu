import {
  type Assembly,
  type Bounds,
  type PartShape,
  type Pattern,
  seamOf,
  STITCH_HEIGHTS,
  STITCHES,
  type Vec3,
} from '@amizu/pattern';
import {
  BackSide,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhongMaterial,
  Quaternion,
  type Raycaster,
  Sphere,
  Vector3,
} from 'three';
import { accessoryGeometry, colorOf, inkOf, partColor, SHINY } from './accessories.ts';
import {
  finestOf,
  FORMS,
  glyphGeometry,
  type Paint,
  type StitchForm,
  stitchGeometry,
  surfaceGeometry,
} from './geometry.ts';
import { glyphsOf } from './symbols.ts';

/** 見せ方。糸の色、部品の色、記号 */
export type Mode = 'yarn' | 'part' | 'symbol';

/** 押した所 */
export interface Hit {
  /** `assembly.pieces` の番号 */
  piece: number;
  point: Vec3;
  /** 部品の形の中の、目の番号。輪郭だけを描いているときは null */
  stitch: number | null;
}

/** 隠れたかを調べるのに使ってよい手間。残りの三角の数 */
export interface Effort {
  left: number;
}

/** 立体 1 つ。描く道具 (renderer) には触らない */
export interface Model {
  root: Group;
  /** 付属品も含めて、全部が入る範囲 */
  bounds: Bounds;
  /** `part` を選ぶと、ほかの部品を薄くする */
  show: (mode: Mode, part: string | null) => void;
  hit: (ray: Raycaster) => Hit | null;
  /**
   * `point` を通る `ray` で、その手前に部品があるか。`except` の部品は数えない。
   * `effort` を使い切ったら、調べずに隠れたことにする
   */
  isHidden: (ray: Raycaster, point: Vec3, except: number | null, effort: Effort) => boolean;
  dispose: () => void;
}

/** これより目が少なければ、1 目を細かく描く */
const FINE = 6_000;
/** 輪郭の面の、三角の数の目安 */
const TRIANGLES = 3_000_000;
const FADED = new Color('#dfe3f2');
const CHANGE = new Color('#a8264a');

/** 番号ごとに決まった明るさのむら。乱数を使わないので、いつも同じ絵になる */
const uneven = (index: number) => {
  const wave = Math.sin(index * 12.9898) * 43758.5453;
  return 0.94 + 0.12 * (wave - Math.floor(wave));
};

const poseOf = (position: Vec3, quaternion: readonly [number, number, number, number]) =>
  new Matrix4().compose(
    new Vector3(...position),
    new Quaternion(...quaternion),
    new Vector3(1, 1, 1),
  );

/**
 * 段ごとの、目を縮める割合。次の段との角が立っている所で、目の先がとげのように出ないようにする。
 * 平らな所は 1、直角に曲がる所は 0.75。編み終わりは、上に渡す目の頭の分だけ縮める
 */
function shrinks(shape: PartShape): number[] {
  if (shape.form === 'sheet') return [];
  const slopes = shape.rings.slice(1).map((ring, i) => {
    const before = shape.rings[i] ?? ring;
    return Math.atan2(ring.radius - before.radius, ring.y - before.y);
  });
  return slopes.map((slope, i) => {
    const next = slopes[i + 1];
    if (next === undefined) return 0.9;
    const turn = Math.max(0, slope - next);
    return 1 - 0.25 * Math.min(turn / (Math.PI / 2), 1);
  });
}

export function buildModel(pattern: Pattern, assembly: Assembly): Model {
  const { shapes, pieces, detail, bounds } = assembly;
  const root = new Group();
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const meshes = new Set<InstancedMesh>();
  const keep = <T extends BufferGeometry>(geometry: T): T => {
    geometries.add(geometry);
    return geometry;
  };
  const use = <T extends Material>(material: T): T => {
    materials.add(material);
    return material;
  };
  const instanced = (geometry: BufferGeometry, material: Material, count: number) => {
    const mesh = new InstancedMesh(geometry, material, count);
    // 全体をいつも画面に入れるので、見えるかどうかを 1 つずつ確かめない
    mesh.frustumCulled = false;
    meshes.add(mesh);
    root.add(mesh);
    return mesh;
  };

  const yarnColors = pattern.yarns.map(({ color }) => new Color(color));
  const inks = pattern.yarns.map(({ color }) => new Color(inkOf(color)));
  const yarnAt = new Map(pattern.yarns.map(({ id }, i) => [id, i]));
  const fine = assembly.totalStitches <= FINE;
  const forms = new Map<StitchForm, BufferGeometry>();
  const formOf = (form: StitchForm) => {
    const known = forms.get(form) ?? keep(stitchGeometry(form, fine));
    forms.set(form, known);
    return known;
  };
  const stitchMaterial = use(new MeshLambertMaterial());
  const glyphMaterial = use(new MeshBasicMaterial({ side: DoubleSide }));
  const edgeMaterial = use(new MeshBasicMaterial({ side: BackSide, color: '#aab5de' }));
  const edge = Math.max(0.35, Math.hypot(assembly.size.width, assembly.size.height) * 0.004);

  // 段と個数が多いときは、1 段を分ける数を減らして、描く三角を増やしすぎない
  const strips = pieces.reduce((sum, piece) => {
    const shape = shapes[piece.shape];
    return sum + (shape?.form === 'sheet' ? 2 * shape.rows.length : (shape?.rings.length ?? 0));
  }, 0);
  const around = Math.max(Math.floor(TRIANGLES / 2 / Math.max(strips, 1)), 8);

  const poses = pieces.map(({ position, quaternion }) => poseOf(position, quaternion));

  /** 部品 1 種類 */
  const buildPart = (shape: PartShape, index: number) => {
    const own = pieces.flatMap((piece, i) => (piece.shape === index ? [i] : []));
    const part = pattern.parts[index];
    if (part === undefined || own.length === 0) return null;
    const { stitches, thickness } = shape;
    const tint = new Color(partColor(index));

    /** 段ごとの、初めの目の番号 */
    const firsts: number[] = [];
    stitches?.rounds.forEach((round, i) => {
      firsts[round - 1] ??= i;
    });
    const yarnIndex = (round: number, place: number) => {
      if (stitches === null) return yarnAt.get(part.rounds[round - 1]?.yarn ?? '') ?? 0;
      const first = firsts[round - 1] ?? 0;
      const next = firsts[round] ?? stitches.count;
      return stitches.yarns[first + Math.floor(place * (next - first))] ?? 0;
    };
    const paint: Paint = (round, place) => {
      const { r, g, b } = yarnColors[yarnIndex(round, place)] ?? FADED;
      return [r, g, b];
    };

    const painted = use(new MeshLambertMaterial({ side: DoubleSide, vertexColors: true }));
    const plain = use(new MeshLambertMaterial({ side: DoubleSide }));
    const surface = (offset: number, material: Material, skip?: ReadonlySet<number>) => {
      const geometry = surfaceGeometry(shape, {
        offset,
        around: Math.min(around, finestOf(shape)),
        seam: seamOf(part),
        paint,
        ...(skip && { skip }),
      });
      const mesh = instanced(keep(geometry), material, own.length);
      own.forEach((piece, i) => {
        mesh.setMatrixAt(i, poses[piece] ?? new Matrix4());
      });
      mesh.visible = false;
      return mesh;
    };
    /** 編み地の外側の面。押した所を調べるのにも使う */
    const body = surface(0, plain);

    /** すき間の多い編み地では、奥の面を張らず、向こうが見えるようにする */
    const open = new Set<number>();
    const isThin = shape.form === 'sheet' || part.stuffing === 'none';
    stitches?.kinds.forEach((kind, i) => {
      const st = STITCHES[kind] ?? 'sc';
      if (isThin && (st === 'ch' || STITCH_HEIGHTS[st] > 1)) open.add(stitches.rounds[i] ?? 0);
    });
    const core = stitches && surface(-0.75 * thickness, painted, open);

    const yarnMeshes: { mesh: InstancedMesh; picks: number[] }[] = [];
    if (stitches !== null) {
      const byForm = new Map<StitchForm, number[]>();
      stitches.kinds.forEach((kind, i) => {
        const form = FORMS[STITCHES[kind] ?? 'sc'];
        const known = byForm.get(form);
        if (known) known.push(i);
        else byForm.set(form, [i]);
      });
      const matrix = new Matrix4();
      const [at, turn, size, up] = [new Vector3(), new Quaternion(), new Vector3(), new Vector3()];
      const rates = shrinks(shape);
      for (const [form, picks] of byForm) {
        const mesh = instanced(formOf(form), stitchMaterial, picks.length * own.length);
        own.forEach((piece, i) => {
          const pose = poses[piece] ?? new Matrix4();
          picks.forEach((stitch, j) => {
            at.fromArray(stitches.positions, stitch * 3);
            turn.fromArray(stitches.quaternions, stitch * 4);
            size.fromArray(stitches.sizes, stitch * 3);
            const rate = rates[(stitches.rounds[stitch] ?? 1) - 1] ?? 1;
            up.set(0, 1, 0).applyQuaternion(turn);
            at.addScaledVector(up, (-(1 - rate) * size.y) / 2);
            size.y *= rate;
            matrix.compose(at, turn, size).premultiply(pose);
            mesh.setMatrixAt(i * picks.length + j, matrix);
          });
        });
        yarnMeshes.push({ mesh, picks });
      }
      // 編み終わりの段は、細編みの先が並んだままにせず、目の頭を渡す
      const last = part.rounds.length;
      const heads = Array.from(stitches.rounds.keys()).filter(
        (i) => stitches.rounds[i] === last && STITCHES[stitches.kinds[i] ?? 0] === 'sc',
      );
      if (heads.length > 0) {
        const mesh = instanced(formOf('chain'), stitchMaterial, heads.length * own.length);
        own.forEach((piece, i) => {
          heads.forEach((stitch, j) => {
            at.fromArray(stitches.positions, stitch * 3);
            turn.fromArray(stitches.quaternions, stitch * 4);
            size.fromArray(stitches.sizes, stitch * 3);
            up.set(0, 1, 0).applyQuaternion(turn);
            at.addScaledVector(up, 0.42 * size.y);
            size.y *= STITCH_HEIGHTS.ch;
            matrix.compose(at, turn, size).premultiply(poses[piece] ?? new Matrix4());
            mesh.setMatrixAt(i * heads.length + j, matrix);
          });
        });
        yarnMeshes.push({ mesh, picks: heads });
      }
    }

    /** 記号と縁。記号の見せ方を初めて選んだときに作る */
    let symbols: ReturnType<typeof buildSymbols> | null = null;
    const buildSymbols = () => {
      const matrix = new Matrix4();
      const [at, turn, size] = [new Vector3(), new Quaternion(), new Vector3()];
      const glyphs = glyphsOf(pattern, shape).map(
        ({ glyph, positions, quaternions, scales, yarns }) => {
          const mesh = instanced(
            keep(glyphGeometry(glyph)),
            glyphMaterial,
            scales.length * own.length,
          );
          own.forEach((piece, i) => {
            const pose = poses[piece] ?? new Matrix4();
            scales.forEach((scale, j) => {
              at.fromArray(positions, j * 3);
              turn.fromArray(quaternions, j * 4);
              matrix.compose(at, turn, size.setScalar(scale)).premultiply(pose);
              mesh.setMatrixAt(i * scales.length + j, matrix);
            });
          });
          const isChange = glyph.mark === 'inc' || glyph.mark === 'dec';
          return {
            mesh,
            colors: yarns.map((yarn) => (isChange ? CHANGE : (inks[yarn] ?? CHANGE))),
          };
        },
      );
      // 平らな部品は 1 枚の面なので、裏返した面では縁が出ない
      const isFlat = shape.form === 'sheet' || shape.size.height < shape.size.width / 4;
      return { glyphs, edges: isFlat ? null : surface(edge, edgeMaterial) };
    };

    const color = new Color();
    const paintAll = (mesh: InstancedMesh, count: number, colorAt: (i: number) => Color) => {
      for (let i = 0; i < mesh.count; i += 1) mesh.setColorAt(i, colorAt(i % count));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };
    const show = (mode: Mode, isFaded: boolean) => {
      const isSymbol = mode === 'symbol';
      for (const { mesh, picks } of yarnMeshes) {
        mesh.visible = !isSymbol;
        if (isSymbol) continue;
        paintAll(mesh, picks.length, (i) => {
          const stitch = picks[i] ?? 0;
          color
            .copy(mode === 'part' ? tint : (yarnColors[stitches?.yarns[stitch] ?? 0] ?? tint))
            .multiplyScalar(uneven(stitch));
          return isFaded ? color.lerp(FADED, 0.86) : color;
        });
      }
      const usePaint = mode === 'yarn' && !isFaded;
      // 奥の面は、目のすき間に見える影になる
      const depth = core ? (isFaded ? 0.82 : 0.5) : 1;
      painted.color.setScalar(depth);
      plain.color
        .copy(isSymbol ? new Color('#ffffff') : isFaded ? FADED : tint)
        .multiplyScalar(isSymbol ? 1 : depth);
      // 記号が読めるように、白い面には濃い影を付けない
      plain.emissive.setScalar(isSymbol ? 0.35 : 0);
      if (core) {
        core.visible = !isSymbol;
        core.material = usePaint ? painted : plain;
      }
      body.visible = isSymbol || !core;
      body.material = usePaint && !core ? painted : plain;
      if (isSymbol) symbols ??= buildSymbols();
      for (const { mesh, colors } of symbols?.glyphs ?? []) {
        mesh.visible = isSymbol;
        if (!isSymbol) continue;
        paintAll(mesh, colors.length, (i) => {
          color.copy(colors[i] ?? CHANGE);
          return isFaded ? color.lerp(FADED, 0.75) : color;
        });
      }
      if (symbols?.edges) symbols.edges.visible = isSymbol;
    };
    return { id: part.id, own, body, show };
  };
  const parts = shapes.flatMap((shape, index) => buildPart(shape, index) ?? []);

  const min: [number, number, number] = [...bounds.min];
  const max: [number, number, number] = [...bounds.max];
  for (const accessory of pattern.accessories) {
    const placed = assembly.accessories.filter((one) => one.accessory === accessory.id);
    const [first] = placed;
    if (first === undefined) continue;
    const isShiny = SHINY.includes(first.kind);
    const material = use(
      isShiny
        ? new MeshPhongMaterial({ vertexColors: true, shininess: 70, specular: '#8a8a94' })
        : new MeshLambertMaterial({ vertexColors: true }),
    );
    material.color.set(colorOf(first));
    const mesh = instanced(
      keep(accessoryGeometry(first.kind, accessory.name)),
      material,
      placed.length,
    );
    placed.forEach(({ position, quaternion, sizeMm, kind }, i) => {
      const pose = poseOf(position, quaternion);
      mesh.setMatrixAt(i, pose.scale(new Vector3().setScalar(sizeMm)));
      const middle = new Vector3(0, 0, kind === 'ring' ? 0.42 * sizeMm : 0)
        .applyQuaternion(new Quaternion(...quaternion))
        .add(new Vector3(...position))
        .toArray();
      for (const axis of [0, 1, 2] as const) {
        min[axis] = Math.min(min[axis], middle[axis] - sizeMm / 2);
        max[axis] = Math.max(max[axis], middle[axis] + sizeMm / 2);
      }
    });
  }

  /** 1 個ずつ調べるための、部品を囲む球と、その面の三角の数 */
  const targets = parts.flatMap(({ body, own }) => {
    body.geometry.computeBoundingSphere();
    const around = body.geometry.boundingSphere ?? new Sphere();
    const triangles = (body.geometry.index?.count ?? 0) / 3;
    return own.map((piece) => {
      const pose = poses[piece] ?? new Matrix4();
      return { piece, body, pose, triangles, sphere: around.clone().applyMatrix4(pose) };
    });
  });
  const probe = new Mesh();
  /** 光線が部品 1 個に当たる、いちばん手前の点 */
  const meet = (ray: Raycaster, { body, pose }: (typeof targets)[number]) => {
    probe.geometry = body.geometry;
    probe.material = body.material;
    probe.matrixWorld = pose;
    return ray.intersectObject(probe, false)[0];
  };

  return {
    root,
    bounds: { min, max },
    show: (mode, selected) => {
      for (const { id, show } of parts) show(mode, selected !== null && selected !== id);
    },
    hit: (ray) => {
      const [first] = targets
        .filter(({ sphere }) => ray.ray.intersectsSphere(sphere))
        .flatMap((target) => {
          const met = meet(ray, target);
          return met ? [{ distance: met.distance, point: met.point, piece: target.piece }] : [];
        })
        .toSorted((a, b) => a.distance - b.distance);
      const piece = first && pieces[first.piece];
      const stitches = piece && shapes[piece.shape]?.stitches;
      if (first === undefined || piece === undefined) return null;
      let stitch: number | null = null;
      if (detail === 'stitches' && stitches) {
        const at = first.point
          .clone()
          .applyMatrix4((poses[first.piece] ?? new Matrix4()).clone().invert());
        let nearest = Infinity;
        const { positions, count } = stitches;
        for (let i = 0; i < count; i += 1) {
          const [dx, dy, dz] = [
            (positions[i * 3] ?? 0) - at.x,
            (positions[i * 3 + 1] ?? 0) - at.y,
            (positions[i * 3 + 2] ?? 0) - at.z,
          ];
          const far = dx * dx + dy * dy + dz * dz;
          if (far < nearest) [nearest, stitch] = [far, i];
        }
      }
      return { piece: first.piece, point: [first.point.x, first.point.y, first.point.z], stitch };
    },
    isHidden: (ray, point, except, effort) => {
      const far = new Vector3(...point).distanceTo(ray.ray.origin);
      const slack = 2 * Math.max(0, ...shapes.map(({ thickness }) => thickness));
      const { origin } = ray.ray;
      ray.far = Math.max(far - slack, 0);
      const isBlocked = targets.some((target) => {
        const { sphere, piece, triangles } = target;
        if (piece === except || sphere.distanceToPoint(origin) >= ray.far) return false;
        if (!ray.ray.intersectsSphere(sphere)) return false;
        if (effort.left <= 0) return true;
        effort.left -= triangles;
        return meet(ray, target) !== undefined;
      });
      ray.far = Infinity;
      return isBlocked;
    },
    dispose: () => {
      for (const mesh of meshes) mesh.dispose();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      root.clear();
    },
  };
}

/** 部品 1 つだけの編み図。平らな部品を正面に向けるなど、置き方の決まりは作品と同じになる */
export function onlyPart(pattern: Pattern, partId: string): Pattern {
  const part = pattern.parts.find(({ id }) => id === partId);
  return {
    ...pattern,
    // `top` は土台だけに効くので、相手に付ける部品では既定に戻す
    parts: part
      ? [{ ...part, placements: [], ...(part.placements.length > 0 && { top: 'finish' }) }]
      : [],
    accessories: [],
  };
}
