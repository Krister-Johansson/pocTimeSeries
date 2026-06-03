import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  TransactionRepository,
  DbClient,
} from '../../infrastructure/repositories/transaction.repository';
import { BucketRepository } from '../../infrastructure/repositories/bucket.repository';
import { RecomputeService } from './recompute.service';
import {
  signedAmount,
  TransactionType,
} from '../../constants/transaction-type';
import {
  InsertTransactionInput,
  RecordAdjustmentInput,
  UpdateTransactionInput,
} from '../../api/mutations/models/ingest.input';
import { IngestResult } from '../../api/mutations/models/ingest-result.model';
import { round } from '../../common/round';

/**
 * Write path. Each edit runs as ONE transaction that takes a per-pile advisory
 * lock, writes the log row, and recomputes that pile's buckets — so concurrent
 * edits to the same pile serialize, and a row is never visible without fresh
 * buckets (a failed recompute rolls the write back).
 */
@Injectable()
export class IngestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transactions: TransactionRepository,
    private readonly recompute: RecomputeService,
    private readonly buckets: BucketRepository,
  ) {}

  async insertTransaction(
    input: InsertTransactionInput,
  ): Promise<IngestResult> {
    if (input.transactionType === TransactionType.INVENTORY_CHECK) {
      throw new BadRequestException(
        'Use recordAdjustment for inventory checks.',
      );
    }
    const sp = await this.transactions.findStockpile(input.stockpileId);
    if (!sp) {
      throw new NotFoundException(`Stockpile ${input.stockpileId} not found.`);
    }
    const signed = signedAmount(input.transactionType, input.amount);

    return this.writeAndRecompute(sp.id, async (tx) => {
      const row = await this.transactions.create(
        {
          stockpileId: sp.id,
          siteId: sp.siteId,
          zoneId: sp.zoneId,
          materialId: sp.materialVariantId,
          transactionType: input.transactionType,
          amount: signed,
          timestamp: input.timestamp,
          comment: input.comment ?? null,
        },
        tx,
      );
      return row.id;
    });
  }

  async updateTransaction(
    input: UpdateTransactionInput,
  ): Promise<IngestResult> {
    const row = await this.transactions.findById(input.id);
    if (!row) {
      throw new NotFoundException(`Transaction ${input.id} not found.`);
    }
    const data: Prisma.MaterialTransactionUncheckedUpdateInput = {};
    if (input.timestamp !== undefined) data.timestamp = input.timestamp;
    if (input.comment !== undefined) data.comment = input.comment;
    if (
      (row.transactionType as TransactionType) ===
      TransactionType.INVENTORY_CHECK
    ) {
      if (input.absoluteKg !== undefined)
        data.modifiedAmount = input.absoluteKg;
    } else if (input.amount !== undefined) {
      data.amount = signedAmount(
        row.transactionType as TransactionType,
        input.amount,
      );
    }
    return this.writeAndRecompute(row.stockpileId, async (tx) => {
      await this.transactions.update(input.id, data, tx);
      return input.id;
    });
  }

  async deleteTransaction(id: string): Promise<IngestResult> {
    const row = await this.transactions.findById(id);
    if (!row) {
      throw new NotFoundException(`Transaction ${id} not found.`);
    }
    return this.writeAndRecompute(row.stockpileId, async (tx) => {
      await this.transactions.softDelete(id, tx);
      return id;
    });
  }

  async recordAdjustment(input: RecordAdjustmentInput): Promise<IngestResult> {
    const sp = await this.transactions.findStockpile(input.stockpileId);
    if (!sp) {
      throw new NotFoundException(`Stockpile ${input.stockpileId} not found.`);
    }
    return this.writeAndRecompute(sp.id, async (tx) => {
      const row = await this.transactions.create(
        {
          stockpileId: sp.id,
          siteId: sp.siteId,
          zoneId: sp.zoneId,
          materialId: sp.materialVariantId,
          transactionType: TransactionType.INVENTORY_CHECK,
          amount: 0,
          modifiedAmount: input.absoluteKg,
          timestamp: input.timestamp,
          comment: input.comment ?? null,
        },
        tx,
      );
      return row.id;
    });
  }

  /** lock(pile) + write + recompute, atomically. */
  private writeAndRecompute(
    stockpileId: string,
    write: (tx: DbClient) => Promise<string>,
  ): Promise<IngestResult> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`,
          stockpileId,
        );
        const transactionId = await write(tx);
        const rc = await this.recompute.recomputeWithin(tx, stockpileId);
        const currentStockKg = round(
          await this.buckets.getCurrentStock(stockpileId, tx),
          2,
        );
        return {
          transactionId,
          stockpileId,
          currentStockKg,
          flowBucketRows: rc.flowBucketRows,
          stockBucketRows: rc.stockBucketRows,
          recomputeMs: rc.recomputeMs,
        };
      },
      { timeout: 60_000 },
    );
  }
}
