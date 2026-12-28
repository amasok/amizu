import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseJsonc, withDatabaseId } from './config.ts';

const jsonc = readFileSync(new URL('../../apps/worker/wrangler.jsonc', import.meta.url), 'utf8');
const ID = '00000000-1111-2222-3333-444444444444';

describe('JSONC を読む', () => {
  it('wrangler.jsonc を、TypeScript の読み方と同じに読む', () => {
    const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', jsonc) as { config: unknown };
    expect(parseJsonc(jsonc)).toEqual(config);
  });

  it('文字列の中の // と /* とカンマは残す', () => {
    const text = String.raw`{ /* a */ "url": "https://a/*b*/", // "c"
      "quote": "\"// ,]", "list": [1, 2, /* d */ ], }`;
    expect(parseJsonc(text)).toEqual({ url: 'https://a/*b*/', quote: '"// ,]', list: [1, 2] });
  });

  it('読めなければ、中身を出さずに断る', () => {
    expect(() => parseJsonc('{ "secret" ')).toThrow(/^wrangler\.jsonc を読めません$/);
  });
});

describe('デプロイ用の設定ファイル', () => {
  it.each(['development', 'production'])('%s の D1 にだけ ID を足す', (environment) => {
    const config = withDatabaseId(jsonc, environment, ID);
    expect(config.env?.[environment]?.d1_databases?.[0]).toMatchObject({ database_id: ID });
    expect(JSON.stringify(config).split(ID)).toHaveLength(2);
  });

  it.each([
    ['development', undefined],
    ['development', ''],
    ['development', 'amizu-dev'],
    ['staging', ID],
    [undefined, ID],
  ])('環境が %j で ID が %j なら、作らない', (environment, id) => {
    expect(() => withDatabaseId(jsonc, environment, id)).toThrow();
  });
});
