import {
  LIMITS,
  type Size,
  type SourceKind,
  type Work,
  withoutInvisible,
  type WorkFields,
  workFieldsSchema,
  type Yarn,
} from '@amizu/contract';

/** 入力欄の中身。数も、打ったままの文字で持つ */
export interface FormValues {
  name: string;
  memo: string;
  sourceKind: SourceKind;
  size: Record<keyof Size, string>;
  yarns: Yarn[];
  hookSize: string;
  stitchMm: string;
  roundMm: string;
  targetSize: Record<keyof Size, string>;
  targetYarns: Yarn[];
}

export const EMPTY_YARN: Yarn = { name: '', color: '', weight: '' };
const EMPTY_SIZE = { heightMm: '', widthMm: '', depthMm: '' };

export const EMPTY_FORM: FormValues = {
  name: '',
  memo: '',
  sourceKind: 'crochet',
  size: EMPTY_SIZE,
  yarns: [EMPTY_YARN],
  hookSize: '',
  stitchMm: '',
  roundMm: '',
  targetSize: EMPTY_SIZE,
  targetYarns: [EMPTY_YARN],
};

const show = (value: number | null) => (value === null ? '' : String(value));
const showSize = ({ heightMm, widthMm, depthMm }: Size) => ({
  heightMm: show(heightMm),
  widthMm: show(widthMm),
  depthMm: show(depthMm),
});
const showYarns = (yarns: Yarn[]) => (yarns.length === 0 ? [EMPTY_YARN] : yarns);

export const toForm = (work: Work): FormValues => ({
  name: work.name,
  memo: work.memo,
  sourceKind: work.sourceKind,
  size: showSize(work.size),
  yarns: showYarns(work.yarns),
  hookSize: work.hookSize,
  stitchMm: show(work.gauge.stitchMm),
  roundMm: show(work.gauge.roundMm),
  targetSize: work.target ? showSize(work.target.size) : EMPTY_SIZE,
  targetYarns: showYarns(work.target?.yarns ?? []),
});

/** 入力の間違い。画面に出す文 */
export class FormError extends Error {}

/** 保存してある作品の欄が、送る欄と同じか */
export const isSaved = (work: Work, fields: WorkFields) =>
  JSON.stringify(toFields(toForm(work))) === JSON.stringify(fields);

/** 送る形にする。間違いがあれば FormError を投げる */
export function toFields(values: FormValues): WorkFields {
  const name = withoutInvisible(values.name);
  if (name.trim() === '') throw new FormError('名前を入れてください。');
  const fields = workFieldsSchema.safeParse({
    name,
    memo: withoutInvisible(values.memo),
    sourceKind: values.sourceKind,
    size: readSize(values.size, ''),
    yarns: readYarns(values.yarns),
    hookSize: withoutInvisible(values.hookSize),
    gauge: {
      stitchMm: readNumber(values.stitchMm, '1 目の幅', LIMITS.gauge),
      roundMm: readNumber(values.roundMm, '1 段の高さ', LIMITS.gauge),
    },
    target: values.sourceKind === 'mascot' ? readTarget(values) : null,
  });
  if (!fields.success) throw new FormError('長すぎる文か、使えない文字があります。');
  return fields.data;
}

function readTarget(values: FormValues) {
  const size = readSize(values.targetSize, '目標の');
  const yarns = readYarns(values.targetYarns);
  const empty = yarns.length === 0 && Object.values(size).every((value) => value === null);
  return empty ? null : { size, yarns };
}

/**
 * 編み図の手がかりにする、寸法と糸の欄。編む物の大きさと糸なので、
 * マスコットでは、もとの大きさではなく目標のほうを使う
 */
export const hintKeysOf = (kind: SourceKind) =>
  kind === 'mascot'
    ? ({ size: 'targetSize', yarns: 'targetYarns' } as const)
    : ({ size: 'size', yarns: 'yarns' } as const);

const isFilled = ({ name, color, weight }: Yarn) => `${name}${color}${weight}`.trim() !== '';
/** 何か入れた糸の欄があるか */
export const hasYarn = (yarns: Yarn[]) => yarns.some(isFilled);
const readYarns = (yarns: Yarn[]) =>
  yarns
    .map(({ name, color, weight }) => ({
      name: withoutInvisible(name),
      color: withoutInvisible(color),
      weight: withoutInvisible(weight),
    }))
    .filter(isFilled);

const readSize = (size: FormValues['size'], prefix: string): Size => ({
  heightMm: readNumber(size.heightMm, `${prefix}高さ`, LIMITS.size),
  widthMm: readNumber(size.widthMm, `${prefix}幅`, LIMITS.size),
  depthMm: readNumber(size.depthMm, `${prefix}奥行き`, LIMITS.size),
});

/** 全角の数字も受け付ける */
function readNumber(text: string, label: string, { min, max }: { min: number; max: number }) {
  const normalized = withoutInvisible(text).normalize('NFKC').trim();
  if (normalized === '') return null;
  const value = /^[0-9]+(?:\.[0-9]+)?$/.test(normalized) ? Number(normalized) : NaN;
  if (value >= min && value <= max) return value;
  throw new FormError(`${label}は、${String(min)} から ${String(max)} までの数で入れてください。`);
}
