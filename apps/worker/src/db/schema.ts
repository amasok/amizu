import type { PhotoView, SourceKind, Status, Target, Visibility, Yarn } from '@amizu/contract';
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
  },
  (table) => [primaryKey({ columns: [table.workId, table.id] })],
);

export const photoStorage = sqliteTable('photo_storage', {
  id: integer().primaryKey(),
  bytes: integer().notNull(),
});
