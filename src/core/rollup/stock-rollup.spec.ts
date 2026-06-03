import { rollupStockPoints, StockBucketRow } from './stock-rollup';

const d = (s: string) => new Date(s);
const row = (
  stockpileId: string,
  bucket: string,
  close: number,
  extra: Partial<StockBucketRow> = {},
): StockBucketRow => ({
  stockpileId,
  bucket: d(bucket),
  open: extra.open ?? close,
  high: extra.high ?? close,
  low: extra.low ?? close,
  close,
  adjustments: extra.adjustments ?? null,
});

describe('rollupStockPoints', () => {
  it('returns one point per bucket for a single pile (tonnes)', () => {
    const pts = rollupStockPoints(
      [
        row('a', '2024-01-01T00:00:00Z', 1000),
        row('a', '2024-02-01T00:00:00Z', 1500),
      ],
      [],
    );
    expect(pts.map((p) => p.closeTonnes)).toEqual([1.0, 1.5]);
  });

  it('sums across piles with carry-forward where a pile has no bucket', () => {
    // pile a: Jan + Feb; pile b: Jan only -> Feb carries b's Jan close
    const pts = rollupStockPoints(
      [
        row('a', '2024-01-01T00:00:00Z', 1000),
        row('a', '2024-02-01T00:00:00Z', 1200),
        row('b', '2024-01-01T00:00:00Z', 500),
      ],
      [],
    );
    expect(pts).toHaveLength(2);
    expect(pts[0].closeTonnes).toBeCloseTo(1.5, 5); // 1000 + 500
    expect(pts[1].closeTonnes).toBeCloseTo(1.7, 5); // 1200 + carried 500
  });

  it('seeds piles with carry-in even when they have no bucket in the window', () => {
    const pts = rollupStockPoints(
      [row('a', '2024-01-01T00:00:00Z', 100)],
      [{ stockpileId: 'b', close: 500 }],
    );
    expect(pts).toHaveLength(1);
    expect(pts[0].closeTonnes).toBeCloseTo(0.6, 5); // 100 + carry-in 500
  });

  it('flattens nested adjustments and rounds kg', () => {
    const adj = {
      timestamp: '2024-01-01T10:00:00Z',
      fromKg: 120,
      toKg: 500,
      deltaKg: 380,
    };
    const pts = rollupStockPoints(
      [row('a', '2024-01-01T00:00:00Z', 525, { adjustments: [[adj]] })],
      [],
    );
    expect(pts[0].adjustments).toHaveLength(1);
    expect(pts[0].adjustments![0]).toMatchObject({
      fromKg: 120,
      toKg: 500,
      deltaKg: 380,
    });
  });

  it('returns empty for no data', () => {
    expect(rollupStockPoints([], [])).toEqual([]);
  });
});
