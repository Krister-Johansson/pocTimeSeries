import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { TransactionType } from '../src/constants/transaction-type';

/**
 * Drives the real GraphQL endpoint:
 *   1. injects a tiny deterministic scenario for one stockpile (incl. a checkpoint),
 *   2. calls the `generateBuckets` mutation over HTTP,
 *   3. reads the produced stock candles back via the `stockBuckets` query,
 *   4. asserts the OHLC candle matches hand-computed values,
 *   5. cleans up the injected rows.
 *
 * Runs against the dev database (the rebuild is global). Uses fixed UUIDs that the
 * random seed never produces, so it only asserts on its own stockpile.
 */
const SITE_ID = '11111111-1111-1111-1111-111111111111';
const ZONE_ID = '22222222-2222-2222-2222-222222222222';
const MAT_ID = '33333333-3333-3333-3333-333333333333';
const SP_ID = '44444444-4444-4444-4444-444444444444';

const tx = (
  timestamp: string,
  type: TransactionType,
  amount: number,
  absoluteKg?: number,
) => ({
  stockpileId: SP_ID,
  siteId: SITE_ID,
  zoneId: ZONE_ID,
  materialId: MAT_ID,
  transactionType: type,
  amount,
  modifiedAmount: absoluteKg ?? null,
  timestamp: new Date(timestamp),
});

describe('generateBuckets (e2e, via GraphQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const post = (query: string, variables?: Record<string, unknown>) =>
    request(app.getHttpServer()).post('/graphql').send({ query, variables });

  async function cleanup() {
    await prisma.materialTransaction.deleteMany({
      where: { stockpileId: SP_ID },
    });
    await prisma.$executeRawUnsafe(
      `DELETE FROM stock_bucket WHERE stockpile_id = $1`,
      SP_ID,
    );
    await prisma.$executeRawUnsafe(
      `DELETE FROM flow_bucket WHERE stockpile_id = $1`,
      SP_ID,
    );
    await prisma.stockpile.deleteMany({ where: { id: SP_ID } });
    await prisma.zone.deleteMany({ where: { id: ZONE_ID } });
    await prisma.material.deleteMany({ where: { id: MAT_ID } });
    await prisma.site.deleteMany({ where: { id: SITE_ID } });
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);

    await cleanup();
    await prisma.site.create({ data: { id: SITE_ID, name: 'E2E Site' } });
    await prisma.zone.create({
      data: { id: ZONE_ID, siteId: SITE_ID, name: 'E2E Zone' },
    });
    await prisma.material.create({
      data: { id: MAT_ID, name: 'E2E Material' },
    });
    await prisma.stockpile.create({
      data: {
        id: SP_ID,
        siteId: SITE_ID,
        zoneId: ZONE_ID,
        materialVariantId: MAT_ID,
      },
    });
    await prisma.materialTransaction.createMany({
      data: [
        tx('2024-01-01T10:05:00Z', TransactionType.PRODUCTION, 100),
        tx('2024-01-01T10:30:00Z', TransactionType.PRODUCTION, 50),
        tx('2024-01-01T11:15:00Z', TransactionType.DELIVERY, -30),
        tx('2024-01-01T12:10:00Z', TransactionType.INVENTORY_CHECK, 0, 500),
        tx('2024-01-01T12:40:00Z', TransactionType.PRODUCTION, 25),
      ],
    });
  }, 60_000);

  afterAll(async () => {
    if (prisma) await cleanup();
    if (app) await app.close();
  });

  it('rebuilds buckets and reports stats', async () => {
    const res = await post(
      `mutation { generateBuckets { resolution stockpiles transactionsProcessed flowBucketRows stockBucketRows flowMs stockMs totalMs } }`,
    );
    expect(res.status).toBe(200);
    expect(res.body.errors).toBeUndefined();
    const r = res.body.data.generateBuckets;
    expect(r.resolution).toBe('1h');
    expect(r.transactionsProcessed).toBeGreaterThanOrEqual(5);
    expect(r.flowBucketRows).toBeGreaterThan(0);
    expect(r.stockBucketRows).toBeGreaterThan(0);
    expect(r.totalMs).toBeGreaterThan(0);

    console.log(
      `[e2e] generateBuckets: ${r.transactionsProcessed} tx -> ` +
        `${r.flowBucketRows} flow + ${r.stockBucketRows} stock rows in ${r.totalMs}ms ` +
        `(flow ${r.flowMs}ms, stock ${r.stockMs}ms)`,
    );
  }, 900_000);

  it('produces a correct OHLC stock candle for the injected pile', async () => {
    const res = await post(
      `query ($id: ID!) {
        stockBuckets(stockpileId: $id) {
          bucketStart open high low close hasCheckpoint
          adjustments { timestamp fromKg toKg deltaKg }
        }
      }`,
      { id: SP_ID },
    );
    expect(res.status).toBe(200);
    expect(res.body.errors).toBeUndefined();
    const candles = res.body.data.stockBuckets as Array<{
      open: number;
      high: number;
      low: number;
      close: number;
      hasCheckpoint: boolean;
      adjustments: Array<{
        timestamp: string;
        fromKg: number;
        toKg: number;
        deltaKg: number;
      }> | null;
    }>;

    // 3 hourly buckets: 10:00 (+100,+50), 11:00 (-30), 12:00 (check=500, +25)
    expect(candles).toHaveLength(3);

    // 10:00 — open 0, rises to 150
    expect(candles[0].open).toBeCloseTo(0);
    expect(candles[0].high).toBeCloseTo(150);
    expect(candles[0].low).toBeCloseTo(0);
    expect(candles[0].close).toBeCloseTo(150);
    expect(candles[0].hasCheckpoint).toBe(false);
    expect(candles[0].adjustments).toBeNull();

    // 11:00 — carry-in 150, delivery -30 -> 120
    expect(candles[1].open).toBeCloseTo(150);
    expect(candles[1].high).toBeCloseTo(150);
    expect(candles[1].low).toBeCloseTo(120);
    expect(candles[1].close).toBeCloseTo(120);
    expect(candles[1].hasCheckpoint).toBe(false);

    // 12:00 — carry-in 120, checkpoint resets to 500, +25 -> 525
    expect(candles[2].open).toBeCloseTo(120);
    expect(candles[2].high).toBeCloseTo(525);
    expect(candles[2].low).toBeCloseTo(120);
    expect(candles[2].close).toBeCloseTo(525);
    expect(candles[2].hasCheckpoint).toBe(true);

    // adjustment tooltip: from the computed prior stock (120) to the asserted 500
    expect(candles[2].adjustments).toHaveLength(1);
    expect(candles[2].adjustments![0].fromKg).toBeCloseTo(120);
    expect(candles[2].adjustments![0].toKg).toBeCloseTo(500);
    expect(candles[2].adjustments![0].deltaKg).toBeCloseTo(380);
  }, 60_000);
});
