import { DateTime } from 'luxon';
import { round, toTonnes } from '../../common/round';

/** One pre-aggregated candle per (pile, output-bucket) from SQL. */
export interface StockBucketRow {
  stockpileId: string;
  bucket: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  /** nested per-base-bucket adjustment arrays (jsonb_agg) — flattened here */
  adjustments: unknown[] | null;
}

/** A pile's opening balance (latest close strictly before the window). */
export interface StockCarryRow {
  stockpileId: string;
  close: number;
}

export interface AdjustmentOut {
  timestamp: string;
  fromKg: number;
  toKg: number;
  deltaKg: number;
}

export interface StockSeriesPoint {
  bucketStart: Date;
  openTonnes: number;
  highTonnes: number;
  lowTonnes: number;
  closeTonnes: number;
  adjustments: AdjustmentOut[] | null;
}

/**
 * Pure stock rollup for ONE material: given per-(pile, output-bucket) candles
 * and each pile's carry-in, produce a summed series in tonnes with carry-forward
 * across buckets where a pile has no activity. No DB/Nest dependency.
 */
export function rollupStockPoints(
  rows: StockBucketRow[],
  carries: StockCarryRow[],
): StockSeriesPoint[] {
  interface Candle {
    open: number;
    high: number;
    low: number;
    close: number;
    adjustments: AdjustmentOut[];
  }

  const piles = new Set<string>([
    ...rows.map((r) => r.stockpileId),
    ...carries.map((c) => c.stockpileId),
  ]);

  const perPile = new Map<string, Map<string, Candle>>();
  for (const p of piles) perPile.set(p, new Map());
  const keyDates = new Map<string, Date>();

  for (const r of rows) {
    const iso = DateTime.fromJSDate(r.bucket).toUTC().toISO()!;
    keyDates.set(iso, r.bucket);
    const adjustments = (r.adjustments ?? []).flat() as AdjustmentOut[];
    perPile.get(r.stockpileId)!.set(iso, {
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      adjustments,
    });
  }

  const sortedKeys = [...keyDates.entries()].sort(
    (a, b) =>
      DateTime.fromJSDate(a[1]).toMillis() -
      DateTime.fromJSDate(b[1]).toMillis(),
  );

  const lastClose = new Map<string, number>();
  for (const p of piles) lastClose.set(p, 0);
  for (const c of carries) lastClose.set(c.stockpileId, c.close);

  const points: StockSeriesPoint[] = [];
  for (const [iso, date] of sortedKeys) {
    let open = 0;
    let high = 0;
    let low = 0;
    let close = 0;
    const adjustments: AdjustmentOut[] = [];
    for (const p of piles) {
      const c = perPile.get(p)!.get(iso);
      if (c) {
        open += c.open;
        high += c.high;
        low += c.low;
        close += c.close;
        lastClose.set(p, c.close);
        if (c.adjustments.length) adjustments.push(...c.adjustments);
      } else {
        const lc = lastClose.get(p)!;
        open += lc;
        high += lc;
        low += lc;
        close += lc;
      }
    }
    points.push({
      bucketStart: date,
      openTonnes: toTonnes(open),
      highTonnes: toTonnes(high),
      lowTonnes: toTonnes(low),
      closeTonnes: toTonnes(close),
      adjustments: adjustments.length
        ? adjustments.map((a) => ({
            timestamp: a.timestamp,
            fromKg: round(a.fromKg, 2),
            toKg: round(a.toKg, 2),
            deltaKg: round(a.deltaKg, 2),
          }))
        : null,
    });
  }
  return points;
}
