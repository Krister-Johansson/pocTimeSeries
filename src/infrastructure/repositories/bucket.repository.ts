import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DbClient } from './transaction.repository';
import {
  FLOW_BUCKET,
  STOCK_BUCKET,
  StagingTableSpec,
  createStagingIndexesSql,
  swapStagingSql,
} from './bucket-indexes';

/**
 * Raw-SQL access to the aggregate layer. The rebuild uses date_bin, window
 * functions and gaps-and-islands logic that Prisma's query builder cannot
 * express; the tables themselves are modelled in schema.prisma for type-safety.
 *
 * Timestamps are stored UTC-naive ("timestamp without time zone") and treated
 * as UTC: every read of "timestamp" is wrapped in `AT TIME ZONE 'UTC'` so
 * bucketing is correct regardless of the server's session timezone.
 */
@Injectable()
export class BucketRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Delete ALL bucket rows (used inside the atomic rebuild transaction).
   * DELETE (not TRUNCATE) so concurrent readers keep seeing the old rows via
   * MVCC until the rebuild transaction commits — never an empty window.
   */
  async deleteAllBuckets(client: DbClient = this.prisma): Promise<void> {
    await client.$executeRawUnsafe(`DELETE FROM flow_bucket`);
    await client.$executeRawUnsafe(`DELETE FROM stock_bucket`);
  }

  /** Remove one pile's buckets (before a scoped recompute). */
  async deleteBucketsForStockpile(
    stockpileId: string,
    client: DbClient = this.prisma,
  ): Promise<void> {
    await client.$executeRawUnsafe(
      `DELETE FROM flow_bucket WHERE stockpile_id = $1`,
      stockpileId,
    );
    await client.$executeRawUnsafe(
      `DELETE FROM stock_bucket WHERE stockpile_id = $1`,
      stockpileId,
    );
  }

  /**
   * Per-type flow aggregate. Returns number of rows inserted.
   * Pass `stockpileId` to recompute a single pile (incremental edits).
   */
  async rebuildFlow(
    intervalSql: string,
    origin: Date,
    stockpileId?: string,
    client: DbClient = this.prisma,
    targetTable = 'flow_bucket',
  ): Promise<number> {
    const params: unknown[] = [intervalSql, origin];
    let filter = '';
    if (stockpileId) {
      params.push(stockpileId);
      filter = `AND t."stockpileId" = $3`;
    }
    return client.$executeRawUnsafe(
      `
      INSERT INTO ${targetTable}
        (stockpile_id, material_id, site_id, zone_id, bucket_start, transaction_type,
         sum_kg, tx_count, low_kg, high_kg, avg_kg, first_tx_ts, last_tx_ts, updated_at)
      SELECT
        t."stockpileId", t."materialId", t."siteId", t."zoneId",
        date_bin($1::interval, (t."timestamp" AT TIME ZONE 'UTC'), $2::timestamptz),
        t."transactionType",
        sum(t.amount), count(*)::int, min(t.amount), max(t.amount), avg(t.amount),
        min(t."timestamp" AT TIME ZONE 'UTC'), max(t."timestamp" AT TIME ZONE 'UTC'), now()
      FROM "MaterialTransaction" t
      WHERE t.deleted = false AND t."transactionType" <> 'INVENTORY_CHECK' ${filter}
      GROUP BY 1, 2, 3, 4, 5, 6
      `,
      ...params,
    );
  }

  /**
   * Cumulative stock candle (OHLC) per pile/bucket, plus the list of adjustments
   * (inventory checks) in each bucket for tooltips.
   *
   * Computes a per-transaction running balance in timestamp order, resetting to
   * the absolute value at each INVENTORY_CHECK ("island" boundary), then folds
   * each bucket into open / high / low / close / avg. `fromKg` for an adjustment
   * is the running balance immediately before it (its backdated instant).
   * Returns number of rows inserted.
   */
  async rebuildStock(
    intervalSql: string,
    origin: Date,
    stockpileId?: string,
    client: DbClient = this.prisma,
    targetTable = 'stock_bucket',
  ): Promise<number> {
    const params: unknown[] = [intervalSql, origin];
    let filter = '';
    if (stockpileId) {
      params.push(stockpileId);
      filter = `AND t."stockpileId" = $3`;
    }
    return client.$executeRawUnsafe(
      `
      WITH tx AS (
        SELECT
          t.id,
          t."stockpileId"        AS sp,
          t."materialId"         AS mv,
          t."siteId"             AS site,
          t."zoneId"             AS zone,
          (t."timestamp" AT TIME ZONE 'UTC') AS ts,
          t.amount               AS amount,
          (t."transactionType" = 'INVENTORY_CHECK') AS is_cp,
          t."modifiedAmount"     AS abs_kg,
          date_bin($1::interval, (t."timestamp" AT TIME ZONE 'UTC'), $2::timestamptz) AS bucket_start
        FROM "MaterialTransaction" t
        WHERE t.deleted = false ${filter}
      ),
      islands AS (
        SELECT *,
          sum(CASE WHEN is_cp THEN 1 ELSE 0 END)
            OVER (PARTITION BY sp ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS island
        FROM tx
      ),
      bal AS (
        SELECT *,
          CASE
            WHEN island = 0
              THEN sum(amount) OVER w
            ELSE coalesce(first_value(abs_kg) OVER wi, 0) + sum(amount) OVER wi
          END AS balance_after
        FROM islands
        WINDOW
          w  AS (PARTITION BY sp ORDER BY ts, id ROWS UNBOUNDED PRECEDING),
          wi AS (PARTITION BY sp, island ORDER BY ts, id ROWS UNBOUNDED PRECEDING)
      ),
      bal2 AS (
        SELECT *,
          coalesce(lag(balance_after) OVER (PARTITION BY sp ORDER BY ts, id), 0) AS balance_before
        FROM bal
      ),
      agg AS (
        SELECT
          sp, mv, site, zone, bucket_start,
          (array_agg(balance_before ORDER BY ts ASC, id ASC))[1]   AS open_bal,
          (array_agg(balance_after  ORDER BY ts DESC, id DESC))[1] AS close_bal,
          max(balance_after) AS max_after,
          min(balance_after) AS min_after,
          avg(balance_after) AS avg_after,
          bool_or(is_cp)     AS has_cp,
          jsonb_agg(
            jsonb_build_object(
              'timestamp', ts,
              'fromKg', balance_before,
              'toKg', abs_kg,
              'deltaKg', abs_kg - balance_before
            ) ORDER BY ts, id
          ) FILTER (WHERE is_cp) AS adjustments
        FROM bal2
        GROUP BY sp, mv, site, zone, bucket_start
      )
      INSERT INTO ${targetTable}
        (stockpile_id, material_id, site_id, zone_id, bucket_start,
         open_kg, high_kg, low_kg, close_kg, avg_kg,
         has_checkpoint, adjustments, updated_at)
      SELECT
        sp, mv, site, zone, bucket_start,
        open_bal,
        greatest(max_after, open_bal),
        least(min_after, open_bal),
        close_bal,
        avg_after,
        has_cp,
        adjustments,
        now()
      FROM agg
      `,
      ...params,
    );
  }

  // --- Staging-swap full rebuild (scales: build index-free, then swap) ---

  /** Build flow_bucket_staging (no indexes during insert), then add PK+indexes. */
  async buildFlowStaging(intervalSql: string, origin: Date): Promise<number> {
    return this.buildStaging(FLOW_BUCKET, (target) =>
      this.rebuildFlow(intervalSql, origin, undefined, this.prisma, target),
    );
  }

  /** Build stock_bucket_staging (no indexes during insert), then add PK+indexes. */
  async buildStockStaging(intervalSql: string, origin: Date): Promise<number> {
    return this.buildStaging(STOCK_BUCKET, (target) =>
      this.rebuildStock(intervalSql, origin, undefined, this.prisma, target),
    );
  }

  /** Drop+recreate the staging table index-free, fill it, then index it. */
  private async buildStaging(
    spec: StagingTableSpec,
    fill: (targetTable: string) => Promise<number>,
  ): Promise<number> {
    await this.prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS ${spec.staging}`);
    await this.prisma.$executeRawUnsafe(
      `CREATE TABLE ${spec.staging} (LIKE ${spec.table} INCLUDING DEFAULTS)`,
    );
    const rows = await fill(spec.staging);
    for (const sql of createStagingIndexesSql(spec)) {
      await this.prisma.$executeRawUnsafe(sql);
    }
    return rows;
  }

  /**
   * Atomically swap staging tables into place (metadata-only rename in one
   * short transaction). Readers see the old tables until commit, then the new.
   * Index/constraint names are renamed back to canonical so Prisma sees no drift.
   */
  async swapStaging(): Promise<void> {
    const stmts = [
      ...swapStagingSql(FLOW_BUCKET),
      ...swapStagingSql(STOCK_BUCKET),
    ];
    await this.prisma.$transaction(async (tx) => {
      for (const sql of stmts) {
        await tx.$executeRawUnsafe(sql);
      }
    });
  }

  /** Current stock for a pile = close of its most recent bucket (0 if none). */
  async getCurrentStock(
    stockpileId: string,
    client: DbClient = this.prisma,
  ): Promise<number> {
    const rows = await client.$queryRawUnsafe<{ close: number }[]>(
      `SELECT close_kg AS close FROM stock_bucket
       WHERE stockpile_id = $1 AND bucket_start <= now()
       ORDER BY bucket_start DESC LIMIT 1`,
      stockpileId,
    );
    return rows[0]?.close ?? 0;
  }

  async countTransactions(): Promise<number> {
    const rows = await this.prisma.$queryRawUnsafe<{ c: bigint }[]>(
      `SELECT count(*)::bigint AS c FROM "MaterialTransaction" WHERE deleted = false`,
    );
    return Number(rows[0].c);
  }

  async countStockpiles(): Promise<number> {
    const rows = await this.prisma.$queryRawUnsafe<{ c: bigint }[]>(
      `SELECT count(*)::bigint AS c FROM "Stockpile"`,
    );
    return Number(rows[0].c);
  }

  /** Read the stored stock candles for one pile, oldest first. */
  async getStockBuckets(stockpileId: string): Promise<unknown[]> {
    return this.prisma.$queryRawUnsafe(
      `
      SELECT bucket_start      AS "bucketStart",
             open_kg   AS "open",
             high_kg   AS "high",
             low_kg    AS "low",
             close_kg  AS "close",
             avg_kg    AS "avg",
             has_checkpoint    AS "hasCheckpoint",
             adjustments       AS "adjustments"
      FROM stock_bucket
      WHERE stockpile_id = $1
      ORDER BY bucket_start
      `,
      stockpileId,
    );
  }
}
