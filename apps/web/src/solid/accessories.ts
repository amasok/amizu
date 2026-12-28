import type { Accessory } from '@amizu/pattern';
import {
  type BufferGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  SphereGeometry,
  TorusGeometry,
} from 'three';
import { merge, strand } from './geometry.ts';

type Kind = Accessory['kind'];

/** 色の決まっていない付属品の色 */
const COLORS: Record<Kind, string> = {
  'safety-eye': '#23202b',
  button: '#d8c3a0',
  nose: '#23202b',
  embroidery: '#23202b',
  ring: '#a9adbb',
  other: '#b8a9d6',
};
export const colorOf = ({ kind, color }: Pick<Accessory, 'kind' | 'color'>) =>
  color ?? COLORS[kind];

/** 光って見えるもの */
export const SHINY: readonly Kind[] = ['safety-eye', 'nose', 'ring', 'button'];

const shade = (geometry: BufferGeometry, level: number) => {
  const { count } = geometry.getAttribute('position');
  const colors = new Float32Array(count * 3).fill(level);
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.deleteAttribute('uv');
  return geometry;
};

/** 付属品 1 つ。大きさ 1 で、付ける面が z = 0、外の向きが z、上の向きが y */
export function accessoryGeometry(kind: Kind, name = ''): BufferGeometry {
  switch (kind) {
    case 'safety-eye':
      return shade(new SphereGeometry(0.5, 24, 16).scale(1, 1, 0.62).translate(0, 0, 0.12), 1);
    case 'nose':
      // 上が広く、下がすぼまった丸い三角
      return shade(taper(new SphereGeometry(0.5, 24, 16).scale(1, 0.72, 0.6)), 1).translate(
        0,
        0,
        0.12,
      );
    case 'button': {
      const disc = new CylinderGeometry(0.5, 0.5, 0.14, 32).rotateX(Math.PI / 2);
      const rim = new TorusGeometry(0.44, 0.06, 8, 32).translate(0, 0, 0.07);
      const holes = [-1, 1].flatMap((x) =>
        [-1, 1].map((y) =>
          shade(
            new CylinderGeometry(0.06, 0.06, 0.02, 10)
              .rotateX(Math.PI / 2)
              .translate(x * 0.13, y * 0.13, 0.075),
            0.12,
          ),
        ),
      );
      return merge([shade(disc, 1), shade(rim, 0.9), ...holes]).translate(0, 0, 0.08);
    }
    case 'embroidery': {
      // 何を刺すかは名前でしか分からない。鼻は面を埋める刺し方、ほかは 1 本の線にする
      if (/鼻|nose/i.test(name)) return satinNose();
      const points = [-0.5, -0.25, 0, 0.25, 0.5].map(
        (x) => [x, 0.4 * x * x - 0.05, 0.06 - 0.12 * x * x] as const,
      );
      return shade(strand(points, 0.07, 0.07, 8), 1);
    }
    case 'ring':
      // 面から立てる。輪の面を手前に向けて、輪に見えるようにする
      return shade(
        new TorusGeometry(0.44, 0.06, 10, 40).rotateX(Math.PI / 2).translate(0, 0, 0.42),
        1,
      );
    case 'other':
      return shade(
        new CapsuleGeometry(0.26, 0.48, 6, 16).rotateZ(Math.PI / 2).scale(1, 1, 0.7),
        1,
      ).translate(0, 0, 0.12);
  }
}

/** 横に渡した糸で、丸い三角を埋めた鼻 */
const satinNose = () =>
  shade(
    merge(
      [0.38, 0.43, 0.42, 0.36, 0.26, 0.13].map((half, i) => {
        const y = 0.25 - i * 0.1;
        const points = [-half, 0, half].map((x) => [x, y, x === 0 ? 0.12 : 0] as const);
        return strand(points, 0.06, 0.07, 8);
      }),
    ),
    1,
  );

const taper = (geometry: BufferGeometry) => {
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i += 1) {
    position.setX(i, position.getX(i) * (0.78 + 0.6 * position.getY(i)));
  }
  geometry.computeVertexNormals();
  return geometry;
};

/** 部品の色。6 種類を超えたら、明るさを変えてくり返す */
const PALETTE = ['#e08a3c', '#3f6fb5', '#4f9d8a', '#8166b0', '#c4557f', '#e8c547'];
export function partColor(index: number): string {
  const base = new Color(PALETTE[index % PALETTE.length]);
  const turn = Math.floor(index / PALETTE.length);
  if (turn > 0) {
    const way = turn % 2 === 1 ? 1 : -1;
    const by = 0.1 * Math.ceil(turn / 2);
    base.lerp(new Color(way > 0 ? '#ffffff' : '#1d1a2d'), Math.min(by * 2.5, 0.75));
  }
  return `#${base.getHexString()}`;
}

/** 白い面に描く記号の色。明るい糸でも見えるように、暗くする */
export function inkOf(yarn: string): string {
  const color = new Color(yarn);
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl, 'srgb');
  color.setHSL(hsl.h, Math.min(hsl.s, 0.75), Math.min(hsl.l, 0.38), 'srgb');
  return `#${color.getHexString()}`;
}
