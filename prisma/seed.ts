/**
 * Seeds dimension tables (Site/Zone/Material/Stockpile) with realistic names,
 * then MaterialTransaction rows via server-side generate_series.
 * Default build-time size is 100k; pass TARGET_TX=50000000 BATCH_ROUNDS=20 for the full run.
 *
 * Strategy for speed (Milestone 1):
 *  - drop the transaction secondary indexes, bulk-load, recreate them after,
 *  - generate rows entirely inside Postgres (INSERT ... SELECT generate_series),
 *  - load in batches so WAL/memory stay bounded and progress is observable.
 *
 * Run: npx ts-node prisma/seed.ts   (or `npm run seed`)
 */
import { PrismaClient } from '@prisma/client';
import { DateTime } from 'luxon';
import { TransactionType } from '../src/constants/transaction-type';

const prisma = new PrismaClient();

const SITES = 10;
const ZONES_PER_SITE = 10;
const STOCKPILE_FILL = 0.75; // fraction of site×zone×material combos that exist
// Default to a small build-time seed; pass TARGET_TX=50000000 BATCH_ROUNDS=20 for the full run.
const TARGET_TX = Number(process.env.TARGET_TX ?? 100_000);
const BATCH_ROUNDS = Number(process.env.BATCH_ROUNDS ?? 4);
const HISTORY_DAYS = 1095; // 3 years of backdated business time

const SITE_NAMES = [
  'Gothenburg Quarry',
  'Malmö Pit',
  'Stockholm North',
  'Uppsala Works',
  'Örebro Aggregate',
  'Linköping Quarry',
  'Helsingborg Pit',
  'Västerås Yard',
  'Norrköping Stone',
  'Jönköping Gravel',
];
const ZONE_NAMES = [
  'North Yard',
  'South Yard',
  'East Stockyard',
  'West Stockyard',
  'Bay A',
  'Bay B',
  'Crusher Line',
  'Wash Plant',
  'Loadout',
  'Reserve',
];
const MATERIAL_NAMES = [
  '0-4 mm Sand',
  '0-8 mm Sand',
  '0-16 mm Crushed Rock',
  '0-20 mm Gravel',
  '0-32 mm Base Course',
  '0-63 mm Sub-base',
  '4-8 mm Gravel',
  '8-11 mm Gravel',
  '8-16 mm Gravel',
  '11-16 mm Gravel',
  '16-22 mm Gravel',
  '16-32 mm Gravel',
  '20-40 mm Gravel',
  '32-63 mm Gravel',
  '50-100 mm Gravel',
  'Crushed Asphalt',
  'Topsoil',
  'Limestone Filler',
  'Ballast 31.5-50 mm',
  'Armour Stone 100-300 mm',
];

const TX_INDEXES: { name: string; sql: string }[] = [
  {
    name: 'MaterialTransaction_stockpileId_timestamp_idx',
    sql: 'CREATE INDEX "MaterialTransaction_stockpileId_timestamp_idx" ON "MaterialTransaction" ("stockpileId", "timestamp")',
  },
  {
    name: 'MaterialTransaction_materialId_timestamp_idx',
    sql: 'CREATE INDEX "MaterialTransaction_materialId_timestamp_idx" ON "MaterialTransaction" ("materialId", "timestamp")',
  },
  {
    name: 'MaterialTransaction_stockpileId_transactionType_timestamp_idx',
    sql: 'CREATE INDEX "MaterialTransaction_stockpileId_transactionType_timestamp_idx" ON "MaterialTransaction" ("stockpileId", "transactionType", "timestamp")',
  },
];

function sqlList(values: string[]): string {
  return values.map((v) => `('${v.replace(/'/g, "''")}')`).join(',');
}

async function main() {
  const t0 = DateTime.now().toMillis();
  console.log('Clearing existing data...');
  await prisma.$executeRawUnsafe(
    'TRUNCATE "MaterialTransaction", "Stockpile", "Zone", "Material", "Site" RESTART IDENTITY CASCADE',
  );

  // --- Dimensions ---
  console.log('Seeding dimensions...');
  await prisma.$executeRawUnsafe(`
    INSERT INTO "Site" (id, name, "createdAt")
    SELECT gen_random_uuid(), n, now()
    FROM (VALUES ${sqlList(SITE_NAMES.slice(0, SITES))}) AS s(n)
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO "Zone" (id, "siteId", name, "createdAt")
    SELECT gen_random_uuid(), s.id, z.n, now()
    FROM "Site" s
    CROSS JOIN (VALUES ${sqlList(ZONE_NAMES.slice(0, ZONES_PER_SITE))}) AS z(n)
  `);
  await prisma.$executeRawUnsafe(`
    INSERT INTO "Material" (id, name, "displayUnit", "createdAt")
    SELECT gen_random_uuid(), m.n, 'tonne', now()
    FROM (VALUES ${sqlList(MATERIAL_NAMES)}) AS m(n)
  `);

  // Stockpiles: a random subset of (site × zone × material).
  await prisma.$executeRawUnsafe(`
    INSERT INTO "Stockpile" (id, "siteId", "zoneId", "materialVariantId", "createdAt")
    SELECT gen_random_uuid(), z."siteId", z.id, m.id, now()
    FROM "Zone" z
    CROSS JOIN "Material" m
    WHERE random() < ${STOCKPILE_FILL}
  `);

  const [{ count: stockpileCount }] = await prisma.$queryRawUnsafe<
    { count: bigint }[]
  >('SELECT count(*)::bigint AS count FROM "Stockpile"');
  const nStockpiles = Number(stockpileCount);
  const perStockpile = Math.ceil(TARGET_TX / nStockpiles);
  const perRound = Math.ceil(perStockpile / BATCH_ROUNDS);
  console.log(
    `Dimensions done in ${((DateTime.now().toMillis() - t0) / 1000).toFixed(1)}s. ` +
      `${nStockpiles} stockpiles, ~${perStockpile} tx each, ` +
      `${BATCH_ROUNDS} rounds × ${perRound}/pile ≈ ${(nStockpiles * perRound * BATCH_ROUNDS).toLocaleString()} tx.`,
  );

  // --- Transactions: drop indexes, bulk-load in batches, recreate indexes ---
  console.log('Dropping transaction indexes for fast load...');
  for (const idx of TX_INDEXES) {
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "${idx.name}"`);
  }

  const tTx = DateTime.now().toMillis();
  for (let round = 0; round < BATCH_ROUNDS; round++) {
    const rStart = DateTime.now().toMillis();
    await prisma.$executeRawUnsafe(`
      INSERT INTO "MaterialTransaction"
        (id, "stockpileId", "siteId", "zoneId", "materialId",
         "transactionType", amount, "modifiedAmount",
         "timestamp", deleted, "createdAt", "updatedAt")
      SELECT
        gen_random_uuid(),
        d.sp_id, d.site_id, d.zone_id, d.mat_id,
        CASE
          WHEN d.r < 0.02 THEN '${TransactionType.INVENTORY_CHECK}'
          WHEN d.r < 0.47 THEN '${TransactionType.PRODUCTION}'
          WHEN d.r < 0.72 THEN '${TransactionType.SOURCEMATERIAL}'
          ELSE '${TransactionType.DELIVERY}'
        END,
        CASE
          WHEN d.r < 0.02 THEN 0
          WHEN d.r >= 0.72 THEN -1 * round((d.mag * 500)::numeric, 2)
          ELSE round((d.mag * 1000)::numeric, 2)
        END,
        CASE WHEN d.r < 0.02 THEN round((d.mag * 100000)::numeric, 2) ELSE NULL END,
        timestamp '2023-06-02 00:00:00' + (d.ts_off * (interval '${HISTORY_DAYS} days')),
        false, now(), now()
      FROM (
        -- random() in a row-producing target list => evaluated per row
        SELECT sp.id AS sp_id, sp."siteId" AS site_id, sp."zoneId" AS zone_id,
               sp."materialVariantId" AS mat_id,
               random() AS r, random() AS mag, random() AS ts_off
        FROM "Stockpile" sp
        CROSS JOIN generate_series(1, ${perRound}) AS gs(n)
      ) d
    `);
    const elapsed = ((DateTime.now().toMillis() - rStart) / 1000).toFixed(1);
    console.log(`  round ${round + 1}/${BATCH_ROUNDS} loaded (${elapsed}s)`);
  }
  console.log(
    `All transactions loaded in ${((DateTime.now().toMillis() - tTx) / 1000).toFixed(1)}s. Recreating indexes...`,
  );

  for (const idx of TX_INDEXES) {
    const iStart = DateTime.now().toMillis();
    await prisma.$executeRawUnsafe(idx.sql);
    console.log(
      `  index ${idx.name} (${((DateTime.now().toMillis() - iStart) / 1000).toFixed(1)}s)`,
    );
  }

  console.log('ANALYZE...');
  await prisma.$executeRawUnsafe('ANALYZE "MaterialTransaction"');

  const [{ count: txCount }] = await prisma.$queryRawUnsafe<
    { count: bigint }[]
  >('SELECT count(*)::bigint AS count FROM "MaterialTransaction"');
  console.log(
    `Done. ${Number(txCount).toLocaleString()} transactions in ` +
      `${((DateTime.now().toMillis() - t0) / 1000).toFixed(1)}s total.`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
