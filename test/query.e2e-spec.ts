import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { TransactionType } from '../src/constants/transaction-type';

/**
 * Validates the M4 read endpoints (flowSeries / stockSeries / currentStock)
 * against hand-computed baselines, then runs insert / update / delete /
 * adjustment mutations and re-asserts the query results, plus a timezone test.
 * All through the GraphQL endpoint.
 */
const SITE = 'bbbbbbbb-0000-0000-0000-000000000001';
const MAT = 'bbbbbbbb-0000-0000-0000-000000000002';
const ZONE_F = 'bbbbbbbb-0000-0000-0000-000000000011';
const ZONE_A = 'bbbbbbbb-0000-0000-0000-000000000012';
const ZONE_T = 'bbbbbbbb-0000-0000-0000-000000000013';
const SP_F = 'bbbbbbbb-0000-0000-0000-000000000021';
const SP_A = 'bbbbbbbb-0000-0000-0000-000000000022';
const SP_T = 'bbbbbbbb-0000-0000-0000-000000000023';
const ALL_SP = [SP_F, SP_A, SP_T];

const FROM = '2024-02-25T00:00:00Z';
const TO = '2024-03-10T00:00:00Z';

describe('query endpoints (e2e, via GraphQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let prodId: string; // SP_F PRODUCTION +100 @10:30
  let delId: string; //  SP_F DELIVERY  -30  @12:30

  const post = (query: string, variables?: Record<string, unknown>) =>
    request(app.getHttpServer()).post('/graphql').send({ query, variables });

  const base = (sp: string, zone: string) => ({
    stockpileId: sp,
    siteId: SITE,
    zoneId: zone,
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
      where: { id: { in: [ZONE_F, ZONE_A, ZONE_T] } },
    });
    await prisma.material.deleteMany({ where: { id: MAT } });
    await prisma.site.deleteMany({ where: { id: SITE } });
  }

  // GraphQL fragments
  const FLOW = `query ($m: [ID!]!, $t: [TransactionType!]!, $sp: [ID!], $tz: String) {
    flowSeries(materialIds: $m, types: $t, from: "${FROM}", to: "${TO}", resolution: DAY, stockpileIds: $sp, timezone: $tz) {
      transactionType points { bucketStart valueTonnes txCount }
    }
  }`;
  const STOCK = `query ($m: [ID!]!, $sp: [ID!], $tz: String) {
    stockSeries(materialIds: $m, from: "${FROM}", to: "${TO}", resolution: DAY, stockpileIds: $sp, timezone: $tz) {
      points { bucketStart openTonnes highTonnes lowTonnes closeTonnes adjustments { fromKg toKg deltaKg } }
    }
  }`;
  const CURRENT = `query ($m: [ID!]!, $sp: [ID!]) {
    currentStock(materialIds: $m, stockpileIds: $sp) { materialId stockTonnes }
  }`;

  const flowOf = (body: any, type: string) =>
    body.data.flowSeries.find((s: any) => s.transactionType === type);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);

    await cleanup();
    await prisma.site.create({ data: { id: SITE, name: 'Query E2E Site' } });
    await prisma.material.create({
      data: { id: MAT, name: 'Query E2E Gravel' },
    });
    await prisma.zone.createMany({
      data: [
        { id: ZONE_F, siteId: SITE, name: 'Flow Zone' },
        { id: ZONE_A, siteId: SITE, name: 'Adjust Zone' },
        { id: ZONE_T, siteId: SITE, name: 'TZ Zone' },
      ],
    });
    await prisma.stockpile.createMany({
      data: [
        { id: SP_F, siteId: SITE, zoneId: ZONE_F, materialVariantId: MAT },
        { id: SP_A, siteId: SITE, zoneId: ZONE_A, materialVariantId: MAT },
        { id: SP_T, siteId: SITE, zoneId: ZONE_T, materialVariantId: MAT },
      ],
    });

    // SP_F baseline: 10:00 close 100, 11:00 150, 12:00 120 (day close 120)
    const p = await prisma.materialTransaction.create({
      data: {
        ...base(SP_F, ZONE_F),
        transactionType: TransactionType.PRODUCTION,
        amount: 100,
        timestamp: new Date('2024-03-01T10:30:00Z'),
      },
    });
    prodId = p.id;
    await prisma.materialTransaction.create({
      data: {
        ...base(SP_F, ZONE_F),
        transactionType: TransactionType.PRODUCTION,
        amount: 50,
        timestamp: new Date('2024-03-01T11:30:00Z'),
      },
    });
    const d = await prisma.materialTransaction.create({
      data: {
        ...base(SP_F, ZONE_F),
        transactionType: TransactionType.DELIVERY,
        amount: -30,
        timestamp: new Date('2024-03-01T12:30:00Z'),
      },
    });
    delId = d.id;

    // SP_A baseline: 10:00 close 500, 13:00 close 600
    await prisma.materialTransaction.create({
      data: {
        ...base(SP_A, ZONE_A),
        transactionType: TransactionType.PRODUCTION,
        amount: 500,
        timestamp: new Date('2024-03-01T10:30:00Z'),
      },
    });
    await prisma.materialTransaction.create({
      data: {
        ...base(SP_A, ZONE_A),
        transactionType: TransactionType.PRODUCTION,
        amount: 100,
        timestamp: new Date('2024-03-01T13:30:00Z'),
      },
    });

    // SP_T baseline: a single +1000 at 02:30Z (UTC day 03-01; NY day 02-29)
    await prisma.materialTransaction.create({
      data: {
        ...base(SP_T, ZONE_T),
        transactionType: TransactionType.PRODUCTION,
        amount: 1000,
        timestamp: new Date('2024-03-01T02:30:00Z'),
      },
    });

    expect(
      (await post(`mutation { generateBuckets { stockBucketRows } }`)).body
        .errors,
    ).toBeUndefined();
  }, 120_000);

  afterAll(async () => {
    if (prisma) await cleanup();
    if (app) await app.close();
  });

  it('flowSeries baseline (DAY, UTC)', async () => {
    const res = await post(FLOW, {
      m: [MAT],
      t: ['PRODUCTION', 'DELIVERY'],
      sp: [SP_F],
      tz: 'UTC',
    });
    expect(res.body.errors).toBeUndefined();
    expect(flowOf(res.body, 'PRODUCTION').points[0].valueTonnes).toBeCloseTo(
      0.15,
    ); // 100+50
    expect(flowOf(res.body, 'DELIVERY').points[0].valueTonnes).toBeCloseTo(
      0.03,
    ); // |−30|
  });

  it('stockSeries baseline (DAY, UTC)', async () => {
    const res = await post(STOCK, { m: [MAT], sp: [SP_F], tz: 'UTC' });
    const pts = res.body.data.stockSeries[0].points;
    expect(pts).toHaveLength(1);
    expect(pts[0].closeTonnes).toBeCloseTo(0.12);
    expect(pts[0].highTonnes).toBeCloseTo(0.15);
    expect(pts[0].lowTonnes).toBeCloseTo(0);
  });

  it('currentStock baseline', async () => {
    const res = await post(CURRENT, { m: [MAT], sp: [SP_F] });
    expect(res.body.data.currentStock[0].stockTonnes).toBeCloseTo(0.12);
  });

  it('insert back-in-time updates flow + stock', async () => {
    const ins = await post(
      `mutation ($in: InsertTransactionInput!) { insertTransaction(input: $in) { currentStockKg } }`,
      {
        in: {
          stockpileId: SP_F,
          transactionType: 'PRODUCTION',
          amount: 200,
          timestamp: '2024-03-01T09:00:00Z',
        },
      },
    );
    expect(ins.body.errors).toBeUndefined();
    expect(ins.body.data.insertTransaction.currentStockKg).toBeCloseTo(320);

    const flow = await post(FLOW, {
      m: [MAT],
      t: ['PRODUCTION'],
      sp: [SP_F],
      tz: 'UTC',
    });
    expect(flowOf(flow.body, 'PRODUCTION').points[0].valueTonnes).toBeCloseTo(
      0.35,
    ); // 200+100+50
    const cur = await post(CURRENT, { m: [MAT], sp: [SP_F] });
    expect(cur.body.data.currentStock[0].stockTonnes).toBeCloseTo(0.32);
  });

  it('update changes the value', async () => {
    const upd = await post(
      `mutation ($in: UpdateTransactionInput!) { updateTransaction(input: $in) { currentStockKg } }`,
      { in: { id: prodId, amount: 1000 } }, // +100 -> +1000
    );
    expect(upd.body.errors).toBeUndefined();
    expect(upd.body.data.updateTransaction.currentStockKg).toBeCloseTo(1220); // 200+1000+50-30

    const flow = await post(FLOW, {
      m: [MAT],
      t: ['PRODUCTION'],
      sp: [SP_F],
      tz: 'UTC',
    });
    expect(flowOf(flow.body, 'PRODUCTION').points[0].valueTonnes).toBeCloseTo(
      1.25,
    ); // 200+1000+50
  });

  it('delete removes contribution', async () => {
    const del = await post(
      `mutation ($id: ID!) { deleteTransaction(id: $id) { currentStockKg } }`,
      { id: delId },
    );
    expect(del.body.errors).toBeUndefined();
    expect(del.body.data.deleteTransaction.currentStockKg).toBeCloseTo(1250); // delivery gone

    const flow = await post(FLOW, {
      m: [MAT],
      t: ['DELIVERY'],
      sp: [SP_F],
      tz: 'UTC',
    });
    expect(flowOf(flow.body, 'DELIVERY')).toBeUndefined(); // no delivery left
  });

  it('adjustment rebases stock and surfaces from->to', async () => {
    const adj = await post(
      `mutation ($in: RecordAdjustmentInput!) { recordAdjustment(input: $in) { currentStockKg } }`,
      {
        in: {
          stockpileId: SP_A,
          absoluteKg: 2000,
          timestamp: '2024-03-01T12:00:00Z',
        },
      },
    );
    expect(adj.body.errors).toBeUndefined();
    expect(adj.body.data.recordAdjustment.currentStockKg).toBeCloseTo(2100); // 2000 + 100

    const stock = await post(STOCK, { m: [MAT], sp: [SP_A], tz: 'UTC' });
    const pts = stock.body.data.stockSeries[0].points;
    expect(pts[0].closeTonnes).toBeCloseTo(2.1); // day close
    expect(pts[0].adjustments).toHaveLength(1);
    expect(pts[0].adjustments[0].fromKg).toBeCloseTo(500);
    expect(pts[0].adjustments[0].toKg).toBeCloseTo(2000);
    expect(pts[0].adjustments[0].deltaKg).toBeCloseTo(1500);
  });

  it('timezone shifts the day bucket', async () => {
    const utc = await post(STOCK, { m: [MAT], sp: [SP_T], tz: 'UTC' });
    const ny = await post(STOCK, {
      m: [MAT],
      sp: [SP_T],
      tz: 'America/New_York',
    });

    const utcStart = new Date(
      utc.body.data.stockSeries[0].points[0].bucketStart,
    ).toISOString();
    const nyStart = new Date(
      ny.body.data.stockSeries[0].points[0].bucketStart,
    ).toISOString();

    expect(utcStart).toBe('2024-03-01T00:00:00.000Z'); // local day = 03-01 in UTC
    expect(nyStart).toBe('2024-02-29T05:00:00.000Z'); // local day = 02-29 (midnight EST = 05:00Z)
    // both still report the same stock level
    expect(utc.body.data.stockSeries[0].points[0].closeTonnes).toBeCloseTo(1.0);
    expect(ny.body.data.stockSeries[0].points[0].closeTonnes).toBeCloseTo(1.0);
  });
});
