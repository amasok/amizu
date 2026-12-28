import type { Gauge, Size } from '@amizu/contract';

/** 分かっている寸法だけを並べる。1 つもなければ空 */
export const sizeText = ({ heightMm, widthMm, depthMm }: Size): string => {
  const parts = [
    heightMm !== null && `高さ ${String(heightMm)}`,
    widthMm !== null && `幅 ${String(widthMm)}`,
    depthMm !== null && `奥行き ${String(depthMm)}`,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join('、')} mm` : '';
};

export const gaugeText = ({ stitchMm, roundMm }: Gauge): string =>
  [
    stitchMm !== null && `1 目 ${String(stitchMm)} mm`,
    roundMm !== null && `1 段 ${String(roundMm)} mm`,
  ]
    .filter(Boolean)
    .join('、');
