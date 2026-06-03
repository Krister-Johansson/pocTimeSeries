# Integrating the bucket layer into `vce-service-site-stockpile`

This PoC is a standalone service, so it's not _literally_ a drop-in — but the
valuable part (the bucket layer + recompute + query endpoints) is small and
portable. This doc separates the **reusable core** from the **project-specific
glue**, gives the exact schema mapping, and lists the steps + risks.

## TL;DR

The real service already has the source of truth (`MaterialTransaction`) and the
checkpoint concept (`INVENTORY_CHECK` + `modifiedAmount`). You **add two derived
tables + a recompute call on every write + the query resolvers**. You do **not**
copy the PoC's schema, its local `Site/Zone/Material` tables, or its standalone
Apollo setup.

---

## What ports as-is vs what's glue

| Reusable core (copy ~as-is — columns already aligned) | Project-specific glue (rewrite for their stack)                      |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| `flow_bucket` / `stock_bucket` migrations             | Federation resolver wiring (`ApolloFederationDriver`)                |
| `RecomputeService` (full + per-stockpile)             | Hooking `recomputeStockpile()` into every write path                 |
| `BucketRepository`, `QueryRepository` (raw SQL)       | Current-stock cutover (keep or replace `MaterialTransactionSummary`) |
| `QueryService` (rollup/carry-forward/tonnes)          | Mapping args to their `TimeSeriesConfig`/timezone conventions        |
| `bucket-config.ts`, `round/toTonnes`, `IsTimezone`    | Using their `@volvo/vce-package-prisma` PrismaService                |
| The OHLC + gaps-and-islands SQL                       | Drop the PoC's local `Site/Zone/Material` (they're federated)        |

---

## Schema mapping (PoC → real `MaterialTransaction`)

**The PoC's `MaterialTransaction` columns have been aligned to the real service's**,
so the rebuild SQL reads the real table **verbatim** — no column edits needed:

| Column the rebuild reads                                            | Real `MaterialTransaction` | Status  |
| ------------------------------------------------------------------- | -------------------------- | ------- |
| `materialId`                                                        | `materialId`               | ✅ same |
| `transactionType = 'INVENTORY_CHECK'` (checkpoint detection)        | same                       | ✅ same |
| `modifiedAmount` (absolute for a check)                             | `modifiedAmount`           | ✅ same |
| `amount`, `deleted`, `timestamp`, `stockpileId`, `siteId`, `zoneId` | same                       | ✅ same |

`timestamp` is `TIMESTAMP(3)` (no tz) in both → the rebuild's `AT TIME ZONE 'UTC'`
reads apply unchanged.

**Transaction types:** the real enum is larger — `PRODUCTION, SOURCEMATERIAL,
DELIVERY, INVENTORY_CHECK, LOAD_IN, MOVEMENT_FROM, MOVEMENT_TO`. This is exactly why
`flow_bucket` is long-format: **all non-`INVENTORY_CHECK` types are summed as flows;
no schema change needed.** Confirm the sign convention holds (deliveries/outflows
stored negative, matching `stockCalculation.ts`) — the rebuild sums `amount`
directly, just like `StockLevelCalculation.apply`.

> The PoC's bucket tables keep an internal `material_variant_id` column name (they're
> net-new tables that don't exist in the real schema); rename to `material_id` there
> only if you want full naming consistency.

---

## Steps

1. **Migrations.** Add raw-SQL migrations creating `flow_bucket` + `stock_bucket`
   (copy from `prisma/migrations/*_bucket_tables` + `*_rename_*`, adjust the
   material column name). Model `FlowBucket`/`StockBucket` in their `schema.prisma`
   with `@@map`/`@map` (so `migrate dev` stays clean). No `bucket_config` table —
   use `bucket-config.ts`.

2. **Port the core** into their layout (`src/core/services`, `src/infrastructure/repositories`):
   `RecomputeService`, `BucketRepository`, `QueryService`, `QueryRepository`,
   `bucket-config.ts`, `common/round.ts`, `common/validators/is-timezone`.
   Inject their `PrismaService` (`@volvo/vce-package-prisma`) — `$queryRawUnsafe` /
   `$executeRawUnsafe` work identically. Update the rebuild SQL column names per the
   mapping above.

3. **Resolvers (federation).** The code-first decorators are compatible with
   `ApolloFederationDriver`. Expose `flowSeries`/`stockSeries`/`currentStock` under
   their existing analytics query namespace (e.g. alongside
   `material-transaction/analyticsV2`). Optionally reshape args to their
   `TimeSeriesConfig` (which already carries a timezone) instead of the PoC's flat
   args.

4. **Hook recompute into the write path — the critical step.** Every place that
   currently calls `updateMaterialTransactionSummary` in
   `core/services/material-transaction.service.ts` (create, update, delete,
   `adjustTransaction`) must also call `recomputeService.recomputeStockpile(stockpileId)`.
   - The Service Bus **event ingestion** (`material-transaction-event.controller.ts`)
     funnels through `create()`, so hooking the service covers it.
   - On an **update that moves the row to a different stockpile**, recompute **both**
     the old and new stockpile.
   - Keep it in the same transaction/flow as the write so a row is never visible
     without its buckets being refreshed.

5. **Current stock.** Two options:
   - _Low risk (recommended first):_ run buckets **alongside** the existing
     `MaterialTransactionSummary`; validate the latest-bucket close matches the
     summary, then switch reads.
   - _Target:_ replace `MaterialTransactionSummary` reads with the latest
     `stock_bucket` close per pile and retire the summary + its refresh job.

6. **Backfill.** After deploying the migration, run `generateBuckets` once to
   populate buckets from the existing transaction history. Measure the time on real
   data volume (the PoC does 50M in tens of seconds for the stock pass; budget
   accordingly and consider running it off-peak / batched by site).

7. **Resolution / timezone.** Set the base resolution in `bucket-config.ts` (1h is
   a good default). Their analytics already pass a timezone; route it into the
   `date_trunc(unit, bucket_start, :tz)` rollups.

---

## Frontend fit (no client changes needed)

The current frontend already **densifies client-side** — it builds the full set of
expected buckets for the selected range/resolution and fills gaps locally, rather
than assuming the backend returns a row per bucket. So the PoC's **sparse output
(empty buckets omitted, carry-forward applied for stock) is already what the client
expects** — there is no rendering gap to close. Two things to align on the contract,
not the data shape:

- **Reshape args/results to the `analyticsV2` contract** if you adopt it:
  `siteId` scoping, a `TimePeriodInput` (from/to/resolution) instead of the PoC's
  flat args, and `UnitValue` for tonnes. The PoC's per-material series map 1:1.
- **Adjustments carry `zoneId`** in the real model — thread it through the
  `recordAdjustment` path and the adjustment tooltip payload.

## Making it a true "drop-in" (optional)

If you want to reuse this across services, extract it as an internal module/package:

- A `RecomputeModule` exporting `RecomputeService` with one public method
  `recomputeStockpile(stockpileId)` to wire into the write path, and `rebuildAll()`.
- A `BucketQueryModule` exporting the three query resolvers.
- A small **column-mapping config** (table + column names, checkpoint type, absolute
  column) so the raw SQL adapts per service without edits.
  Then integration is: add the migration, `imports: [RecomputeModule, BucketQueryModule]`,
  and add one `recomputeStockpile()` call. That's as close to drop-in as the
  write-path hook allows.

---

## Risks / watch-outs

1. **A missed write path = bucket drift.** Mitigate by funneling _all_ writes
   through the one service method that recomputes, and scheduling a periodic full
   `generateBuckets` (cron) as a self-heal safety net.
2. **Sign convention.** Confirm outflows are stored negative (they are, per
   `stockCalculation.ts`); the rebuild trusts `amount` signs.
3. **Federated names.** Don't bring the PoC's local `Site/Zone/Material` tables —
   the real service resolves those via federation. Buckets only store ids.
4. **Scale.** Per-edit recompute is O(one pile) → fine. Time the full backfill on
   production volume; if needed, batch the rebuild by site.
5. **Idempotency.** Event ingestion may retry; ensure recompute is safe to run
   repeatedly (it is — it's a delete-and-re-derive of one pile).

## Reference

- Core algorithm + decisions: [`README.md`](./README.md)
- The candle/gaps-and-islands SQL: `src/infrastructure/repositories/bucket.repository.ts`
- Oracle of correct stock behavior in the real repo: `src/core/stockCalculation.ts`
