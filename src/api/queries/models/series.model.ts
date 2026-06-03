import { Field, Float, ID, Int, ObjectType } from '@nestjs/graphql';
import { TransactionType } from '../../mutations/models/transaction-type.enum';
import { StockAdjustment } from './stock-bucket-candle.model';

@ObjectType()
export class FlowPoint {
  @Field(() => Date, {
    description: 'Local-timezone bucket start (UTC instant).',
  })
  bucketStart: Date;

  @Field(() => Float, {
    description: 'Magnitude moved in this bucket (tonnes).',
  })
  valueTonnes: number;

  @Field(() => Int)
  txCount: number;
}

@ObjectType({
  description: 'A flow series for one material + one transaction type.',
})
export class FlowSeries {
  @Field(() => ID)
  materialId: string;

  @Field(() => TransactionType)
  transactionType: TransactionType;

  @Field(() => [FlowPoint])
  points: FlowPoint[];
}

@ObjectType({
  description:
    'OHLC stock candle point (tonnes); summed across in-scope piles.',
})
export class StockPoint {
  @Field(() => Date, {
    description: 'Local-timezone bucket start (UTC instant).',
  })
  bucketStart: Date;

  @Field(() => Float)
  openTonnes: number;

  @Field(() => Float)
  highTonnes: number;

  @Field(() => Float)
  lowTonnes: number;

  @Field(() => Float)
  closeTonnes: number;

  @Field(() => [StockAdjustment], {
    nullable: true,
    description:
      'Adjustments in this bucket (kg), oldest first — for tooltips.',
  })
  adjustments: StockAdjustment[] | null;
}

@ObjectType({ description: 'A stock series for one material.' })
export class StockSeries {
  @Field(() => ID)
  materialId: string;

  @Field(() => [StockPoint])
  points: StockPoint[];
}

@ObjectType()
export class CurrentStockEntry {
  @Field(() => ID)
  materialId: string;

  @Field(() => Float)
  stockTonnes: number;
}
