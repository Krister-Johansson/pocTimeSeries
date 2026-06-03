/**
 * Single source of truth for the bucket tables' primary keys and indexes.
 *
 * The staging-swap rebuild creates each table fresh under a `_staging` name,
 * indexes it, then renames it (and its constraint/indexes) into place. Both the
 * CREATE side and the RENAME side need the exact same names/columns, so they
 * live here once and are consumed by `bucket.repository.ts`. The canonical
 * names must match the `map:` values in `schema.prisma` so Prisma sees no drift.
 */

export interface IndexSpec {
  /** index name while it lives on the staging table */
  staging: string;
  /** final (production) index name after the swap */
  canonical: string;
  /** column list, parenthesised — e.g. `(material_id, transaction_type, bucket_start)` */
  columns: string;
}

export interface StagingTableSpec {
  table: string;
  staging: string;
  pkeyStaging: string;
  pkeyCanonical: string;
  pkeyColumns: string;
  indexes: IndexSpec[];
}

export const FLOW_BUCKET: StagingTableSpec = {
  table: 'flow_bucket',
  staging: 'flow_bucket_staging',
  pkeyStaging: 'flow_bucket_staging_pkey',
  pkeyCanonical: 'flow_bucket_pkey',
  pkeyColumns: '(stockpile_id, bucket_start, transaction_type)',
  indexes: [
    {
      staging: 'flow_bucket_staging_mts',
      canonical: 'idx_flow_mat_type_start',
      columns: '(material_id, transaction_type, bucket_start)',
    },
    {
      staging: 'flow_bucket_staging_mzs',
      canonical: 'idx_flow_mat_zone_start',
      columns: '(material_id, zone_id, bucket_start)',
    },
  ],
};

export const STOCK_BUCKET: StagingTableSpec = {
  table: 'stock_bucket',
  staging: 'stock_bucket_staging',
  pkeyStaging: 'stock_bucket_staging_pkey',
  pkeyCanonical: 'stock_bucket_pkey',
  pkeyColumns: '(stockpile_id, bucket_start)',
  indexes: [
    {
      staging: 'stock_bucket_staging_spd',
      canonical: 'idx_stock_sp_start_desc',
      columns: '(stockpile_id, bucket_start DESC)',
    },
    {
      staging: 'stock_bucket_staging_mzs',
      canonical: 'idx_stock_mat_zone_start',
      columns: '(material_id, zone_id, bucket_start)',
    },
  ],
};

/** DDL to index a freshly-built staging table (PK first, then secondary indexes). */
export function createStagingIndexesSql(t: StagingTableSpec): string[] {
  return [
    `ALTER TABLE ${t.staging} ADD CONSTRAINT ${t.pkeyStaging} PRIMARY KEY ${t.pkeyColumns}`,
    ...t.indexes.map(
      (i) => `CREATE INDEX ${i.staging} ON ${t.staging} ${i.columns}`,
    ),
  ];
}

/** DDL to swap a staging table into place and restore canonical names. */
export function swapStagingSql(t: StagingTableSpec): string[] {
  return [
    `DROP TABLE ${t.table}`,
    `ALTER TABLE ${t.staging} RENAME TO ${t.table}`,
    `ALTER TABLE ${t.table} RENAME CONSTRAINT ${t.pkeyStaging} TO ${t.pkeyCanonical}`,
    ...t.indexes.map(
      (i) => `ALTER INDEX ${i.staging} RENAME TO ${i.canonical}`,
    ),
  ];
}
