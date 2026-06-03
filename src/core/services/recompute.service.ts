import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { DateTime } from 'luxon';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { BucketRepository } from '../../infrastructure/repositories/bucket.repository';
import { DbClient } from '../../infrastructure/repositories/transaction.repository';
import { GenerateBucketsResult } from '../../api/mutations/models/generate-buckets-result.model';
import { BUCKET_CONFIG } from '../../config/bucket-config';

export interface RecomputeStats {
  flowBucketRows: number;
  stockBucketRows: number;
  recomputeMs: number;
}

@Injectable()
export class RecomputeService {
  private readonly logger = new Logger(RecomputeService.name);
  private rebuilding = false;
  private lastRebuiltAt: Date | null = null;
  private lastRebuildMs: number | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly buckets: BucketRepository,
  ) {}

  isRebuilding(): boolean {
    return this.rebuilding;
  }
  getLastRebuiltAt(): Date | null {
    return this.lastRebuiltAt;
  }
  getLastRebuildMs(): number | null {
    return this.lastRebuildMs;
  }

  /**
   * Recompute one pile's buckets on the given client (delete + re-derive).
   * Caller provides the transaction so it can be combined with the originating
   * write under a single advisory lock (see IngestService).
   */
  async recomputeWithin(
    client: DbClient,
    stockpileId: string,
  ): Promise<RecomputeStats> {
    const { intervalSql, origin } = BUCKET_CONFIG;
    const t0 = DateTime.now().toMillis();
    await this.buckets.deleteBucketsForStockpile(stockpileId, client);
    const flowBucketRows = await this.buckets.rebuildFlow(
      intervalSql,
      origin,
      stockpileId,
      client,
    );
    const stockBucketRows = await this.buckets.rebuildStock(
      intervalSql,
      origin,
      stockpileId,
      client,
    );
    return {
      flowBucketRows,
      stockBucketRows,
      recomputeMs: DateTime.now().toMillis() - t0,
    };
  }

  /**
   * Public scoped recompute (for callers without their own transaction).
   * Serializes per-pile via a transaction-scoped advisory lock.
   */
  async recomputeStockpile(stockpileId: string): Promise<RecomputeStats> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`,
          stockpileId,
        );
        const stats = await this.recomputeWithin(tx, stockpileId);
        this.logger.log(
          `Recomputed stockpile ${stockpileId}: ${stats.flowBucketRows} flow + ` +
            `${stats.stockBucketRows} stock rows in ${stats.recomputeMs}ms`,
        );
        return stats;
      },
      { timeout: 60_000 },
    );
  }

  /**
   * Full rebuild of both bucket tables from the log via STAGING-SWAP:
   * build index-free staging tables (fast — no per-row index maintenance),
   * add indexes in bulk, then atomically rename them into place. Readers keep
   * using the live tables throughout; the swap is a metadata-only transaction.
   * The in-memory flag prevents two rebuilds running at once.
   */
  async rebuildAll(): Promise<GenerateBucketsResult> {
    if (this.rebuilding) {
      throw new ConflictException('A bucket rebuild is already in progress.');
    }
    this.rebuilding = true;
    try {
      const { resolution, intervalSql, origin } = BUCKET_CONFIG;
      const t0 = DateTime.now().toMillis();

      const tFlow = DateTime.now().toMillis();
      const flowBucketRows = await this.buckets.buildFlowStaging(
        intervalSql,
        origin,
      );
      const flowMs = DateTime.now().toMillis() - tFlow;

      const tStock = DateTime.now().toMillis();
      const stockBucketRows = await this.buckets.buildStockStaging(
        intervalSql,
        origin,
      );
      const stockMs = DateTime.now().toMillis() - tStock;

      await this.buckets.swapStaging();

      const [stockpiles, transactionsProcessed] = await Promise.all([
        this.buckets.countStockpiles(),
        this.buckets.countTransactions(),
      ]);

      const totalMs = DateTime.now().toMillis() - t0;
      this.lastRebuiltAt = DateTime.utc().toJSDate();
      this.lastRebuildMs = totalMs;

      const result: GenerateBucketsResult = {
        resolution,
        stockpiles,
        transactionsProcessed,
        flowBucketRows,
        stockBucketRows,
        flowMs,
        stockMs,
        totalMs,
      };
      this.logger.log(
        `Rebuilt buckets @${resolution}: ${flowBucketRows} flow + ` +
          `${stockBucketRows} stock rows from ${transactionsProcessed} tx ` +
          `(${stockpiles} stockpiles) in ${totalMs}ms ` +
          `(flow ${flowMs}ms, stock ${stockMs}ms)`,
      );
      return result;
    } finally {
      this.rebuilding = false;
    }
  }
}
