import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';

/**
 * Negative tests: inputs/args that should be rejected by the validation layer
 * (class-validator via the global APP_PIPE, plus the from<to service guard).
 */
describe('input validation (e2e, via GraphQL)', () => {
  let app: INestApplication;

  const post = (query: string, variables?: Record<string, unknown>) =>
    request(app.getHttpServer()).post('/graphql').send({ query, variables });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('rejects empty materialIds', async () => {
    const res = await post(
      `query { flowSeries(materialIds: [], types: [PRODUCTION], from: "2024-01-01T00:00:00Z", to: "2024-02-01T00:00:00Z", resolution: DAY) { materialId } }`,
    );
    expect(res.body.errors?.length).toBeGreaterThan(0);
  });

  it('rejects an invalid timezone', async () => {
    const res = await post(
      `query { stockSeries(materialIds: ["m1"], from: "2024-01-01T00:00:00Z", to: "2024-02-01T00:00:00Z", resolution: DAY, timezone: "Mars/Olympus") { materialId } }`,
    );
    expect(res.body.errors?.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body.errors)).toMatch(/timezone/i);
  });

  it('rejects from >= to', async () => {
    const res = await post(
      `query { stockSeries(materialIds: ["m1"], from: "2024-02-01T00:00:00Z", to: "2024-02-01T00:00:00Z", resolution: DAY) { materialId } }`,
    );
    expect(res.body.errors?.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body.errors)).toMatch(/from.*earlier.*to/i);
  });

  it('rejects a negative absoluteKg', async () => {
    const res = await post(
      `mutation { recordAdjustment(input: { stockpileId: "sp1", absoluteKg: -5, timestamp: "2024-01-01T00:00:00Z" }) { stockpileId } }`,
    );
    expect(res.body.errors?.length).toBeGreaterThan(0);
  });

  it('rejects an unparseable date', async () => {
    const res = await post(
      `query { stockSeries(materialIds: ["m1"], from: "not-a-date", to: "2024-02-01T00:00:00Z", resolution: DAY) { materialId } }`,
    );
    expect(res.body.errors?.length).toBeGreaterThan(0);
  });
});
