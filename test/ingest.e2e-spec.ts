import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { TransactionType } from '../src/constants/transaction-type';

/**
 * Exercises the incremental ingest mutations through the GraphQL endpoint:
 *   - insertTransaction (back-in-time)
 *   - deleteTransaction
 *   - recordAdjustment (rebases downstream)
 * Each operates on its own stockpile (distinct zone) seeded with a known
 * baseline; we build baseline buckets via generateBuckets, then assert the
 * pile's candle after the edit matches hand-computed values.
 */
const SITE = 'aaaaaaaa-0000-0000-0000-000000000001';
const MAT = 'aaaaaaaa-0000-0000-0000-000000000002';
const ZONE_I = 'aaaaaaaa-0000-0000-0000-000000000011';
const ZONE_D = 'aaaaaaaa-0000-0000-0000-000000000012';
const ZONE_A = 'aaaaaaaa-0000-0000-0000-000000000013';
const SP_I = 'aaaaaaaa-0000-0000-0000-000000000021';
const SP_D = 'aaaaaaaa-0000-0000-0000-000000000022';
const SP_A = 'aaaaaaaa-0000-0000-0000-000000000023';
const ALL_SP = [SP_I, SP_D, SP_A];

describe('ingest mutations (e2e, via GraphQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let deliveryTxId: string;
  let adjustmentTxId: string;

  const post = (query: string, variables?: Record<string, unknown>) =>
    request(app.getHttpServer()).post('/graphql').send({ query, variables });

  const baseTx = (stockpileId: string, zoneId: string) => ({
    stockpileId,
    siteId: SITE,
    zoneId,
    materialId: MAT,
  });

  async function cleanup() {
    await prisma.materialTransaction.deleteMany({
      where: { stockpileId: { in: ALL_SP } },
    });
    for (const sp of ALL_SP) {
      await prisma.$executeRawUnsafe(
        `DELETE FROM stock_bucket WHERE stockpile_id = $1`,
        sp,
      );
      await prisma.$executeRawUnsafe(
        `DELETE FROM flow_bucket WHERE stockpile_id = $1`,
        sp,
      );
    }
    await prisma.stockpile.deleteMany({ where: { id: { in: ALL_SP } } });
    await prisma.zone.deleteMany({
      where: { id: { in: [ZONE_I, ZONE_D, ZONE_A] } },
    });
    await prisma.material.deleteMany({ where: { id: MAT } });
    await prisma.site.deleteMany({ where: { id: SITE } });
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);

    await cleanup();
    await prisma.site.create({ data: { id: SITE, name: 'Ingest E2E Site' } });
    await prisma.material.create({
      data: { id: MAT, name: 'Ingest E2E Material' },
    });
    await prisma.zone.createMany({
      data: [
        { id: ZONE_I, siteId: SITE, name: 'Insert Zone' },
        { id: ZONE_D, siteId: SITE, name: 'Delete Zone' },
        { id: ZONE_A, siteId: SITE, name: 'Adjust Zone' },
      ],
    });
    await prisma.stockpile.createMany({
      data: [
        { id: SP_I, siteId: SITE, zoneId: ZONE_I, materialVariantId: MAT },
        { id: SP_D, siteId: SITE, zoneId: ZONE_D, materialVariantId: MAT },
        { id: SP_A, siteId: SITE, zoneId: ZONE_A, materialVariantId: MAT },
      ],
    });

    // Baselines
    // SP_I: +200 @10:30, -50 @11:30  -> 10:00 close 200, 11:00 close 150
    await prisma.materialTransaction.create({
      data: {
        ...baseTx(SP_I, ZONE_I),
        transactionType: TransactionType.PRODUCTION,
        amount: 200,
        timestamp: new Date('2024-02-01T10:30:00Z'),
      },
    });
    await prisma.materialTransaction.create({
      data: {
        ...baseTx(SP_I, ZONE_I),
        transactionType: TransactionType.DELIVERY,
        amount: -50,
        timestamp: new Date('2024-02-01T11:30:00Z'),
      },
    });
    // SP_D: +300 @10:30, -100 @11:30 (delivery, captured) -> 10:00 close 300, 11:00 close 200
    await prisma.materialTransaction.create({
      data: {
        ...baseTx(SP_D, ZONE_D),
        transactionType: TransactionType.PRODUCTION,
        amount: 300,
        timestamp: new Date('2024-02-01T10:30:00Z'),
      },
    });
    const del = await prisma.materialTransaction.create({
      data: {
        ...baseTx(SP_D, ZONE_D),
        transactionType: TransactionType.DELIVERY,
        amount: -100,
        timestamp: new Date('2024-02-01T11:30:00Z'),
      },
    });
    deliveryTxId = del.id;
    // SP_A: +500 @10:30, +100 @12:30 -> 10:00 close 500, 12:00 close 600
    await prisma.materialTransaction.create({
      data: {
        ...baseTx(SP_A, ZONE_A),
        transactionType: TransactionType.PRODUCTION,
        amount: 500,
        timestamp: new Date('2024-02-01T10:30:00Z'),
      },
    });
    await prisma.materialTransaction.create({
      data: {
        ...baseTx(SP_A, ZONE_A),
        transactionType: TransactionType.PRODUCTION,
        amount: 100,
        timestamp: new Date('2024-02-01T12:30:00Z'),
      },
    });

    // Build baseline buckets (global rebuild).
    const res = await post(`mutation { generateBuckets { stockBucketRows } }`);
    expect(res.body.errors).toBeUndefined();
  }, 120_000);

  afterAll(async () => {
    if (prisma) await cleanup();
    if (app) await app.close();
  });

  const candlesQuery = `query ($id: ID!) {
    stockBuckets(stockpileId: $id) {
      bucketStart open high low close hasCheckpoint
      adjustments { timestamp fromKg toKg deltaKg }
    }
  }`;

  it('insertTransaction back-in-time shifts later closes', async () => {
    // sanity: baseline 11:00 close = 150
    const before = await post(candlesQuery, { id: SP_I });
    expect(before.body.data.stockBuckets.map((c: any) => c.close)).toEqual([
      200, 150,
    ]);

    const res = await post(
      `mutation ($in: InsertTransactionInput!) { insertTransaction(input: $in) {
        stockpileId currentStockKg stockBucketRows recomputeMs } }`,
      {
        in: {
          stockpileId: SP_I,
          transactionType: 'PRODUCTION',
          amount: 100,
          timestamp: '2024-02-01T10:00:00Z',
        },
      },
    );
    expect(res.body.errors).toBeUndefined();
    expect(res.body.data.insertTransaction.currentStockKg).toBeCloseTo(250);
    expect(res.body.data.insertTransaction.stockBucketRows).toBe(2);

    const after = await post(candlesQuery, { id: SP_I });
    const closes = after.body.data.stockBuckets.map((c: any) => c.close);
    expect(closes).toEqual([300, 250]); // 10:00 200->300, 11:00 150->250
  });

  it('deleteTransaction removes its contribution', async () => {
    const before = await post(candlesQuery, { id: SP_D });
    expect(before.body.data.stockBuckets).toHaveLength(2); // 10:00, 11:00

    const res = await post(
      `mutation ($id: ID!) { deleteTransaction(id: $id) { currentStockKg stockBucketRows } }`,
      { id: deliveryTxId },
    );
    expect(res.body.errors).toBeUndefined();
    expect(res.body.data.deleteTransaction.currentStockKg).toBeCloseTo(300);

    const after = await post(candlesQuery, { id: SP_D });
    expect(after.body.data.stockBuckets).toHaveLength(1); // 11:00 bucket gone
    expect(after.body.data.stockBuckets[0].close).toBeCloseTo(300);
  });

  it('recordAdjustment rebases downstream and records from->to', async () => {
    const before = await post(candlesQuery, { id: SP_A });
    expect(before.body.data.stockBuckets.map((c: any) => c.close)).toEqual([
      500, 600,
    ]);

    const res = await post(
      `mutation ($in: RecordAdjustmentInput!) { recordAdjustment(input: $in) {
        transactionId currentStockKg stockBucketRows } }`,
      {
        in: {
          stockpileId: SP_A,
          absoluteKg: 1000,
          timestamp: '2024-02-01T11:00:00Z',
        },
      },
    );
    expect(res.body.errors).toBeUndefined();
    expect(res.body.data.recordAdjustment.currentStockKg).toBeCloseTo(1100);
    adjustmentTxId = res.body.data.recordAdjustment.transactionId;

    const after = await post(candlesQuery, { id: SP_A });
    const c = after.body.data.stockBuckets;
    expect(c).toHaveLength(3); // 10:00, 11:00 (checkpoint), 12:00
    expect(c[0].close).toBeCloseTo(500); // unchanged
    expect(c[1].close).toBeCloseTo(1000); // checkpoint
    expect(c[1].hasCheckpoint).toBe(true);
    expect(c[1].adjustments).toHaveLength(1);
    expect(c[1].adjustments[0].fromKg).toBeCloseTo(500);
    expect(c[1].adjustments[0].toKg).toBeCloseTo(1000);
    expect(c[1].adjustments[0].deltaKg).toBeCloseTo(500);
    expect(c[2].close).toBeCloseTo(1100); // 600 -> 1100 (rebased on 1000 baseline)
  });

  it('deleting the adjustment un-rebases downstream and drops the tooltip', async () => {
    const res = await post(
      `mutation ($id: ID!) { deleteTransaction(id: $id) { currentStockKg } }`,
      { id: adjustmentTxId },
    );
    expect(res.body.errors).toBeUndefined();
    // back to the pre-adjustment baseline: 10:00 close 500, 12:00 close 600
    expect(res.body.data.deleteTransaction.currentStockKg).toBeCloseTo(600);

    const after = await post(candlesQuery, { id: SP_A });
    const c = after.body.data.stockBuckets;
    expect(c.map((x: any) => x.close)).toEqual([500, 600]); // 11:00 checkpoint bucket gone
    expect(c.every((x: any) => x.hasCheckpoint === false)).toBe(true);
    expect(c.every((x: any) => x.adjustments === null)).toBe(true); // JSON regenerated => empty
  });
});
