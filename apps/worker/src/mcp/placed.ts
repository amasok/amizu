import type { Assembly, Joint, Pattern, Size } from '@amizu/pattern';
import { registeredHeight } from './photo-marks.ts';

const LIMITS = {
  /** 幅に対してこれより低い部品は平らとみなし、隠れる長さを出さない。底や飾りは、面を重ねて付けるため */
  plate: 1 / 4,
  /**
   * 長さのうち、相手の中に入ると埋まったとみなす割合。横に付けて垂らした腕や、底の丸い小さい部品は、
   * 根元だけで 6 割近くまで隠れることがある
   */
  buried: 0.6,
  /** まとめて 1 つに書く、左右の計算の誤差 (度と mm) */
  same: { direction: 1, length: 0.5 },
  /** 知らせる高さの差。1 段ほどの差は、目数が整数なので避けられない */
  height: { mm: 5, share: 0.05 },
} as const;

/** 付けた後の、同じ部品の 1 組。平らな部品には長さがなく、土台には向きがない */
export interface Placed {
  pieces: number;
  direction?: number;
  visible?: number;
  hidden?: number;
}

const tenth = (value: number) => Math.round(value * 10) / 10;
const isPlate = ({ height, width }: Size) => height < LIMITS.plate * width;
const isNear = (a = 0, b = 0, limit: number) => Math.abs(a - b) <= limit;

/** 部品の ID ごとの、付けた後の向きと見える長さ。左右に付けたものは 1 つにまとめる */
export function describePlaced(
  { pieces, shapes }: Pick<Assembly, 'pieces' | 'shapes'>,
  joints: readonly Joint[],
): Map<string, Placed[]> {
  const found = new Map<string, Placed[]>();
  pieces.forEach(({ part, shape }, i) => {
    const [joint, size] = [joints[i], shapes[shape]?.size];
    if (joint === undefined || size === undefined) return;
    const { direction, hidden } = joint;
    const one = {
      // -0 を出さない
      ...(direction !== null && { direction: Math.round(direction) + 0 }),
      ...(!isPlate(size) && { visible: tenth(size.height - hidden), hidden: tenth(hidden) }),
    };
    const known = found.get(part) ?? [];
    found.set(part, known);
    const same = known.find(
      (other) =>
        isNear(other.direction, one.direction, LIMITS.same.direction) &&
        isNear(other.hidden, one.hidden, LIMITS.same.length),
    );
    if (same) same.pieces += 1;
    else known.push({ pieces: 1, ...one });
  });
  return found;
}

/** 部品の大部分が、付ける相手の中に隠れたときの注意 */
export function buriedParts(
  { parts }: Pattern,
  assembly: Pick<Assembly, 'pieces' | 'shapes'> | null,
  joints: readonly Joint[],
): string[] {
  if (assembly === null) return [];
  const { pieces, shapes } = assembly;
  return parts.flatMap(({ id }, shape) => {
    const size = shapes[shape]?.size;
    if (size === undefined || isPlate(size)) return [];
    const deepest = new Map<string, number>();
    pieces.forEach((piece, i) => {
      const to = piece.parent === null ? undefined : pieces[piece.parent]?.part;
      const buried = joints[i]?.buried ?? 0;
      if (piece.shape !== shape || to === undefined || buried < LIMITS.buried) return;
      deepest.set(to, Math.max(buried, deepest.get(to) ?? 0));
    });
    return [...deepest].map(
      ([to, buried]) =>
        `部品 ${id} は、長さの ${String(Math.round(buried * 100))}% が ${to} の中に隠れています。わざと埋めたのでなければ、tilt と round を見直してください`,
    );
  });
}

/** 登録の高さと、計算した高さの差。登録がないか、作品全体を計算していなければ null */
export function checkHeight(
  heights: Parameters<typeof registeredHeight>[0],
  size: Size | null,
): { heightCheck: HeightCheck; warnings: string[] } | null {
  const known = registeredHeight(heights);
  if (known === null || size === null) return null;
  const { heightFrom, height: registered } = known;
  const calculated = size.height;
  const difference = tenth(calculated - registered);
  const heightCheck = { heightFrom, registered, calculated, difference };
  const gap = Math.abs(difference);
  if (gap <= Math.max(LIMITS.height.mm, LIMITS.height.share * registered)) {
    return { heightCheck, warnings: [] };
  }
  const warning = `計算した高さは、登録の高さより ${String(gap)} mm ${difference < 0 ? '低い' : '高い'}です。縫い付けて隠れる長さ (calculated.parts の hidden) と段数を見直してください。登録の高さが、ひもや金具などの付属品を含むこともあります`;
  return { heightCheck, warnings: [warning] };
}
interface HeightCheck {
  heightFrom: 'target' | 'size';
  registered: number;
  calculated: number;
  difference: number;
}
