-- Use the same low/high/avg names as flow_bucket (drop the "balance" infix).
ALTER TABLE "stock_bucket" RENAME COLUMN "open_balance_kg" TO "open_kg";
ALTER TABLE "stock_bucket" RENAME COLUMN "high_balance_kg" TO "high_kg";
ALTER TABLE "stock_bucket" RENAME COLUMN "low_balance_kg" TO "low_kg";
ALTER TABLE "stock_bucket" RENAME COLUMN "close_balance_kg" TO "close_kg";
ALTER TABLE "stock_bucket" RENAME COLUMN "avg_balance_kg" TO "avg_kg";
