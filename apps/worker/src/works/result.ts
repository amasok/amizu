import type { ErrorCode } from '@amizu/contract';

/** 断った理由。見えない作品は、ない作品と同じ `not_found` にする */
export type Refusal = Extract<
  ErrorCode,
  | 'not_found'
  | 'forbidden'
  | 'conflict'
  | 'too_many_works'
  | 'too_many_photos'
  | 'storage_full'
  | 'newer_version'
  | 'too_many_versions'
  | 'pattern_storage_full'
  | 'daily_limit'
  | 'too_many_requests'
>;
export type Result<T> = { ok: true; value: T } | { ok: false; reason: Refusal };

export const done = <T>(value: T): Result<T> => ({ ok: true, value });
export const refuse = (reason: Refusal): Result<never> => ({ ok: false, reason });
