/**
 * Bucketing configuration (the active resolution).
 *
 * Static config lives here (git-tracked, type-safe) rather than in a DB table.
 * Changing the resolution = edit this + re-run `generateBuckets`.
 *
 *  - `intervalSql` is passed to Postgres `date_bin(...)`.
 *  - `origin` is a FIXED anchor so bucket boundaries are stable across rebuilds;
 *    never derive it from data.
 *
 * Storage is UTC; customer timezones are applied at query time (M4) via the
 * tz-aware `date_trunc(unit, bucket_start, :tz)`.
 */
import { DateTime } from 'luxon';

export const BUCKET_CONFIG = {
  resolution: '1h',
  intervalSql: '1 hour',
  origin: DateTime.utc(2000, 1, 1).toJSDate(),
} as const;

export type BucketConfig = typeof BUCKET_CONFIG;
