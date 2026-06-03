import { ArgsType, Field, ID } from '@nestjs/graphql';
import {
  ArrayNotEmpty,
  IsDate,
  IsEnum,
  IsOptional,
  IsString,
} from 'class-validator';
import { Resolution } from './resolution.enum';
import { TransactionType } from '../../mutations/models/transaction-type.enum';
import { IsTimezone } from '../../../common/validators/is-timezone.validator';

@ArgsType()
export class FlowSeriesArgs {
  @Field(() => [ID], {
    description: 'Materials to return (one series per material+type).',
  })
  @ArrayNotEmpty()
  @IsString({ each: true })
  materialIds: string[];

  @Field(() => [TransactionType], { description: 'Flow types to include.' })
  @ArrayNotEmpty()
  @IsEnum(TransactionType, { each: true })
  types: TransactionType[];

  @Field(() => Date)
  @IsDate()
  from: Date;

  @Field(() => Date)
  @IsDate()
  to: Date;

  @Field(() => Resolution)
  @IsEnum(Resolution)
  resolution: Resolution;

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @ArrayNotEmpty()
  @IsString({ each: true })
  zoneIds?: string[];

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @ArrayNotEmpty()
  @IsString({ each: true })
  stockpileIds?: string[];

  @Field(() => String, {
    defaultValue: 'UTC',
    description: 'IANA timezone for bucketing.',
  })
  @IsTimezone()
  timezone: string;
}

@ArgsType()
export class StockSeriesArgs {
  @Field(() => [ID])
  @ArrayNotEmpty()
  @IsString({ each: true })
  materialIds: string[];

  @Field(() => Date)
  @IsDate()
  from: Date;

  @Field(() => Date)
  @IsDate()
  to: Date;

  @Field(() => Resolution)
  @IsEnum(Resolution)
  resolution: Resolution;

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @ArrayNotEmpty()
  @IsString({ each: true })
  zoneIds?: string[];

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @ArrayNotEmpty()
  @IsString({ each: true })
  stockpileIds?: string[];

  @Field(() => String, {
    defaultValue: 'UTC',
    description: 'IANA timezone for bucketing.',
  })
  @IsTimezone()
  timezone: string;
}

@ArgsType()
export class CurrentStockArgs {
  @Field(() => [ID])
  @ArrayNotEmpty()
  @IsString({ each: true })
  materialIds: string[];

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @ArrayNotEmpty()
  @IsString({ each: true })
  zoneIds?: string[];

  @Field(() => [ID], { nullable: true })
  @IsOptional()
  @ArrayNotEmpty()
  @IsString({ each: true })
  stockpileIds?: string[];
}
