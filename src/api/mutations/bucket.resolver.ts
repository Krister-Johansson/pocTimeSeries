import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { RecomputeService } from '../../core/services/recompute.service';
import { BucketRepository } from '../../infrastructure/repositories/bucket.repository';
import { GenerateBucketsResult } from './models/generate-buckets-result.model';
import { StockBucketCandle } from '../queries/models/stock-bucket-candle.model';
import { BucketInfo } from '../queries/models/verify.model';
import { BUCKET_CONFIG } from '../../config/bucket-config';

@Resolver()
export class BucketResolver {
  constructor(
    private readonly recompute: RecomputeService,
    private readonly buckets: BucketRepository,
  ) {}

  /** Current bucket resolution + rebuild status (also makes a valid Query root). */
  @Query(() => String, {
    description: 'Active bucket resolution and rebuild status.',
  })
  bucketStatus(): string {
    const status = this.recompute.isRebuilding() ? 'REBUILDING' : 'READY';
    return `${BUCKET_CONFIG.resolution} (${status})`;
  }

  /** Active config + rebuild freshness. */
  @Query(() => BucketInfo, {
    description: 'Active bucket config and rebuild freshness.',
  })
  bucketInfo(): BucketInfo {
    return {
      resolution: BUCKET_CONFIG.resolution,
      rebuilding: this.recompute.isRebuilding(),
      lastRebuiltAt: this.recompute.getLastRebuiltAt(),
      lastRebuildMs: this.recompute.getLastRebuildMs(),
    };
  }

  /** Stored OHLC stock candles for one pile (oldest first). */
  @Query(() => [StockBucketCandle], {
    description: 'Stored stock candles for a stockpile, oldest first.',
  })
  stockBuckets(
    @Args('stockpileId', { type: () => ID }) stockpileId: string,
  ): Promise<StockBucketCandle[]> {
    return this.buckets.getStockBuckets(stockpileId) as Promise<
      StockBucketCandle[]
    >;
  }

  /** Full rebuild of the flow/stock buckets from the transaction log. */
  @Mutation(() => GenerateBucketsResult, {
    description: 'Rebuild all flow/stock buckets from the transaction log.',
  })
  generateBuckets(): Promise<GenerateBucketsResult> {
    return this.recompute.rebuildAll();
  }
}
