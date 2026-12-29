import type {
  Device,
  PhotoMarks,
  PhotoView,
  Scope,
  SourceKind,
  Status,
  Target,
  Visibility,
  Yarn,
} from '@amizu/contract';
import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// 列の形だけを写す。制約は migrations/ が決める

export const users = sqliteTable('users', {
  id: text().primaryKey(),
  email: text().notNull(),
  createdAt: integer('created_at').notNull(),
});

export const works = sqliteTable('works', {
  id: text().primaryKey(),
  ownerId: text('owner_id').notNull(),
  visibility: text().$type<Visibility>().notNull(),
  status: text().$type<Status>().notNull(),
  version: integer().notNull(),
  name: text().notNull(),
  sourceKind: text('source_kind').$type<SourceKind>().notNull(),
  heightMm: real('height_mm'),
  widthMm: real('width_mm'),
  depthMm: real('depth_mm'),
  yarns: text({ mode: 'json' }).$type<Yarn[]>().notNull(),
  hookSize: text('hook_size').notNull(),
  gaugeStitchMm: real('gauge_stitch_mm'),
  gaugeRoundMm: real('gauge_round_mm'),
  target: text({ mode: 'json' }).$type<Target>(),
  memo: text().notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const dailyUsage = sqliteTable('daily_usage', {
  day: text().primaryKey(),
  rowsWritten: integer('rows_written').notNull(),
});

export const photos = sqliteTable(
  'photos',
  {
    workId: text('work_id').notNull(),
    id: text().notNull(),
    view: text().$type<PhotoView>().notNull(),
    note: text().notNull(),
    bytes: integer().notNull(),
    createdAt: integer('created_at').notNull(),
    discardAfter: integer('discard_after'),
    marks: text({ mode: 'json' }).$type<PhotoMarks>().notNull(),
  },
  (table) => [primaryKey({ columns: [table.workId, table.id] })],
);

export const photoStorage = sqliteTable('photo_storage', {
  id: integer().primaryKey(),
  bytes: integer().notNull(),
});

export const patternVersions = sqliteTable(
  'pattern_versions',
  {
    workId: text('work_id').notNull(),
    number: integer().notNull(),
    reason: text().notNull(),
    authorId: text('author_id').notNull(),
    tokenId: text('token_id'),
    tokenName: text('token_name'),
    createdAt: integer('created_at').notNull(),
    confirmedAt: integer('confirmed_at'),
    bytes: integer().notNull(),
    pattern: text().notNull(),
  },
  (table) => [primaryKey({ columns: [table.workId, table.number] })],
);

export const patternStorage = sqliteTable('pattern_storage', {
  id: integer().primaryKey(),
  bytes: integer().notNull(),
});

export const emailCodes = sqliteTable('email_codes', {
  id: text().primaryKey(),
  email: text().notNull(),
  codeHmac: text('code_hmac').notNull(),
  failures: integer().notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull(),
  startedAt: integer('started_at').notNull(),
  usedAt: integer('used_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const passkeys = sqliteTable('passkeys', {
  id: text().primaryKey(),
  userId: text('user_id').notNull(),
  publicKey: text('public_key').notNull(),
  signCount: integer('sign_count').notNull(),
  device: text().$type<Device>().notNull(),
  createdAt: integer('created_at').notNull(),
  lastUsedAt: integer('last_used_at'),
});

export const tokens = sqliteTable('tokens', {
  tokenHash: text('token_hash').primaryKey(),
  id: text().notNull(),
  userId: text('user_id').notNull(),
  name: text().notNull(),
  scope: text().$type<Scope>().notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  lastUsedAt: integer('last_used_at'),
});

export const usedChallenges = sqliteTable('used_challenges', {
  value: text().primaryKey(),
  expiresAt: integer('expires_at').notNull(),
});

export const loginCounts = sqliteTable(
  'login_counts',
  {
    name: text().notNull(),
    period: text().notNull(),
    amount: integer().notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.name, table.period] })],
);
