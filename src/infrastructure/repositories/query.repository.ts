import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { buildScope } from './scope';

// Column sets the material/zone/stockpile scope is applied to.
const BUCKET_COLS = {
  material: 'material_id',
  zone: 'zone_id',
  stockpile: 'stockpile_id',
};
const STOCKPILE_COLS = {
  material: 's."materialVariantId"',
  zone: 's."zoneId"',
  stockpile: 's.id',
};
const TX_COLS = {
  material: 't."materialId"',
  zone: 't."zoneId"',
  stockpile: 't."stockpileId"',
};

export interface FlowRow {
  materialId: string;
  transactionType: string;
  bucket: Date;
  sumKg: number;
  txCount: number;
}

export interface StockRow {
  stockpileId: string;
  materialId: string;
  bucket: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  adjustments: unknown[] | null;
}

export interface CarryInRow {
  stockpileId: string;
  materialId: string;
  close: number;
}

/**
 * Read path. Local-timezone bucketing is done with the DST-aware 3-arg
 * date_trunc(unit, bucket_start, tz). Optional zone/pile filters use the
 * `($n IS NULL OR col = ANY($n))` pattern so the SQL stays static.
 */
@Injectable()
export class QueryRepository {
  constructor(private readonly prisma: PrismaService) {}

  flowSeries(
    unit: string,
    tz: string,
    materialIds: string[],
    types: string[],
    zoneIds: string[] | null,
    stockpileIds: string[] | null,
    from: Date,
    to: Date,
  ): Promise<FlowRow[]> {
    return this.prisma.$queryRawUnsafe<FlowRow[]>(
      `
      SELECT material_id      AS "materialId",
             transaction_type AS "transactionType",
             date_trunc($1, bucket_start, $2) AS "bucket",
             sum(sum_kg)         AS "sumKg",
             sum(tx_count)::int  AS "txCount"
      FROM flow_bucket
      WHERE ${buildScope(BUCKET_COLS, { material: 3, zone: 5, stockpile: 6 })}
        AND transaction_type = ANY($4::text[])
        AND bucket_start >= $7 AND bucket_start < $8
      GROUP BY 1, 2, 3
      ORDER BY 1, 2, 3
      `,
      unit,
      tz,
      materialIds,
      types,
      zoneIds,
      stockpileIds,
      from,
      to,
    );
  }

  stockBase(
    unit: string,
    tz: string,
    materialIds: string[],
    zoneIds: string[] | null,
    stockpileIds: string[] | null,
    from: Date,
    to: Date,
  ): Promise<StockRow[]> {
    // Reduce to ONE candle per (pile, output-bucket) in SQL — open=first,
    // close=last, high=max, low=min, adjustments concatenated — so we transfer
    // ~(piles × output buckets) rows to Node instead of every base bucket.
    return this.prisma.$queryRawUnsafe<StockRow[]>(
      `
      SELECT stockpile_id AS "stockpileId",
             material_id  AS "materialId",
             date_trunc($1, bucket_start, $2) AS "bucket",
             (array_agg(open_kg  ORDER BY bucket_start ASC))[1]  AS "open",
             max(high_kg) AS "high",
             min(low_kg)  AS "low",
             (array_agg(close_kg ORDER BY bucket_start DESC))[1] AS "close",
             jsonb_agg(adjustments) FILTER (WHERE adjustments IS NOT NULL) AS "adjustments"
      FROM stock_bucket
      WHERE ${buildScope(BUCKET_COLS, { material: 3, zone: 4, stockpile: 5 })}
        AND bucket_start >= $6 AND bucket_start < $7
      GROUP BY stockpile_id, material_id, date_trunc($1, bucket_start, $2)
      ORDER BY stockpile_id, "bucket"
      `,
      unit,
      tz,
      materialIds,
      zoneIds,
      stockpileIds,
      from,
      to,
    );
  }

  /** Each pile's latest close strictly before `from` (carry-in / opening stock). */
  stockCarryIn(
    materialIds: string[],
    zoneIds: string[] | null,
    stockpileIds: string[] | null,
    from: Date,
  ): Promise<CarryInRow[]> {
    // Per-pile latest close strictly before `from`, via the (stockpile_id,
    // bucket_start DESC) index (one lookup per pile) rather than a scan+sort.
    return this.prisma.$queryRawUnsafe<CarryInRow[]>(
      `
      SELECT s.id AS "stockpileId", s."materialVariantId" AS "materialId", latest.close_kg AS "close"
      FROM "Stockpile" s
      JOIN LATERAL (
        SELECT b.close_kg FROM stock_bucket b
        WHERE b.stockpile_id = s.id AND b.bucket_start < $4
        ORDER BY b.bucket_start DESC LIMIT 1
      ) latest ON true
      WHERE ${buildScope(STOCKPILE_COLS, { material: 1, zone: 2, stockpile: 3 })}
      `,
      materialIds,
      zoneIds,
      stockpileIds,
      from,
    );
  }

  /**
   * Per-pile drift check: bucket-derived current stock (latest close) vs an
   * INDEPENDENT ground truth computed straight from the log (last inventory
   * check + sum of later flows) — a different code path than the candle build,
   * so a mismatch reveals a bug in either.
   */
  stockDrift(
    materialIds: string[] | null,
    zoneIds: string[] | null,
    stockpileIds: string[] | null,
  ): Promise<{ stockpileId: string; bucketKg: number; truthKg: number }[]> {
    return this.prisma.$queryRawUnsafe(
      `
      WITH lc AS (
        SELECT DISTINCT ON (t."stockpileId")
               t."stockpileId" AS sp, t."timestamp" AS cp_ts, t."modifiedAmount" AS cp_abs
        FROM "MaterialTransaction" t
        WHERE t.deleted = false AND t."transactionType" = 'INVENTORY_CHECK'
          AND t."timestamp" <= now()
        ORDER BY t."stockpileId", t."timestamp" DESC, t.id DESC
      ),
      truth AS (
        SELECT t."stockpileId" AS sp,
               COALESCE(max(lc.cp_abs), 0)
               + COALESCE(sum(t.amount) FILTER (
                   WHERE t."transactionType" <> 'INVENTORY_CHECK'
                     AND (lc.cp_ts IS NULL OR t."timestamp" > lc.cp_ts)
                 ), 0) AS truth_kg
        FROM "MaterialTransaction" t
        LEFT JOIN lc ON lc.sp = t."stockpileId"
        WHERE t.deleted = false
          AND t."timestamp" <= now()
          AND ${buildScope(TX_COLS, { material: 1, zone: 2, stockpile: 3 }, { materialRequired: false })}
        GROUP BY t."stockpileId"
      ),
      latest AS (
        SELECT DISTINCT ON (stockpile_id) stockpile_id AS sp, close_kg
        FROM stock_bucket
        WHERE ${buildScope(BUCKET_COLS, { material: 1, zone: 2, stockpile: 3 }, { materialRequired: false })}
          AND bucket_start <= now()
        ORDER BY stockpile_id, bucket_start DESC
      )
      SELECT truth.sp AS "stockpileId",
             COALESCE(latest.close_kg, 0) AS "bucketKg",
             truth.truth_kg AS "truthKg"
      FROM truth
      LEFT JOIN latest ON latest.sp = truth.sp
      `,
      materialIds,
      zoneIds,
      stockpileIds,
    );
  }

  currentStock(
    materialIds: string[],
    zoneIds: string[] | null,
    stockpileIds: string[] | null,
  ): Promise<{ materialId: string; totalKg: number }[]> {
    // Drive from the (small) Stockpile dimension and do ONE indexed latest-bucket
    // lookup per pile (idx_stock_sp_start_desc), instead of scanning + sorting
    // every bucket of the material.
    return this.prisma.$queryRawUnsafe(
      `
      SELECT s."materialVariantId" AS "materialId", COALESCE(sum(latest.close_kg), 0) AS "totalKg"
      FROM "Stockpile" s
      LEFT JOIN LATERAL (
        SELECT b.close_kg FROM stock_bucket b
        WHERE b.stockpile_id = s.id AND b.bucket_start <= now()
        ORDER BY b.bucket_start DESC
        LIMIT 1
      ) latest ON true
      WHERE ${buildScope(STOCKPILE_COLS, { material: 1, zone: 2, stockpile: 3 })}
      GROUP BY s."materialVariantId"
      `,
      materialIds,
      zoneIds,
      stockpileIds,
    );
  }
}
