import { Field, Float, ID, InputType } from '@nestjs/graphql';
import {
  IsDate,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MaxLength,
} from 'class-validator';
import { TransactionType } from './transaction-type.enum';

@InputType()
export class InsertTransactionInput {
  @Field(() => ID)
  @IsString()
  @IsNotEmpty()
  stockpileId: string;

  @Field(() => TransactionType)
  @IsEnum(TransactionType)
  transactionType: TransactionType;

  @Field(() => Float, {
    description:
      'Magnitude in kg; sign is applied by type (DELIVERY stored negative).',
  })
  @IsNumber()
  amount: number;

  @Field(() => Date, { description: 'Business time (UTC); may be backdated.' })
  @IsDate()
  timestamp: Date;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

@InputType()
export class UpdateTransactionInput {
  @Field(() => ID)
  @IsString()
  @IsNotEmpty()
  id: string;

  @Field(() => Float, {
    nullable: true,
    description:
      'New magnitude (kg); sign applied by type. Ignored for INVENTORY_CHECK.',
  })
  @IsOptional()
  @IsNumber()
  amount?: number;

  @Field(() => Float, {
    nullable: true,
    description: 'New absolute level (kg) — only for INVENTORY_CHECK rows.',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  absoluteKg?: number;

  @Field(() => Date, {
    nullable: true,
    description: 'New business time (UTC).',
  })
  @IsOptional()
  @IsDate()
  timestamp?: Date;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

@InputType()
export class RecordAdjustmentInput {
  @Field(() => ID)
  @IsString()
  @IsNotEmpty()
  stockpileId: string;

  @Field(() => Float, {
    description: 'Absolute stock level (kg) at the timestamp.',
  })
  @IsNumber()
  @Min(0)
  absoluteKg: number;

  @Field(() => Date, {
    description: 'Business time (UTC) the count applies to; may be backdated.',
  })
  @IsDate()
  timestamp: Date;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}
