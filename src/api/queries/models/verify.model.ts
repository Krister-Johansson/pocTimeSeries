import { Field, Float, ID, Int, ObjectType } from '@nestjs/graphql';

@ObjectType({
  description: 'A pile where bucket-derived stock disagrees with the log.',
})
export class StockDriftSample {
  @Field(() => ID)
  stockpileId: string;

  @Field(() => Float, {
    description: 'Current stock from the latest bucket (kg).',
  })
  bucketKg: number;

  @Field(() => Float, {
    description: 'Independent ground-truth from the raw log (kg).',
  })
  truthKg: number;

  @Field(() => Float, { description: 'bucketKg − truthKg.' })
  deltaKg: number;
}

@ObjectType({
  description: 'Result of verifying buckets against the raw transaction log.',
})
export class StockVerification {
  @Field(() => Int)
  checked: number;

  @Field(() => Int)
  mismatches: number;

  @Field(() => Float, { description: 'Largest absolute drift found (kg).' })
  maxDeltaKg: number;

  @Field(() => [StockDriftSample], { description: 'Worst offenders (capped).' })
  samples: StockDriftSample[];
}

@ObjectType({ description: 'Active bucket config + rebuild freshness.' })
export class BucketInfo {
  @Field(() => String)
  resolution: string;

  @Field(() => Boolean)
  rebuilding: boolean;

  @Field(() => Date, { nullable: true })
  lastRebuiltAt: Date | null;

  @Field(() => Float, {
    nullable: true,
    description: 'Last full-rebuild duration (ms).',
  })
  lastRebuildMs: number | null;
}
