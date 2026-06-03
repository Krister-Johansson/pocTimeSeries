import { BadRequestException, Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import {
  CarryInRow,
  QueryRepository,
  StockRow,
} from '../../infrastructure/repositories/query.repository';
import { TransactionType } from '../../constants/transaction-type';
import {
  CurrentStockEntry,
  FlowSeries,
  StockSeries,
} from '../../api/queries/models/series.model';
import {
  CurrentStockArgs,
  FlowSeriesArgs,
  StockSeriesArgs,
} from '../../api/queries/models/series.args';
import { StockVerification } from '../../api/queries/models/verify.model';
import { round, toTonnes } from '../../common/round';
import { rollupFlowSeries } from '../rollup/flow-rollup';
import { rollupStockPoints } from '../rollup/stock-rollup';

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const arr = map.get(key);
  if (arr) arr.push(value);
  else map.set(key, [value]);
}

@Injectable()
export class QueryService {
  constructor(private readonly queries: QueryRepository) {}

  private assertRange(from: Date, to: Date): void {
    if (
      DateTime.fromJSDate(from).toMillis() >= DateTime.fromJSDate(to).toMillis()
    ) {
      throw new BadRequestException('`from` must be earlier than `to`.');
    }
  }

  /** Flow chart: one series per material+type, magnitudes in tonnes. */
  async flowSeries(args: FlowSeriesArgs): Promise<FlowSeries[]> {
    this.assertRange(args.from, args.to);
    const rows = await this.queries.flowSeries(
      args.resolution,
      args.timezone,
      args.materialIds,
      args.types,
      args.zoneIds ?? null,
      args.stockpileIds ?? null,
      args.from,
      args.to,
    );

    return rollupFlowSeries(rows).map((s) => ({
      materialId: s.materialId,
      transactionType: s.transactionType as TransactionType,
      points: s.points,
    }));
  }

  /**
   * Verify buckets against the log: compares each pile's latest bucket close
   * with an independent ground truth and reports drift beyond `toleranceKg`.
   */
  async verifyStock(
    materialIds?: string[],
    zoneIds?: string[],
    stockpileIds?: string[],
    toleranceKg = 1,
  ): Promise<StockVerification> {
    const rows = await this.queries.stockDrift(
      materialIds ?? null,
      zoneIds ?? null,
      stockpileIds ?? null,
    );
    let maxDeltaKg = 0;
    const samples: StockVerification['samples'] = [];
    for (const r of rows) {
      const delta = Number(r.bucketKg) - Number(r.truthKg);
      if (Math.abs(delta) > Math.abs(maxDeltaKg)) maxDeltaKg = delta;
      if (Math.abs(delta) > toleranceKg) {
        samples.push({
          stockpileId: r.stockpileId,
          bucketKg: round(Number(r.bucketKg), 2),
          truthKg: round(Number(r.truthKg), 2),
          deltaKg: round(delta, 2),
        });
      }
    }
    samples.sort((a, b) => Math.abs(b.deltaKg) - Math.abs(a.deltaKg));
    return {
      checked: rows.length,
      mismatches: samples.length,
      maxDeltaKg: round(maxDeltaKg, 2),
      samples: samples.slice(0, 20),
    };
  }

  /** Current stock per material (sum of each pile's latest close), in tonnes. */
  async currentStock(args: CurrentStockArgs): Promise<CurrentStockEntry[]> {
    const rows = await this.queries.currentStock(
      args.materialIds,
      args.zoneIds ?? null,
      args.stockpileIds ?? null,
    );
    return rows.map((r) => ({
      materialId: r.materialId,
      stockTonnes: toTonnes(Number(r.totalKg)),
    }));
  }

  /**
   * Stock chart: OHLC candle per material per local bucket, summed across the
   * in-scope piles with carry-forward across empty buckets. Cumulative stock so
   * close = last base close in the local bucket; high/low/open summed across
   * piles (exact for a single pile).
   */
  async stockSeries(args: StockSeriesArgs): Promise<StockSeries[]> {
    this.assertRange(args.from, args.to);
    const [base, carry] = await Promise.all([
      this.queries.stockBase(
        args.resolution,
        args.timezone,
        args.materialIds,
        args.zoneIds ?? null,
        args.stockpileIds ?? null,
        args.from,
        args.to,
      ),
      this.queries.stockCarryIn(
        args.materialIds,
        args.zoneIds ?? null,
        args.stockpileIds ?? null,
        args.from,
      ),
    ]);

    const baseByMaterial = new Map<string, StockRow[]>();
    for (const r of base) push(baseByMaterial, r.materialId, r);
    const carryByMaterial = new Map<string, CarryInRow[]>();
    for (const c of carry) push(carryByMaterial, c.materialId, c);

    const materials = new Set<string>([
      ...baseByMaterial.keys(),
      ...carryByMaterial.keys(),
    ]);

    const out: StockSeries[] = [];
    for (const materialId of materials) {
      out.push({
        materialId,
        points: rollupStockPoints(
          baseByMaterial.get(materialId) ?? [],
          carryByMaterial.get(materialId) ?? [],
        ),
      });
    }
    return out;
  }
}
