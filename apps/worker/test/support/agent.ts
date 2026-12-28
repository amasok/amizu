import type { SaveVersion, Work } from '@amizu/contract';
import { parsePattern } from '@amizu/pattern';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { bear } from '../../../../packages/pattern/test/samples.ts';
import { takeRows } from '../../src/db/daily-usage.ts';
import { users } from '../../src/db/schema.ts';
import { patternStore } from '../../src/patterns/store.ts';
import type { Server } from './server.ts';

export { bear };

/** `email` の人のトークンを使うエージェント。MCP を通さずに、保存の関数を直に呼ぶ */
export class Agent {
  private readonly server: Server;
  private readonly email: string;

  constructor(server: Server, email: string) {
    this.server = server;
    this.email = email;
  }

  async store() {
    const { env } = this.server;
    const [user] = await drizzle(env.DB).select().from(users).where(eq(users.email, this.email));
    if (!user) throw new Error('先にログインする');
    return patternStore(
      { d1: env.DB, limit: Number(env.PATTERN_STORAGE_LIMIT) },
      { userId: user.id, tokenId: 'example-token', tokenName: 'ためし用' },
      () => this.server.time,
      (rows) => takeRows(env.DB, Number(env.DAILY_ROW_LIMIT), this.server.time, rows),
    );
  }

  async save(
    work: Pick<Work, 'id'>,
    base: number,
    changed: Partial<SaveVersion & { pattern: unknown }> = {},
  ) {
    const store = await this.store();
    const { pattern = bear, ...input } = changed;
    const parsed = parsePattern(pattern);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    return store.save(work.id, {
      base,
      reason: '形を直した',
      ...input,
      pattern: parsed.pattern,
    });
  }
}
