import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('target.sh', import.meta.url));
const workflows = new URL('../../.github/workflows/', import.meta.url);

describe('出す先', () => {
  let repository = '';
  let merged = '';
  let unmerged = '';

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.com', ...args], {
      cwd: repository,
      encoding: 'utf8',
      // 手元の git の設定 (署名やフック) を使わない
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim();
  const commit = () => {
    git('commit', '--quiet', '--allow-empty', '--message', 'x');
    return git('rev-parse', 'HEAD');
  };
  const target = (ref: string, sha: string) => {
    const { status, stdout } = spawnSync(script, {
      cwd: repository,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_REF: ref, GITHUB_SHA: sha },
    });
    return { status, lines: stdout.split('\n').filter(Boolean) };
  };

  beforeAll(() => {
    repository = mkdtempSync(join(tmpdir(), 'amizu-target-'));
    git('init', '--quiet');
    merged = commit();
    git('update-ref', 'refs/remotes/origin/main', commit());
    unmerged = commit();
  });
  afterAll(() => {
    rmSync(repository, { recursive: true });
  });

  it('main は開発環境に出す', () => {
    expect(target('refs/heads/main', merged)).toEqual({
      status: 0,
      lines: [
        'environment=development',
        'host=amizu-dev.kounoco.net',
        `version=${merged.slice(0, 12)}`,
      ],
    });
  });

  it('main に入ったコミットの vX.Y.Z のタグは、本番に出す', () => {
    expect(target('refs/tags/v1.20.3', merged)).toEqual({
      status: 0,
      lines: ['environment=production', 'host=amizu.kounoco.net', 'version=v1.20.3'],
    });
  });

  it('main に入っていないコミットのタグは断る', () => {
    expect(target('refs/tags/v1.0.0', unmerged)).toEqual({ status: 1, lines: [] });
  });

  it.each([
    'refs/tags/v1',
    'refs/tags/v1.0',
    'refs/tags/v01.0.0',
    'refs/tags/v1.0.0-rc.1',
    'refs/tags/v1.0.0\nhost=example.com',
    'refs/heads/other',
    'refs/heads/v1.0.0',
    'refs/pull/1/merge',
  ])('%j は断る', (ref) => {
    expect(target(ref, merged)).toEqual({ status: 1, lines: [] });
  });
});

describe('ワークフロー', () => {
  const texts = readdirSync(workflows).map((name) =>
    readFileSync(new URL(name, workflows), 'utf8'),
  );
  const release = readFileSync(new URL('release.yml', workflows), 'utf8');

  it('外部の Action は、コミットの SHA で固定する', () => {
    const uses = texts.flatMap((text) =>
      [...text.matchAll(/uses: *(\S+)/g)].map(([, name]) => name),
    );
    expect(uses.length).toBeGreaterThan(0);
    for (const name of uses) expect(name).toMatch(/^\.\/|@[0-9a-f]{40}$/);
  });

  it('デプロイは push だけで動き、フォークの PR からは動かない', () => {
    expect(/^on:\n((?: .*\n)+)/m.exec(release)?.[1]).toBe(
      "  push:\n    branches: [main]\n    tags: ['v*']\n",
    );
    for (const text of texts) expect(text).not.toMatch(/pull_request_target|workflow_run|: write/);
  });

  it('用意ができるまで、build も deploy も動かない', () => {
    const jobs = release.split(/^(?= {2}\w+:$)/m);
    for (const name of ['build', 'deploy']) {
      const job = jobs.find((text) => text.startsWith(`  ${name}:\n`));
      expect(job).toMatch(/^ {4}if: vars\.DEPLOY_ENABLED == 'true'$/m);
    }
  });

  it('wrangler が、アカウント名を公開のログに出さない', () => {
    // 権限のエラーのとき、ふつうのログとして whoami の表 (既定の名前はメールアドレス入り) を出す
    expect(release).toMatch(/^ {6}WRANGLER_LOG: warn$/m);
  });

  it('秘密の値は、deploy のジョブの、要る手順にだけ渡す', () => {
    const steps = texts.join('\n').split(/^ {6}- /m);
    const holders = steps.filter((step) => step.includes('secrets.'));
    const deploy = release.slice(release.indexOf('\n  deploy:\n'));
    expect(holders.map((step) => step.split('\n')[0])).toEqual([
      'name: Write the deploy config',
      'name: Migrate the database',
      'name: Deploy',
    ]);
    for (const step of holders) expect(deploy).toContain(step);
    expect(texts.join('\n')).not.toMatch(/secrets: *inherit|toJSON/);
  });
});
