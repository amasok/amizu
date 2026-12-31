import type { Assembly, Joint, PartShape, Pattern } from '@amizu/pattern';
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
/** 長さで言える部品か。平らな部品と、わから往復に編む扇形の部品は、編み進む向きが高さにならない */
const hasLength = (shape: PartShape) =>
  shape.size.height >= LIMITS.plate * shape.size.width &&
  (shape.form === 'tube' || shape.rows.every(({ sweep }) => sweep === 0));
const isNear = (a = 0, b = 0, limit: number) => Math.abs(a - b) <= limit;

/** 部品の ID ごとの、付けた後の向きと見える長さ。左右に付けたものは 1 つにまとめる */
export function describePlaced(
  { pieces, shapes }: Pick<Assembly, 'pieces' | 'shapes'>,
  joints: readonly Joint[],
): Map<string, Placed[]> {
  const found = new Map<string, Placed[]>();
  pieces.forEach(({ part, shape: index, direction }, i) => {
    const [joint, shape] = [joints[i], shapes[index]];
    if (joint === undefined || shape === undefined) return;
    const { hidden } = joint;
    const one = {
      // -0 を出さない
      ...(direction !== null && { direction: Math.round(direction) + 0 }),
      ...(hasLength(shape) && {
        visible: tenth(shape.size.height - hidden),
        hidden: tenth(hidden),
      }),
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
  return parts.flatMap(({ id }, index) => {
    const shape = shapes[index];
    if (shape === undefined || !hasLength(shape)) return [];
    const deepest = new Map<string, number>();
    pieces.forEach((piece, i) => {
      const to = piece.parent === null ? undefined : pieces[piece.parent]?.part;
      const buried = joints[i]?.buried ?? 0;
      if (piece.shape !== index || to === undefined || buried < LIMITS.buried) return;
      deepest.set(to, Math.max(buried, deepest.get(to) ?? 0));
    });
    return [...deepest].map(
      ([to, buried]) =>
        `部品 ${id} は、長さの ${String(Math.round(buried * 100))}% が ${to} の中に隠れています。わざと埋めたのでなければ、tilt と round を見直してください`,
    );
  });
}

const BY_LENGTH = '縫い付けて隠れる長さ (calculated.parts の hidden) と段数を見直してください';
/** 比べた差は縮尺によらない。高さだけを合わせようとすると、写真と合っている部品まで変えてしまう */
const BY_PHOTO =
  '高さだけを合わせるために段を変えず、comparison の differences と opposite を、土台に近い部品から直してください。しっぽや耳などの飾りの段では合わせません。写真との差がなくなっても高さが違えば、目安で決めたゲージを見直してください';

/** 登録の高さと、計算した高さの差。登録がないか、作品全体を計算していなければ null */
export function checkHeight(
  heights: Parameters<typeof registeredHeight>[0],
  size: PartShape['size'] | null,
  /** 写真の枠と比べた結果があるか */
  isCompared = false,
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
  const warning = `計算した高さは、登録の高さより ${String(gap)} mm ${difference < 0 ? '低い' : '高い'}です。${isCompared ? BY_PHOTO : BY_LENGTH}。登録の高さが、ひもや金具などの付属品を含むこともあります`;
  return { heightCheck, warnings: [warning] };
}
interface HeightCheck {
  heightFrom: 'target' | 'size';
  registered: number;
  calculated: number;
  difference: number;
}
