import { Field, Float, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class GenerateBucketsResult {
  @Field(() => String, { description: 'Active bucket resolution, e.g. "1h".' })
  resolution: string;

  @Field(() => Int, { description: 'Number of stockpiles in the system.' })
  stockpiles: number;

  @Field(() => Int, {
    description: 'Non-deleted transactions folded into buckets.',
  })
  transactionsProcessed: number;

  @Field(() => Int, { description: 'Rows written to flow_bucket.' })
  flowBucketRows: number;

  @Field(() => Int, { description: 'Rows written to stock_bucket.' })
  stockBucketRows: number;

  @Field(() => Float, {
    description: 'Milliseconds spent building flow_bucket.',
  })
  flowMs: number;

  @Field(() => Float, {
    description: 'Milliseconds spent building stock_bucket.',
  })
  stockMs: number;

  @Field(() => Float, { description: 'Total rebuild time in milliseconds.' })
  totalMs: number;
}
