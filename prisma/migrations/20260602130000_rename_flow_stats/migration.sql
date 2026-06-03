-- Align flow per-transaction stat names with the stock candle vocabulary
-- (min/max -> low/high). RENAME preserves data and is metadata-only.
ALTER TABLE "flow_bucket" RENAME COLUMN "min_kg" TO "low_kg";
ALTER TABLE "flow_bucket" RENAME COLUMN "max_kg" TO "high_kg";
