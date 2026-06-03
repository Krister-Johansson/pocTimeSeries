/**
 * PoC benchmark harness — drives the real GraphQL endpoint, times each
 * operation, and writes a self-contained HTML report to benchmark-results/.
 *
 * Run against a populated DB with the app running:
 *   npm run start            # in one shell
 *   npm run benchmark        # in another (uses whatever is currently seeded)
 *
 * Measures: full rebuild (generateBuckets), query latencies (current/flow/stock
 * at a couple of resolutions), one incremental back-dated edit (per-pile
 * recompute), and the drift check (verifyStock).
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { Agent, setGlobalDispatcher } from 'undici';
import { PrismaClient } from '@prisma/client';

// The 50M rebuild can take ~10 min; disable fetch header/body timeouts (default 300s).
setGlobalDispatcher(new Agent({ headersTimeout: 0, bodyTimeout: 0 }));

const ENDPOINT = process.env.GQL_ENDPOINT ?? 'http://localhost:3000/graphql';
const prisma = new PrismaClient();

async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data as T;
}

/** Time a GraphQL call; return {ms, data}. For queries, take the min of `runs`. */
async function timed<T>(
  query: string,
  variables?: Record<string, unknown>,
  runs = 1,
): Promise<{ ms: number; data: T }> {
  let best = Infinity;
  let data: T = undefined as T;
  for (let i = 0; i < runs; i++) {
    const t0 = DateTime.now().toMillis();
    data = await gql<T>(query, variables);
    best = Math.min(best, DateTime.now().toMillis() - t0);
  }
  return { ms: best, data };
}

async function main() {
  const started = DateTime.now();
  const results: { label: string; ms: number; detail: string }[] = [];

  // 1) Full rebuild (staging-swap). BENCH_SKIP_REBUILD=1 reuses the last
  // rebuild's timing (from bucketInfo) + live counts, to avoid re-paying it.
  let r: {
    totalMs: number;
    flowMs: number;
    stockMs: number;
    flowBucketRows: number;
    stockBucketRows: number;
    transactionsProcessed: number;
  };
  if (process.env.BENCH_SKIP_REBUILD === '1') {
    console.log('Skipping rebuild — reading last rebuild timing + counts...');
    const info = await gql<{ bucketInfo: { lastRebuildMs: number | null } }>(
      `{ bucketInfo { lastRebuildMs } }`,
    );
    const cnt = async (t: string) =>
      Number(
        (
          await prisma.$queryRawUnsafe<{ c: bigint }[]>(
            `SELECT count(*)::bigint AS c FROM ${t}`,
          )
        )[0].c,
      );
    r = {
      totalMs: info.bucketInfo.lastRebuildMs ?? 0,
      flowMs: 0,
      stockMs: 0,
      flowBucketRows: await cnt('flow_bucket'),
      stockBucketRows: await cnt('stock_bucket'),
      transactionsProcessed: Number(
        (
          await prisma.$queryRawUnsafe<{ c: bigint }[]>(
            `SELECT count(*)::bigint AS c FROM "MaterialTransaction" WHERE deleted=false`,
          )
        )[0].c,
      ),
    };
    results.push({
      label: 'Full rebuild — total (last run)',
      ms: r.totalMs,
      detail: `${r.flowBucketRows.toLocaleString()} flow + ${r.stockBucketRows.toLocaleString()} stock rows`,
    });
  } else {
    console.log('Rebuilding buckets (generateBuckets)...');
    const rebuild = await timed<{ generateBuckets: any }>(
      `mutation { generateBuckets { transactionsProcessed flowBucketRows stockBucketRows flowMs stockMs totalMs } }`,
    );
    r = rebuild.data.generateBuckets;
    results.push({
      label: 'Full rebuild — total',
      ms: r.totalMs,
      detail: `${r.flowBucketRows.toLocaleString()} flow + ${r.stockBucketRows.toLocaleString()} stock rows`,
    });
    results.push({
      label: 'Full rebuild — flow_bucket',
      ms: r.flowMs,
      detail: `${r.flowBucketRows.toLocaleString()} rows`,
    });
    results.push({
      label: 'Full rebuild — stock_bucket',
      ms: r.stockMs,
      detail: `${r.stockBucketRows.toLocaleString()} rows`,
    });
  }

  // pick the busiest material + stockpile (most buckets) for representative reads.
  const [{ id: materialId }] = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT material_id AS id FROM stock_bucket GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
  );
  const [{ id: stockpileId }] = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT stockpile_id AS id FROM stock_bucket WHERE material_id = $1 GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
    materialId,
  );
  const FROM = '2023-06-01T00:00:00Z';
  const TO = '2026-06-01T00:00:00Z';

  // 2) Query latencies (min of 3 runs).
  console.log('Timing queries...');
  const cur = await timed(
    `query($m:[ID!]!){ currentStock(materialIds:$m){ stockTonnes } }`,
    { m: [materialId] },
    3,
  );
  results.push({
    label: 'currentStock (1 material)',
    ms: cur.ms,
    detail: 'latest bucket per pile',
  });

  for (const res of ['MONTH', 'DAY'] as const) {
    const fs = await timed(
      `query($m:[ID!]!,$t:[TransactionType!]!){ flowSeries(materialIds:$m,types:$t,from:"${FROM}",to:"${TO}",resolution:${res}){ transactionType points{ valueTonnes } } }`,
      { m: [materialId], t: ['PRODUCTION', 'DELIVERY'] },
      3,
    );
    results.push({
      label: `flowSeries (${res}, 3y, 2 types)`,
      ms: fs.ms,
      detail: 'per-type rollup',
    });
    const ss = await timed(
      `query($m:[ID!]!){ stockSeries(materialIds:$m,from:"${FROM}",to:"${TO}",resolution:${res}){ points{ closeTonnes } } }`,
      { m: [materialId] },
      3,
    );
    results.push({
      label: `stockSeries (${res}, 3y)`,
      ms: ss.ms,
      detail: 'OHLC candle + carry-forward',
    });
  }

  // 3) Incremental back-dated edit on the busiest pile (worst case).
  console.log('Timing incremental edit...');
  const ins = await timed<{
    insertTransaction: {
      transactionId: string;
      recomputeMs: number;
      stockBucketRows: number;
    };
  }>(
    `mutation($in:InsertTransactionInput!){ insertTransaction(input:$in){ transactionId recomputeMs stockBucketRows } }`,
    {
      in: {
        stockpileId,
        transactionType: 'PRODUCTION',
        amount: 123,
        timestamp: '2024-06-15T12:00:00Z',
      },
    },
  );
  const ie = ins.data.insertTransaction;
  results.push({
    label: 'Incremental edit — server recompute',
    ms: ie.recomputeMs,
    detail: `1 pile, ${ie.stockBucketRows} buckets re-derived`,
  });
  results.push({
    label: 'Incremental edit — round-trip',
    ms: ins.ms,
    detail: 'insert + recompute + return',
  });
  // clean up the benchmark insert
  await gql(`mutation($id:ID!){ deleteTransaction(id:$id){ stockpileId } }`, {
    id: ie.transactionId,
  });

  // 4) Drift check.
  console.log('Running drift check (verifyStock)...');
  const v = await timed<{
    verifyStock: { checked: number; mismatches: number; maxDeltaKg: number };
  }>(`query{ verifyStock{ checked mismatches maxDeltaKg } }`);
  const vr = v.data.verifyStock;
  results.push({
    label: 'verifyStock (all piles, vs raw log)',
    ms: v.ms,
    detail: `${vr.checked} piles · ${vr.mismatches} mismatches · maxΔ ${vr.maxDeltaKg} kg`,
  });

  // --- write HTML report ---
  const txCount = r.transactionsProcessed;
  const title = `pocTimeSeries Benchmark — ${txCount.toLocaleString()} transactions`;
  const fmt = (ms: number) =>
    ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
  const rows = results
    .map(
      (x) =>
        `<tr><td>${x.label}</td><td class="num">${fmt(x.ms)}</td><td class="detail">${x.detail}</td></tr>`,
    )
    .join('\n');
  const barData = results.filter((x) => !x.label.startsWith('Full rebuild'));
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
<style>
 body{font:14px/1.5 -apple-system,system-ui,sans-serif;margin:40px;color:#1a1a1a;max-width:900px}
 h1{font-size:20px} h2{font-size:15px;margin-top:32px;color:#444}
 table{border-collapse:collapse;width:100%;margin:12px 0} th,td{border-bottom:1px solid #eee;padding:8px 10px;text-align:left}
 th{color:#666;font-weight:600;font-size:12px;text-transform:uppercase}
 td.num{text-align:right;font-variant-numeric:tabular-nums;font-weight:600} td.detail{color:#777}
 .meta{color:#888;font-size:13px} .ok{color:#0a7} .note{background:#f6f8fa;border-left:3px solid #ccc;padding:10px 14px;color:#555;margin-top:24px}
 canvas{margin:10px 0}
</style></head><body>
<h1>${title}</h1>
<p class="meta">Generated ${started.toISO()} · resolution 1h · ${r.flowBucketRows.toLocaleString()} flow + ${r.stockBucketRows.toLocaleString()} stock buckets · drift <span class="ok">${vr.mismatches === 0 ? '0 (exact)' : vr.mismatches}</span></p>
<h2>Results</h2>
<table><thead><tr><th>Operation</th><th class="num">Time</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table>
<h2>Read latency (lower is better)</h2>
<canvas id="c" height="120"></canvas>
<div class="note">Bucket resolution 1h. Reads are served from pre-aggregated buckets; <code>currentStock</code> is a latest-bucket lookup; <code>stockSeries</code> does per-pile carry-forward. Drift is measured against an independent ground truth recomputed from the raw log. Full-rebuild uses a staging-swap (build index-free → bulk index → atomic rename).</div>
<script>
new Chart(document.getElementById('c'),{type:'bar',
 data:{labels:${JSON.stringify(barData.map((x) => x.label))},
 datasets:[{label:'ms',data:${JSON.stringify(barData.map((x) => Math.round(x.ms)))},backgroundColor:'#4c8bf5'}]},
 options:{indexAxis:'y',plugins:{legend:{display:false}},scales:{x:{title:{display:true,text:'milliseconds'}}}}});
</script>
</body></html>`;

  const dir = join(process.cwd(), 'benchmark-results');
  mkdirSync(dir, { recursive: true });
  const file = join(
    dir,
    `poc-benchmark-${started.toFormat("yyyy-LL-dd'T'HH-mm-ss")}.html`,
  );
  writeFileSync(file, html);
  console.log(`\nReport written: ${file}`);
  console.table(results.map((x) => ({ op: x.label, time: fmt(x.ms) })));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
