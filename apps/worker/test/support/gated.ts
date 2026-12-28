/** `pattern` に合う文を、`open` を呼ぶまで実行しない D1。割り込みの順番を決めて試す。`batch` の中の文は止めない */
export function gated(database: D1Database, pattern: RegExp) {
  const reached = Promise.withResolvers<undefined>();
  const opened = Promise.withResolvers<undefined>();
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement, held: boolean): D1PreparedStatement => {
    const hold = async () => {
      if (!held) return;
      reached.resolve(undefined);
      await opened.promise;
    };
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), held),
      all: async () => (await hold(), statement.all()),
      run: async () => (await hold(), statement.run()),
      raw: async () => (await hold(), statement.raw()),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  const DB = {
    prepare: (query: string) => wrap(database.prepare(query), pattern.test(query)),
    batch: (statements: D1PreparedStatement[]) =>
      database.batch(statements.map((one) => originals.get(one) ?? one)),
  } as unknown as D1Database;
  return {
    DB,
    reached: reached.promise,
    open: () => {
      opened.resolve(undefined);
    },
  };
}
