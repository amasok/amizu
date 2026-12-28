import type { Part } from './schema.ts';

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
