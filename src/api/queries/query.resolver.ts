import { Args, ID, Query, Resolver } from '@nestjs/graphql';
import { QueryService } from '../../core/services/query.service';
import {
  CurrentStockEntry,
  FlowSeries,
  StockSeries,
} from './models/series.model';
import {
  CurrentStockArgs,
  FlowSeriesArgs,
  StockSeriesArgs,
} from './models/series.args';
import { StockVerification } from './models/verify.model';

@Resolver()
export class QueryResolver {
  constructor(private readonly query: QueryService) {}

  @Query(() => StockVerification, {
    description:
      'Verify buckets against the raw log; reports drift beyond toleranceKg.',
  })
  verifyStock(
    @Args('materialIds', { type: () => [ID], nullable: true })
    materialIds?: string[],
    @Args('zoneIds', { type: () => [ID], nullable: true }) zoneIds?: string[],
    @Args('stockpileIds', { type: () => [ID], nullable: true })
    stockpileIds?: string[],
    @Args('toleranceKg', { type: () => Number, defaultValue: 1 })
    toleranceKg = 1,
  ): Promise<StockVerification> {
    return this.query.verifyStock(
      materialIds,
      zoneIds,
      stockpileIds,
      toleranceKg,
    );
  }

  @Query(() => [FlowSeries], {
    description:
      'Flow chart: production/source/delivery magnitudes per material+type.',
  })
  flowSeries(@Args() args: FlowSeriesArgs): Promise<FlowSeries[]> {
    return this.query.flowSeries(args);
  }

  @Query(() => [StockSeries], {
    description:
      'Stock chart: OHLC stock candle per material (with adjustments).',
  })
  stockSeries(@Args() args: StockSeriesArgs): Promise<StockSeries[]> {
    return this.query.stockSeries(args);
  }

  @Query(() => [CurrentStockEntry], {
    description:
      'Current stock per material (latest bucket close, summed across piles).',
  })
  currentStock(@Args() args: CurrentStockArgs): Promise<CurrentStockEntry[]> {
    return this.query.currentStock(args);
  }
}
