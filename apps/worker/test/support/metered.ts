/** 書いた行と読んだ行の数を足していく D1 */
export function metered(database: D1Database) {
  let rows = 0;
  let rowsRead = 0;
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const add = <T extends D1Result>(result: T): T => {
    rows += result.meta.rows_written;
    rowsRead += result.meta.rows_read;
    return result;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const all = async () => add(await statement.all());
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      all,
      run: async () => add(await statement.run()),
      // raw() は書いた数を返さないので、all() から作る
      raw: async () => (await all()).results.map((row) => Object.values(row)),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  const DB = {
    prepare: (query: string) => wrap(database.prepare(query)),
    batch: async (statements: D1PreparedStatement[]) =>
      (await database.batch(statements.map((one) => originals.get(one) ?? one))).map(add),
  } as unknown as D1Database;
  return { DB, written: () => rows, read: () => rowsRead };
}
