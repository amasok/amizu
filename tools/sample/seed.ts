// 手元の DB に、見本の作品と編み図を入れる。ログインもトークンも要らないように、SQL で直に入れる。
// Worker のコードには何も足さず、`wrangler d1 execute --local` だけを使うので、デプロイした DB には届かない
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parsePattern } from '../../packages/pattern/src/index.ts';
import { bear, motif } from '../../packages/pattern/test/samples.ts';

const HOUR = 60 * 60 * 1000;
const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

const WORKS = [
  {
    name: '見本のくま',
    hook: '5/0 号',
    versions: [
      { reason: '写真 2 枚と高さ 100 mm から、6 種類の部品に分けて作りました。', accessories: [] },
      { reason: 'さし目を頭の 9 段目に、鼻を口もとに足しました。' },
    ].map(({ reason, ...changed }) => ({ reason, pattern: { ...bear, ...changed } })),
  },
  {
    name: '見本の花のモチーフ',
    hook: '',
    versions: [{ reason: '写真から 3 段のモチーフにしました。', pattern: motif }],
  },
];

/** `email` の人に見本を足す SQL */
export function sampleSql(email: string, now: number): string {
  const owner = `(SELECT id FROM users WHERE email = ${text(email)})`;
  const user = `INSERT INTO users (id, email, created_at)
    VALUES (${text(crypto.randomUUID())}, ${text(email)}, ${String(now)})
    ON CONFLICT (email) DO NOTHING;`;
  const works = WORKS.flatMap(({ name, hook, versions }) => {
    const id = text(crypto.randomUUID());
    const work = `INSERT INTO works (id, owner_id, visibility, status, version, name, source_kind,
        yarns, hook_size, gauge_stitch_mm, gauge_round_mm, memo, created_at, updated_at)
      VALUES (${id}, ${owner}, 'private', 'waiting', 1, ${text(name)}, 'crochet',
        '[]', ${text(hook)}, 5, 5, '', ${String(now)}, ${String(now)});`;
    return [
      work,
      ...versions.map(({ reason, pattern }, index) => {
        const parsed = parsePattern(pattern);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
        const json = JSON.stringify(parsed.pattern);
        const createdAt = now - (versions.length - index) * HOUR;
        return `INSERT INTO pattern_versions
            (work_id, number, reason, author_id, token_id, token_name, created_at, bytes, pattern)
          VALUES (${id}, ${String(index + 1)}, ${text(reason)}, ${owner}, 'sample', '見本',
            ${String(createdAt)}, ${String(Buffer.byteLength(reason + json))}, ${text(json)});`;
      }),
    ];
  });
  return [user, ...works].join('\n');
}

/** 使えるのは、入れる人のアドレスと、手元の DB の置き場所だけ。`--remote` や `--env` は断る */
export function readArguments(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    options: { 'persist-to': { type: 'string' } },
    allowPositionals: true,
  });
  const place = values['persist-to'];
  return {
    emails: positionals.length > 0 ? positionals : ['hana@example.com'],
    wrangler: [
      ...['wrangler', 'd1', 'execute', 'DB', '--local', '--yes'],
      ...(place === undefined ? [] : [`--persist-to=${place}`]),
    ],
  };
}

if (import.meta.main) {
  const { emails, wrangler } = readArguments(process.argv.slice(2));
  const directory = mkdtempSync(join(tmpdir(), 'amizu-sample-'));
  try {
    const file = join(directory, 'sample.sql');
    writeFileSync(file, emails.map((email) => sampleSql(email, Date.now())).join('\n'));
    execFileSync('npx', [...wrangler, `--file=${file}`], {
      cwd: fileURLToPath(new URL('../../apps/worker', import.meta.url)),
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  } finally {
    rmSync(directory, { recursive: true });
  }
}
