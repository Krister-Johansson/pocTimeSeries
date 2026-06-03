-- Aggregate layer for the time-series stockpile PoC.
-- Created as raw SQL because the read/recompute paths use date_bin, window
-- functions and DISTINCT ON, which Prisma's schema language cannot express.

-- Per-type flow aggregate (long format: one row per (pile, bucket, type)).
CREATE TABLE "flow_bucket" (
  stockpile_id        TEXT        NOT NULL,
  material_variant_id TEXT        NOT NULL,
  site_id             TEXT        NOT NULL,
  zone_id             TEXT        NOT NULL,
  bucket_start        TIMESTAMPTZ NOT NULL,
  transaction_type    TEXT        NOT NULL,
  sum_kg              DOUBLE PRECISION NOT NULL DEFAULT 0,   -- signed (DELIVERED negative)
  tx_count            INTEGER          NOT NULL DEFAULT 0,
  min_kg              DOUBLE PRECISION,
  max_kg              DOUBLE PRECISION,
  avg_kg              DOUBLE PRECISION,
  first_tx_ts         TIMESTAMPTZ,
  last_tx_ts          TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT flow_bucket_pkey PRIMARY KEY (stockpile_id, bucket_start, transaction_type)
);
CREATE INDEX idx_flow_mat_type_start ON "flow_bucket" (material_variant_id, transaction_type, bucket_start);
CREATE INDEX idx_flow_mat_zone_start ON "flow_bucket" (material_variant_id, zone_id, bucket_start);

-- Cumulative stock candle (one row per pile/bucket).
CREATE TABLE "stock_bucket" (
  stockpile_id        TEXT        NOT NULL,
  material_variant_id TEXT        NOT NULL,
  site_id             TEXT        NOT NULL,
  zone_id             TEXT        NOT NULL,
  bucket_start        TIMESTAMPTZ NOT NULL,
  open_balance_kg     DOUBLE PRECISION NOT NULL,
  high_balance_kg     DOUBLE PRECISION NOT NULL,
  low_balance_kg      DOUBLE PRECISION NOT NULL,
  close_balance_kg    DOUBLE PRECISION NOT NULL,
  avg_balance_kg      DOUBLE PRECISION NOT NULL,            -- time-weighted
  has_checkpoint      BOOLEAN     NOT NULL DEFAULT false,
  checkpoint_abs_kg   DOUBLE PRECISION,
  checkpoint_ts       TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT stock_bucket_pkey PRIMARY KEY (stockpile_id, bucket_start)
);
CREATE INDEX idx_stock_sp_start_desc  ON "stock_bucket" (stockpile_id, bucket_start DESC);
CREATE INDEX idx_stock_mat_zone_start ON "stock_bucket" (material_variant_id, zone_id, bucket_start);

-- Singleton config controlling the active bucket resolution.
CREATE TABLE "bucket_config" (
  id           INTEGER     PRIMARY KEY DEFAULT 1,
  resolution   TEXT        NOT NULL DEFAULT '1h',
  interval_sql TEXT        NOT NULL DEFAULT '1 hour',
  origin       TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '2000-01-01T00:00:00Z',
  status       TEXT        NOT NULL DEFAULT 'READY',         -- READY | REBUILDING
  rebuilt_at   TIMESTAMPTZ,
  CONSTRAINT bucket_config_singleton CHECK (id = 1)
);
INSERT INTO "bucket_config" (id, resolution, interval_sql) VALUES (1, '1h', '1 hour');
