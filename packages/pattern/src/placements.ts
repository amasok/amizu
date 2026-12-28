import type { Part, Pattern, Placement } from './schema.ts';

type Placed = Pick<Part, 'id' | 'placements'>;

/** 付ける相手をたどって元に戻る組。1 つの部品は 1 つの組にだけ入る。ない部品への参照は無視する */
export const findCycles = (parts: readonly Placed[]): string[][] => {
  const ids = new Set(parts.map(({ id }) => id));
  const rest = new Map(
    parts.map(({ id, placements }) => [
      id,
      new Set(placements.map(({ to }) => to).filter((to) => ids.has(to))),
    ]),
  );
  const cycles: string[][] = [];
  const nextOf = (id: string) => [...(rest.get(id) ?? [])].find((to) => rest.has(to));
  while (rest.size > 0) {
    const free = [...rest.keys()].filter((id) => nextOf(id) === undefined);
    if (free.length > 0) {
      for (const id of free) rest.delete(id);
      continue;
    }
    // 残りはどれも相手が残っているので、たどれば必ず同じ部品に戻る
    const trail: string[] = [];
    let at = [...rest.keys()][0];
    while (at !== undefined && !trail.includes(at)) {
      trail.push(at);
      at = nextOf(at);
    }
    const cycle = at === undefined ? trail : trail.slice(trail.indexOf(at));
    cycles.push(cycle);
    for (const id of cycle) rest.delete(id);
  }
  return cycles;
};

/**
 * 部品ごとの編む個数。`placements` は相手 1 個あたりの付け方なので、相手の個数を掛けて足す。
 * どこにも付けない部品は 1 個。輪と、ない部品への参照がないことが前提
 */
export const countPieces = (parts: readonly Placed[]): Map<string, number> => {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const counts = new Map<string, number>();
  const visit = (id: string): number => {
    const known = counts.get(id);
    if (known !== undefined) return known;
    const placements = byId.get(id)?.placements ?? [];
    const total =
      placements.length === 0 ? 1 : placements.reduce((sum, { to }) => sum + visit(to), 0);
    counts.set(id, total);
    return total;
  };
  for (const { id } of parts) visit(id);
  return counts;
};

export const countPlaced = (
  placements: readonly { to: string }[],
  pieces: ReadonlyMap<string, number>,
): number => placements.reduce((sum, { to }) => sum + (pieces.get(to) ?? 0), 0);

const turn = (angle: number) =>
  angle === 0
    ? '正面'
    : Math.abs(angle) === 180
      ? '背面'
      : `${angle > 0 ? '右' : '左'} ${String(Math.abs(angle))} 度`;
const tiltText = (tilt: number) => (tilt === 0 ? '' : `、傾き ${String(tilt)} 度`);

/** 付ける所を、相手と段ごとに 1 つの文にする。例「頭の 9 段目、左右 22 度」 */
export const describePlacements = (
  pattern: Pattern,
  placements: readonly Placement[],
): string[] => {
  const names = new Map(pattern.parts.map(({ id, name }) => [id, name]));
  const groups = Map.groupBy(placements, ({ to, round, note, attach }) =>
    JSON.stringify([to, round, note, attach === 'start']),
  );
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    if (first === undefined) return [];
    const { to, round, note, attach } = first;
    const rest = [...group];
    const turns: string[] = [];
    for (let one = rest.shift(); one !== undefined; one = rest.shift()) {
      const { angle, tilt } = one;
      // 正面と背面には、左右の相手がない
      const paired = angle !== 0 && Math.abs(angle) !== 180;
      const pair = paired
        ? rest.findIndex((other) => other.angle === -angle && other.tilt === tilt)
        : -1;
      if (pair >= 0) rest.splice(pair, 1);
      const at = pair >= 0 ? `左右 ${String(Math.abs(angle))} 度` : turn(angle);
      turns.push(at + tiltText(tilt));
    }
    const where = `${names.get(to) ?? to}の ${String(round)} 段目、${turns.join('・')}`;
    const extra = [attach === 'start' ? '編み始めの側を付ける' : '', note]
      .filter(Boolean)
      .join('。');
    return extra === '' ? where : `${where}（${extra}）`;
  });
};
