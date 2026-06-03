-- Mirror vce-service-site-stockpile's MaterialTransaction column names so the
-- bucket rebuild reads the real table unchanged. Checkpoints are detected via
-- transactionType = 'INVENTORY_CHECK' (no separate flag needed).
ALTER TABLE "MaterialTransaction" RENAME COLUMN "materialVariantId" TO "materialId";
ALTER TABLE "MaterialTransaction" RENAME COLUMN "absoluteKg" TO "modifiedAmount";
ALTER TABLE "MaterialTransaction" DROP COLUMN "isCheckpoint";
ALTER INDEX "MaterialTransaction_materialVariantId_timestamp_idx"
  RENAME TO "MaterialTransaction_materialId_timestamp_idx";
