import type { Gauge, Size, Work } from '@amizu/contract';

/** 分かっている寸法だけを並べる。1 つもなければ空 */
export const sizeText = ({ heightMm, widthMm, depthMm }: Size): string => {
  const parts = [
    heightMm !== null && `高さ ${String(heightMm)}`,
    widthMm !== null && `幅 ${String(widthMm)}`,
    depthMm !== null && `奥行き ${String(depthMm)}`,
  ].filter(Boolean);
  return parts.length > 0 ? `${parts.join('、')} mm` : '';
};

/** 編み図の手がかり (高さ・糸の太さ・かぎ針) が 1 つもないか。もとと目標の、どちらにあってもよい */
export const lacksHints = ({ size, yarns, hookSize, target }: Work): boolean =>
  size.heightMm === null &&
  (target?.size.heightMm ?? null) === null &&
  [...yarns, ...(target?.yarns ?? [])].every(({ weight }) => weight.trim() === '') &&
  hookSize.trim() === '';

export const gaugeText = ({ stitchMm, roundMm }: Gauge): string =>
  [
    stitchMm !== null && `1 目 ${String(stitchMm)} mm`,
    roundMm !== null && `1 段 ${String(roundMm)} mm`,
  ]
    .filter(Boolean)
    .join('、');
