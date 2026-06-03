# pocTimeSeries — stockpile time-series PoC

A proof-of-concept for serving stockpile **flow** (production/source/delivery) and
**stock** (cumulative balance) charts at scale, with **edits back in time**
(insert / update / delete / inventory-check adjustments) reflected efficiently.

Built with **NestJS + Prisma + PostgreSQL 18 + GraphQL (Apollo, code-first)**.
Inspired by TimescaleDB continuous aggregates, but using only native Postgres
(`date_bin`, window functions) since we can't use Timescale.

---

## The idea in one picture

```mermaid
flowchart TD
    subgraph write["Write path"]
        MUT["insertTransaction / updateTransaction /<br/>deleteTransaction / recordAdjustment"]
        TX[("MaterialTransaction<br/>append log · soft-delete · backdatable ts")]
        RC["recomputeStockpile()<br/>one pile · scoped · ms"]
        MUT --> TX --> RC
    end
    GEN["generateBuckets()<br/>full rebuild"]
    FB[("flow_bucket<br/>per-type sums · long format")]
    SB[("stock_bucket<br/>OHLC candle + adjustments")]
    RC --> FB
    RC --> SB
    GEN --> FB
    GEN --> SB
    subgraph read["Read path — rolled up to customer tz, in tonnes"]
        FS["flowSeries"]
        SS["stockSeries"]
        CS["currentStock"]
    end
    FB --> FS
    SB --> SS
    SB --> CS
```

- **Two aggregate tables.** `flow_bucket` is **long format** (one row per
  `stockpile × bucket × transactionType`) so new transaction types need no schema
  change. `stock_bucket` holds an **OHLC candle** of the running balance plus the
  list of adjustments in that bucket.
- **Base resolution = 1h** (configurable). Day/Week/Month etc. are rolled up at
  query time, in the **customer's timezone** (DST-aware).
- **Current stock = the latest `stock_bucket` row's close** — no separate summary
  table to keep in sync.
- **Adjustments (`INVENTORY_CHECK`) are absolute checkpoints** that pin the
  balance; they bound how far a back-dated edit has to recompute.

## Data model

```mermaid
erDiagram
    Site ||--o{ Zone : has
    Site ||--o{ Stockpile : has
    Zone ||--o{ Stockpile : has
    Material ||--o{ Stockpile : "stored as"
    Stockpile ||--o{ MaterialTransaction : logs
    Stockpile ||--o{ FlowBucket : "rebuilt into"
    Stockpile ||--o{ StockBucket : "rebuilt into"

    MaterialTransaction {
        string id PK
        string stockpileId FK
        string materialId
        string transactionType "PRODUCTION | DELIVERY | INVENTORY_CHECK | ..."
        float amount "signed; 0 for checks"
        float modifiedAmount "absolute level for INVENTORY_CHECK"
        datetime timestamp "business time, backdatable"
        boolean deleted "soft delete"
    }
    FlowBucket {
        string stockpileId PK
        datetime bucketStart PK
        string transactionType PK
        float sumKg
        int txCount
        float lowKg
        float highKg
        float avgKg
    }
    StockBucket {
        string stockpileId PK
        datetime bucketStart PK
        float openKg
        float highKg
        float lowKg
        float closeKg
        float avgKg
        boolean hasCheckpoint
        json adjustments "[{ timestamp, fromKg, toKg, deltaKg }]"
    }
```

`MaterialTransaction` is the source of truth; `FlowBucket` / `StockBucket` are
**derived** (rebuilt from the log, never edited in place). `Site` / `Zone` /
`Material` are local stand-ins for the federated entities (demo only).

---

## Quick start

```bash
npm install
npm run db:up                 # Postgres 18 in Docker on localhost:5434
npx prisma migrate deploy     # apply schema + raw-SQL bucket migrations
npx prisma generate
npm run seed                  # ~100k transactions (TARGET_TX=50000000 BATCH_ROUNDS=20 for the full stress set)
npm run start                 # logs: "GraphQL endpoint ready at http://localhost:3000/graphql"
```

Then open `http://localhost:3000/graphql` (GraphiQL) or point Apollo Sandbox at it
(CORS is enabled). First build the buckets, then query:

```graphql
mutation {
  generateBuckets {
    transactionsProcessed
    flowBucketRows
    stockBucketRows
    totalMs
    flowMs
    stockMs
  }
}

query {
  currentStock(materialIds: ["<materialId>"]) {
    materialId
    stockTonnes
  }
}
```

Find real ids with: `docker exec poc-timeseries-db psql -U poc -d pocts -c "select id,name from \"Material\" limit 5;"`

---

## GraphQL API

### Mutations

| Mutation                   | Purpose                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generateBuckets`          | Full rebuild of both bucket tables from the log. Returns row counts + timing (`flowMs`/`stockMs`/`totalMs`). Run once after seeding / after a resolution change. |
| `insertTransaction(input)` | Append a PRODUCTION/SOURCEMATERIAL/DELIVERY tx (magnitude in kg, sign applied by type; `timestamp` may be backdated).                                            |
| `updateTransaction(input)` | Edit `amount` / `absoluteKg` / `timestamp` / `comment` of a tx.                                                                                                  |
| `deleteTransaction(id)`    | Soft-delete a tx.                                                                                                                                                |
| `recordAdjustment(input)`  | Record an inventory check: absolute `absoluteKg` at a (backdatable) `timestamp`.                                                                                 |

Every ingest mutation returns an `IngestResult` with the pile's new
`currentStockKg` and the **scoped** recompute cost (`recomputeMs`, rows touched).

### Queries

| Query                                                                                     | Returns                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flowSeries(materialIds, types, from, to, resolution, zoneIds?, stockpileIds?, timezone)` | One series per material+type; magnitudes in tonnes.                                                                                                |
| `stockSeries(materialIds, from, to, resolution, zoneIds?, stockpileIds?, timezone)`       | OHLC stock candle per material (carry-forward across empty buckets, summed across in-scope piles) + the `adjustments` list per point for tooltips. |
| `currentStock(materialIds, zoneIds?, stockpileIds?)`                                      | Current stock per material (sum of piles' latest close), in tonnes.                                                                                |
| `stockBuckets(stockpileId)`                                                               | Raw stored candles for one pile (debug/oracle).                                                                                                    |
| `bucketStatus`                                                                            | Active resolution + rebuild status.                                                                                                                |

`resolution` ∈ `HOUR | DAY | WEEK | MONTH | QUARTER | YEAR` (applied in `timezone`).
`timezone` is an IANA name (default `UTC`). Series values are output in **tonnes**.

---

## How recompute works

- **Full rebuild (`generateBuckets`)** — a **staging-swap**: build _index-free_
  `flow_bucket`/`stock_bucket` staging tables (two set-based passes — flow groups by
  `date_bin` + type; stock via a **gaps-and-islands** running balance that resets to
  the absolute at each `INVENTORY_CHECK`, folded into open/high/low/close + the
  adjustments JSON), bulk-create their indexes, then **atomically rename** them into
  place. Readers keep using the live tables throughout. (A single-transaction
  delete+insert was tried first but blew the 10-min transaction cap at 50M — the
  staging-swap is what scales: index maintenance during a 28.5M-row insert was the
  bottleneck.)
- **Incremental (per edit)** — writes the log row, then **recomputes only the
  affected stockpile** (`deleteBucketsForStockpile` + the same rebuild SQL filtered
  to one pile). O(transactions in that pile), so a back-dated edit on a 50M-row
  dataset still recomputes in milliseconds. Derived structures (the candle, the
  adjustments JSON) are always re-derived from the log — never patched in place —
  so they can't drift.

The **adjustment tooltip** stores `{ timestamp, fromKg, toKg, deltaKg }` per check,
where `fromKg` is the stock our system computed _immediately before_ the (backdated)
count. Rolled-up points concatenate all adjustments in the window.

### Timezone & DST

Everything is stored UTC. Local day/week/month bucketing uses Postgres's DST-aware
`date_trunc(unit, bucket_start, :tz)`, so "Monday" means the customer's Monday and a
spring-forward day is correctly 23h. The rebuild reads `timestamp AT TIME ZONE 'UTC'`
so it's independent of the server's timezone.

---

## Project layout

```
prisma/
  schema.prisma                  Site/Zone/Material/Stockpile/MaterialTransaction + FlowBucket/StockBucket
  migrations/                    incl. raw-SQL bucket-table migrations
  seed.ts                        dimensions + generate_series transaction seeder
src/
  config/bucket-config.ts        active resolution (interval + origin)
  constants/transaction-type.ts  TransactionType enum + signedAmount
  common/                        round/toTonnes, IsTimezone validator (+ *.spec.ts)
  core/rollup/                   pure flow/stock rollup functions (+ *.spec.ts)
  core/services/                 recompute.service, ingest.service, query.service
  infrastructure/repositories/   bucket / transaction / query repositories (raw SQL)
  api/mutations|queries/         resolvers + GraphQL models/args (code-first)
prisma/
  seed.ts / benchmark.ts         data seeder + benchmark harness (HTML report)
test/                            *.e2e-spec.ts — all driven through /graphql
```

## Testing & quality

```bash
npm test          # 13 unit tests (rollups, round, timezone, sign) — pure, no DB, <1s
npm run test:e2e  # 19 tests across 4 suites, all through the GraphQL endpoint
npm run lint      # eslint (typed) + prettier
npm run benchmark # times rebuild/queries/edit/drift → benchmark-results/*.html
```

Unit tests cover the pure logic (carry-forward / cross-pile sum, kg→tonnes,
IANA-tz validation, sign convention). e2e covers bucket generation + OHLC candle
correctness (vs a hand-computed oracle), incremental insert/update/delete/adjustment,
the query endpoints, timezone bucketing, and input validation (negative cases).

## Benchmarks (50M transactions)

Measured via `npm run benchmark` on a 50M-row seed (≈1,500 stockpiles, 3 years).
HTML reports land in `benchmark-results/`.

| Operation                          | Time          | Notes                                              |
| ---------------------------------- | ------------- | -------------------------------------------------- |
| Full rebuild (staging-swap)        | **~576 s**    | builds 39.8M flow + 28.5M stock buckets            |
| `currentStock` (1 material)        | **~6 ms**     | per-pile indexed `LIMIT 1`                         |
| `flowSeries` (MONTH/DAY, 3y)       | **~0.6 s**    | scans the material's flow buckets                  |
| `stockSeries` (MONTH/DAY, 3y)      | **~1.2 s**    | candle reduced in SQL + carry-forward              |
| Incremental edit (busiest pile)    | **~3 s**      | re-derives one ~18.7k-bucket pile (worst case)     |
| `verifyStock` (all 1,522 piles)    | **~53 s**     | **0 drift** vs an independent ground truth         |

> **Caveat:** the seed spreads transactions _uniformly_ over 3 years → near-zero
> bucket compression (68M buckets from 50M tx). These are a **pessimistic upper
> bound**; realistic bursty data compresses far more, so the read/rebuild times drop
> sharply. The residual `flowSeries`/`stockSeries` time is the unavoidable scan of
> ~1.5M buckets for one material at this shape, not a bad plan.

## What we adopted from the benchmarking PoC

A parallel PoC (`agents/hackathon-poc-transaction-benchmarking`) benchmarked
storage/refresh strategies. We took three things from it:

- **Staging-swap rebuild** — their production-readiness analysis flagged that a
  single mega-transaction doesn't scale. We hit exactly that (our first atomic
  rebuild timed out at 50M) and adopted the build-index-free → bulk-index →
  atomic-rename pattern.
- **Drift verification** — they cross-check results; we go further with
  `verifyStock`, comparing buckets to an _independent_ ground truth recomputed from
  the raw log (catches a systematic error their strategy-vs-strategy check can't).
- **A reproducible benchmark report** — `npm run benchmark` emits an HTML report in
  the same spirit as theirs.

Their numbers (up to 120k rows) also confirmed two choices we already make: raw SQL
≫ ORM for the heavy paths, and pre-aggregation beats scanning the raw log.

## Findings

- **Per-pile indexed lookups beat scan+sort**: rewriting `currentStock`/`stockSeries`
  to drive from the `Stockpile` dimension + `(stockpile_id, bucket_start DESC)` index
  cut `currentStock` ~1000× (993 ms → 6 ms) and `stockSeries` ~4× at 50M.
- **`INVENTORY_CHECK` checkpoints bound recompute** — a back-dated edit only affects
  buckets up to the next checkpoint.
- **Single-stockpile recompute keeps the hot path cheap** — full rebuilds are rare;
  the common edit path re-derives one pile.
- **Correctness holds at scale** — 0 drift across 1,522 piles / 50M tx.

## Key design decisions

- **Long-format `flow_bucket`** → arbitrary/growing transaction-type set, no schema churn.
- **OHLC candle for stock** → composable rollups (open=first, close=last, high=max, low=min).
- **Single-stockpile recompute on edit** → correct + cheap; no fragile in-place bucket patching.
- **Config in code** (`bucket-config.ts`), not a DB table.
- **Validation**: global `ValidationPipe` + `class-validator` on all inputs/args.
- See [`INTEGRATION.md`](./INTEGRATION.md) for how to port this into `vce-service-site-stockpile`.
