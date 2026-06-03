import { Args, ID, Mutation, Resolver } from '@nestjs/graphql';
import { IngestService } from '../../core/services/ingest.service';
import { IngestResult } from './models/ingest-result.model';
import {
  InsertTransactionInput,
  RecordAdjustmentInput,
  UpdateTransactionInput,
} from './models/ingest.input';

@Resolver()
export class IngestResolver {
  constructor(private readonly ingest: IngestService) {}

  @Mutation(() => IngestResult, {
    description:
      'Insert a production/source/delivery transaction (may be backdated) and recompute its stockpile.',
  })
  insertTransaction(
    @Args('input') input: InsertTransactionInput,
  ): Promise<IngestResult> {
    return this.ingest.insertTransaction(input);
  }

  @Mutation(() => IngestResult, {
    description:
      'Update a transaction (amount/absoluteKg/timestamp/comment) and recompute its stockpile.',
  })
  updateTransaction(
    @Args('input') input: UpdateTransactionInput,
  ): Promise<IngestResult> {
    return this.ingest.updateTransaction(input);
  }

  @Mutation(() => IngestResult, {
    description: 'Soft-delete a transaction and recompute its stockpile.',
  })
  deleteTransaction(
    @Args('id', { type: () => ID }) id: string,
  ): Promise<IngestResult> {
    return this.ingest.deleteTransaction(id);
  }

  @Mutation(() => IngestResult, {
    description:
      'Record an inventory-check adjustment (absolute stock at a timestamp) and recompute forward.',
  })
  recordAdjustment(
    @Args('input') input: RecordAdjustmentInput,
  ): Promise<IngestResult> {
    return this.ingest.recordAdjustment(input);
  }
}
