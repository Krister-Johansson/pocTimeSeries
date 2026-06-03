import { rollupFlowSeries } from './flow-rollup';

const d = (s: string) => new Date(s);

describe('rollupFlowSeries', () => {
  it('groups per material+type and converts magnitudes to tonnes', () => {
    const out = rollupFlowSeries([
      {
        materialId: 'm1',
        transactionType: 'PRODUCTION',
        bucket: d('2024-01-01T00:00:00Z'),
        sumKg: 1000,
        txCount: 2,
      },
      {
        materialId: 'm1',
        transactionType: 'PRODUCTION',
        bucket: d('2024-02-01T00:00:00Z'),
        sumKg: 500,
        txCount: 1,
      },
      {
        materialId: 'm1',
        transactionType: 'DELIVERY',
        bucket: d('2024-01-01T00:00:00Z'),
        sumKg: -300,
        txCount: 1,
      },
    ]);

    const prod = out.find((s) => s.transactionType === 'PRODUCTION')!;
    expect(prod.points).toHaveLength(2);
    expect(prod.points[0].valueTonnes).toBeCloseTo(1.0, 5);
    expect(prod.points[0].txCount).toBe(2);

    const del = out.find((s) => s.transactionType === 'DELIVERY')!;
    expect(del.points).toHaveLength(1);
    expect(del.points[0].valueTonnes).toBeCloseTo(0.3, 5); // magnitude (abs)
  });

  it('returns empty for no rows', () => {
    expect(rollupFlowSeries([])).toEqual([]);
  });
});
