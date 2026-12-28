import type { Version, Work } from '@amizu/contract';
import { parsePattern, type Pattern } from '@amizu/pattern';
import { getVersion, getWork } from './api.ts';

export interface LoadedPattern {
  version: Version;
  /** この画面では読めない編み図なら null */
  pattern: Pattern | null;
}

/** 編み図は、エージェントが書いた信用できない値。確かめてから使う */
async function load(workId: string, number: number): Promise<LoadedPattern> {
  const { pattern, ...version } = await getVersion(workId, number);
  const parsed = parsePattern(pattern);
  return { version, pattern: parsed.ok ? parsed.pattern : null };
}

/** `useLoaded` に渡す 1 つの文字列にする。番号を省くと、いちばん新しい版 */
export const patternKey = (workId: string, number?: number) =>
  number === undefined ? workId : `${workId}/${String(number)}`;
const readKey = (key: string): [string, number | undefined] => {
  const [workId = '', number] = key.split('/');
  return [workId, number === undefined ? undefined : Number(number)];
};

export const loadPattern = (key: string): Promise<LoadedPattern> => {
  const [workId, number = 0] = readKey(key);
  return load(workId, number);
};

/** 作品と版。版がまだなければ `loaded` は null */
export async function loadWorkAndPattern(
  key: string,
): Promise<{ work: Work; loaded: LoadedPattern | null }> {
  const [workId, number] = readKey(key);
  const work = await getWork(workId);
  const shown = number ?? work.latestVersion?.number;
  return { work, loaded: shown === undefined ? null : await load(workId, shown) };
}
