import type { PhotoView } from '@amizu/contract';
import type { Bounds } from '@amizu/pattern';

/** 見る向き (ラジアン)。`yaw` は作品の正面から見る人が右へ回った角度、`pitch` は上から見下ろす角度 */
export interface Direction {
  yaw: number;
  pitch: number;
}
/** 見ている所。`x`・`y` は真ん中からのずれ (mm)、`zoom` は全体を出したときの何倍か */
export interface Look extends Direction {
  zoom: number;
  x: number;
  y: number;
}
export type Side = Exclude<PhotoView, 'other'>;

const QUARTER = Math.PI / 2;
/** 写真の方向に合う向き。側面の写真は、作品の正面を右に向けて撮ったものとして始める */
export const DIRECTIONS: Record<Side, Direction> = {
  front: { yaw: 0, pitch: 0.06 },
  side: { yaw: -QUARTER, pitch: 0.06 },
  back: { yaw: Math.PI, pitch: 0.06 },
  top: { yaw: 0, pitch: QUARTER },
  bottom: { yaw: 0, pitch: -QUARTER },
};
export const whole = (direction: Direction): Look => ({ ...direction, zoom: 1, x: 0, y: 0 });

const MOST = 8;
const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** 真上と真下を越えて裏返らないようにする。`reach` は、真ん中をずらせる長さ (mm) */
export const clampLook = ({ yaw, pitch, zoom, x, y }: Look, reach: number): Look => {
  const near = clamp(zoom, 1, MOST);
  // 全体が見えている間は、真ん中から動かさない
  const most = reach * (1 - 1 / near);
  return {
    yaw,
    pitch: clamp(pitch, -QUARTER, QUARTER),
    zoom: near,
    x: clamp(x, -most, most),
    y: clamp(y, -most, most),
  };
};

/** `from` から `to` へ、近いほうに回る途中。`t` は 0 から 1 */
export const between = (from: Look, to: Look, t: number): Look => {
  const mix = (a: number, b: number) => a + (b - a) * t;
  const turn = to.yaw - from.yaw;
  const short = turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI));
  return {
    yaw: from.yaw + short * t,
    pitch: mix(from.pitch, to.pitch),
    zoom: mix(from.zoom, to.zoom),
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
  };
};

/** どの向きに回しても収まる、画面に入れる大きさの半分 (mm) と、真ん中 */
export const frameOf = ({ min, max }: Bounds) => {
  const [width, height, depth] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const round = Math.hypot(width, depth);
  return {
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] as const,
    /** 横と縦の半分 */
    across: Math.max(round / 2, 1),
    along: Math.max(height / 2, round / 2, 1),
    radius: Math.max(Math.hypot(round, height) / 2, 1),
  };
};
export type FrameBox = ReturnType<typeof frameOf>;

/** 縦の画角 `angle` (ラジアン)、縦横の比 `aspect` の画面に、全体が入る距離 */
export const distanceFor = (
  { across, along, radius }: FrameBox,
  angle: number,
  aspect: number,
  margin = 1.28,
) => {
  const slope = Math.tan(angle / 2);
  return (margin * Math.max(along, across / aspect)) / slope + radius * 0.5;
};
