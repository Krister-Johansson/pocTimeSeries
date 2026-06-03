import { Field, Float, ID, Int, ObjectType } from '@nestjs/graphql';

@ObjectType({
  description:
    'Result of an ingest mutation + the scoped recompute it triggered.',
})
export class IngestResult {
  @Field(() => ID, { nullable: true })
  transactionId: string | null;

  @Field(() => ID)
  stockpileId: string;

  @Field(() => Float, {
    description:
      'Current stock for the pile (latest bucket close) after recompute.',
  })
  currentStockKg: number;

  @Field(() => Int)
  flowBucketRows: number;

  @Field(() => Int)
  stockBucketRows: number;

  @Field(() => Float, { description: 'Single-stockpile recompute time (ms).' })
  recomputeMs: number;
}
