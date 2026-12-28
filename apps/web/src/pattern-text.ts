import type { Version } from '@amizu/contract';
import {
  type Accessory,
  describePlacements,
  type Materials,
  type Part,
  type Pattern,
} from '@amizu/pattern';
import { dateText, dayOf } from './settings-text.ts';

export const STUFFINGS: Record<Part['stuffing'], string> = {
  firm: '綿はしっかり',
  light: '綿は軽く',
  none: '綿なし',
};

/** 立ち上がりの鎖と、終わりの引き抜きは、表にも目数にも出てこない */
export const MODES: Record<Part['mode'], string> = {
  spiral: '立ち上がりなしで、ぐるぐる編む',
  joined: '段ごとに鎖で立ち上がり、終わりを引き抜いてつなぐ（どちらも目数に入れない）',
  flat: '段ごとに裏返して、往復に編む（立ち上がりの鎖は目数に入れない）',
};

/** 版を書いた人。トークンの名前は利用者が付けるので、かぎ括弧に入れて、ほかの文と分ける */
export const writerText = ({ by, agentName }: Pick<Version, 'by' | 'agentName'>): string =>
  by === 'person' ? '人' : agentName === null ? 'エージェント' : `エージェント「${agentName}」`;

/** 「きのう 21:14」。端末の時刻で書く */
export function momentText(time: number, now: number): string {
  const days = dayOf(now) - dayOf(time);
  const day = days === 0 ? '今日' : days === 1 ? 'きのう' : dateText(time, now);
  const date = new Date(time);
  return `${day} ${String(date.getHours())}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 続く数をまとめる。「1〜5、8〜13」。小さい順に渡す */
export function rangesText(numbers: readonly number[]): string {
  const ranges: [number, number][] = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last?.[1] === number - 1) last[1] = number;
    else ranges.push([number, number]);
  }
  return ranges
    .map(([from, to]) => (from === to ? String(from) : `${String(from)}〜${String(to)}`))
    .join('、');
}

/** 糸を使う所。部品のすべての段で使うなら、部品の名前だけ */
export function yarnUseText(
  { part, rounds }: Materials['yarns'][number]['uses'][number],
  parts: readonly Part[],
): string {
  const found = parts.find(({ id }) => id === part);
  const name = found?.name ?? part;
  return rounds.length === found?.rounds.length ? name : `${name}の ${rangesText(rounds)} 段`;
}

/** 糸と付属品のほかに要るもの */
export const toolsText = (hookSize: string, parts: readonly Part[]): string =>
  [
    hookSize && `かぎ針 ${hookSize}`,
    'とじ針',
    parts.some(({ stuffing }) => stuffing !== 'none') && '手芸綿',
  ]
    .filter(Boolean)
    .join('、');

/** 組み立ての順番。さし目は、綿を詰めて閉じる前でないと付けられないので、初めにする */
export function assemblySteps(pattern: Pattern): string[] {
  const { parts, accessories } = pattern;
  const stepsOf = ({ name, placements }: Part | Accessory, end: string) =>
    describePlacements(pattern, placements).map((place) => `${name}を、${place}に${end}`);
  const isEye = ({ kind }: Accessory) => kind === 'safety-eye';
  return [
    ...accessories.filter(isEye).flatMap((one) => stepsOf(one, '差す（綿を詰める前）')),
    ...parts.flatMap((one) => stepsOf(one, '付ける')),
    ...accessories.filter((one) => !isEye(one)).flatMap((one) => stepsOf(one, '付ける')),
  ];
}

/** 外れると、小さな子が飲み込みうるもの */
const LOOSE: readonly Accessory['kind'][] = ['safety-eye', 'button', 'nose', 'ring'];
export const hasLooseParts = (accessories: readonly Accessory[]) =>
  accessories.some(({ kind }) => LOOSE.includes(kind));

/** 編み目の帯に描く V の上限。いちばん狭い画面でも、1 行に収まる数 */
const STRIP = 44;

/** 編み目の帯。同じ色が続く所をまとめる。目が多い段は、割合を保って間引く */
export function stripOf(yarns: readonly string[]): { yarn: string; from: number; count: number }[] {
  const size = Math.min(yarns.length, STRIP);
  const runs: { yarn: string; from: number; count: number }[] = [];
  for (let i = 0; i < size; i += 1) {
    const yarn = yarns[Math.floor((i * yarns.length) / size)] ?? '';
    const last = runs.at(-1);
    if (last?.yarn === yarn) last.count += 1;
    else runs.push({ yarn, from: i, count: 1 });
  }
  return runs;
}
