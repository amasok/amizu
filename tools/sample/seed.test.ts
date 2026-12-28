import { expect, it } from 'vitest';
import { readArguments } from './seed.ts';

it('見本を入れる道は、手元の DB にしか届かない', () => {
  const { wrangler, emails } = readArguments(['--persist-to', '/x --remote', 'a@example.com']);
  expect(emails).toEqual(['a@example.com']);
  expect(wrangler).toEqual([
    ...['wrangler', 'd1', 'execute', 'DB', '--local', '--yes'],
    '--persist-to=/x --remote',
  ]);
  for (const args of [['--remote'], ['--env', 'production'], ['--env=development'], ['-e', 'x']]) {
    expect(() => readArguments(args)).toThrow();
  }
  // 後ろの引数で環境を足されても、アドレスとして扱うだけで、wrangler には渡さない
  expect(readArguments(['--', '--remote']).wrangler).not.toContain('--remote');
});
