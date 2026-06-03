import { Field, Float, ObjectType } from '@nestjs/graphql';

@ObjectType({
  description: 'An inventory-check adjustment within a bucket (for tooltips).',
})
export class StockAdjustment {
  @Field(() => String, { description: 'Adjustment business time (UTC ISO).' })
  timestamp: string;

  @Field(() => Float, {
    description: 'Computed stock immediately before the count.',
  })
  fromKg: number;

  @Field(() => Float, { description: 'Absolute stock the count set.' })
  toKg: number;

  @Field(() => Float, {
    description: 'toKg − fromKg (size of the correction).',
  })
  deltaKg: number;
}

@ObjectType({ description: 'OHLC stock candle for one pile in one bucket.' })
export class StockBucketCandle {
  @Field(() => Date)
  bucketStart: Date;

  @Field(() => Float)
  open: number;

  @Field(() => Float)
  high: number;

  @Field(() => Float)
  low: number;

  @Field(() => Float)
  close: number;

  @Field(() => Float)
  avg: number;

  @Field(() => Boolean)
  hasCheckpoint: boolean;

  @Field(() => [StockAdjustment], {
    nullable: true,
    description: 'Adjustments (inventory checks) in this bucket, oldest first.',
  })
  adjustments: StockAdjustment[] | null;
}
