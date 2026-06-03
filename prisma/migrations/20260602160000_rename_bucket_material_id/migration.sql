-- Rename the bucket tables' material column to match the rest of the schema
-- (MaterialTransaction.materialId, Stockpile is the only place the legacy
-- `materialVariantId` name still lives). Metadata-only rename; index
-- definitions that reference the column update automatically, so the index
-- NAMES (idx_flow_mat_*, idx_stock_mat_*) stay the same.
ALTER TABLE "flow_bucket"  RENAME COLUMN material_variant_id TO material_id;
ALTER TABLE "stock_bucket" RENAME COLUMN material_variant_id TO material_id;
