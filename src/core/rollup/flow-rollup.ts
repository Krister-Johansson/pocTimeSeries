import { toTonnes } from '../../common/round';

export interface FlowRowIn {
  materialId: string;
  transactionType: string;
  bucket: Date;
  sumKg: number;
  txCount: number;
}

export interface FlowPointOut {
  bucketStart: Date;
  valueTonnes: number;
  txCount: number;
}

export interface FlowSeriesOut {
  materialId: string;
  transactionType: string;
  points: FlowPointOut[];
}

/**
 * Pure flow rollup: group already-bucketed rows into one series per
 * (material, transactionType); magnitudes in tonnes. No DB/Nest dependency.
 */
export function rollupFlowSeries(rows: FlowRowIn[]): FlowSeriesOut[] {
  const series = new Map<string, FlowSeriesOut>();
  for (const r of rows) {
    const key = `${r.materialId}|${r.transactionType}`;
    let s = series.get(key);
    if (!s) {
      s = {
        materialId: r.materialId,
        transactionType: r.transactionType,
        points: [],
      };
      series.set(key, s);
    }
    s.points.push({
      bucketStart: r.bucket,
      valueTonnes: toTonnes(Math.abs(Number(r.sumKg))),
      txCount: Number(r.txCount),
    });
  }
  return [...series.values()];
}
