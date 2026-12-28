import { eq, or } from 'drizzle-orm';
import { works } from '../db/schema.ts';

/** その人に見える作品の条件。見える人は、作品の中身と写真を直せる */
export const visibleTo = (userId: string) =>
  or(eq(works.ownerId, userId), eq(works.visibility, 'shared'));
