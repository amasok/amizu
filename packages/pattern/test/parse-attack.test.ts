import { expect, it } from 'vitest';
import { parsePattern } from '../src/index.ts';
import { bear, single } from './samples.ts';

const everyOp = single({
  rounds: [
    [{ st: 'sc', n: 6 }],
    [{ repeat: 6, ops: [{ st: 'inc' }] }],
    [{ together: 2, st: 'sc' }, { skip: 1 }, { same: [{ st: 'dc', n: 2 }] }, { st: 'sc', n: 8 }],
  ],
});

// 手で書いた読み手と zod の知らないキーの扱いがずれると、エラーのない失敗になる
it.each(['__proto__', 'constructor', 'toString'])(
  'どの深さのオブジェクトに %s を足しても、わけを付けて断る',
  (key) => {
    for (const sample of [bear, everyOp]) {
      expect(parsePattern(sample).ok).toBe(true);
      const paths: string[][] = [];
      const walk = (value: unknown, path: string[]) => {
        if (typeof value !== 'object' || value === null) return;
        if (!Array.isArray(value)) paths.push(path);
        for (const [name, child] of Object.entries(value)) walk(child, [...path, name]);
      };
      walk(sample, []);
      for (const path of paths) {
        const copy = JSON.parse(JSON.stringify(sample)) as Record<string, unknown>;
        const target = path.reduce((at, name) => at[name] as Record<string, unknown>, copy);
        // 代入では、`__proto__` が自分のキーにならない
        Object.defineProperty(target, key, { value: { n: 1 }, enumerable: true });
        const result = parsePattern(copy);
        expect(result.ok ? 0 : result.issues.length, path.join('.')).toBeGreaterThan(0);
      }
    }
  },
);
