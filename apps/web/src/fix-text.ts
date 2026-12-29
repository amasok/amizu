import { withoutInvisible } from '@amizu/contract';
import type { Pattern } from '@amizu/pattern';

/** 選べる違い。`shape` は「もっと〜」、`fault` は「〜が違う」、`missing` は足りない部品 */
export const DIFFERENCES = [
  { id: 'bigger', label: 'もっと大きく', kind: 'shape' },
  { id: 'smaller', label: 'もっと小さく', kind: 'shape' },
  { id: 'rounder', label: 'もっと丸く', kind: 'shape' },
  { id: 'thinner', label: 'もっと細く', kind: 'shape' },
  { id: 'longer', label: 'もっと長く', kind: 'shape' },
  { id: 'shorter', label: 'もっと短く', kind: 'shape' },
  { id: 'place', label: '位置が違う', kind: 'fault' },
  { id: 'color', label: '色が違う', kind: 'fault' },
  { id: 'missing', label: '足りない部品がある', kind: 'missing' },
] as const;
type Difference = (typeof DIFFERENCES)[number];
export type DifferenceId = Difference['id'];

/** 選べる部品か付属品 */
export interface Target {
  key: string;
  name: string;
  /** 名前だけでは見分けられないときに添える ID */
  id: string | null;
}

/** 部品の名前ではなく、作品の全体 */
export const WHOLE: Target = { key: 'whole', name: '全体', id: null };

/** 1 件の直し。どちらも、選んだものの印 */
export interface Fix {
  targets: ReadonlySet<string>;
  differences: ReadonlySet<DifferenceId>;
}
export const NO_FIX: Fix = { targets: new Set(), differences: new Set() };
export const isEmptyFix = ({ targets, differences }: Fix) =>
  targets.size === 0 && differences.size === 0;

/** 部品と付属品。部品の名前は重なってよい */
export function targetsOf({ parts, accessories }: Pattern): Target[] {
  const all = [
    ...parts.map(({ id, name }) => ({ key: `part/${id}`, id, name })),
    ...accessories.map(({ id, name }) => ({ key: `accessory/${id}`, id, name })),
  ];
  const names = [WHOLE, ...all].map(({ name }) => name);
  return all.map((one) => ({
    ...one,
    id: names.filter((name) => name === one.name).length > 1 ? one.id : null,
  }));
}

/** 改行・制御文字・文字の向きを変える文字を除き、1 行にする */
const oneLine = (text: string) =>
  withoutInvisible(text)
    .replace(/[\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}\p{Cs}]/gu, '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();

/** 人やエージェントが付けた名前。中のかぎかっこで、文の続きに見えないようにする */
const quoted = (name: string) =>
  `「${oneLine(name).replace(/[「｢]/g, '『').replace(/[」｣]/g, '』')}」`;

const targetText = (target: Target) =>
  target === WHOLE
    ? WHOLE.name
    : quoted(target.name) + (target.id === null ? '' : `（ID: ${target.id}）`);

/** 1 件の直しの文。「「耳」をもっと大きく。」。選んだ順ではなく、いつも並びの順に書く */
export function fixText({ targets, differences }: Fix, all: readonly Target[]): string {
  const who = [WHOLE, ...all]
    .filter(({ key }) => targets.has(key))
    .map(targetText)
    .join('と');
  const labels = (kind: Difference['kind']) =>
    DIFFERENCES.filter((one) => one.kind === kind && differences.has(one.id)).map(
      ({ label }) => label,
    );
  const shapes = labels('shape');
  const faults = labels('fault').map((label) => label.replace('が違う', ''));
  return [
    shapes.length > 0 && `${who || WHOLE.name}を${shapes.join('、')}。`,
    faults.length > 0 && `${who && `${who}の`}${faults.join('と')}が違うので直して。`,
    differences.has('missing') && `${who && `${who}に`}足りない部品があるので足して。`,
    who && differences.size === 0 && `${who}を直して。`,
  ]
    .filter(Boolean)
    .join('');
}

/** エージェントのチャットに貼る文 */
export function askText(ask: {
  work: string;
  number: number;
  /** 前の版なら、いまの版ではなく、その版から直してもらう */
  isOld: boolean;
  hasPhotos: boolean;
  fixes: readonly Fix[];
  targets: readonly Target[];
  words: string;
}): string {
  const words = oneLine(ask.words);
  return [
    `amizu の${quoted(ask.work)}の版 ${String(ask.number)} を${ask.isOld ? 'もとに' : ''}直して。`,
    ...ask.fixes.map((fix) => fixText(fix, ask.targets)),
    words && (/[。．.！？!?…]$/.test(words) ? words : `${words}。`),
    `直したら 3D の絵を${ask.hasPhotos ? '写真と見比べて' : '確かめて'}、違えば直して。`,
  ].join('');
}
