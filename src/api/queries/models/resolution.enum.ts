import { registerEnumType } from '@nestjs/graphql';

/** Values are the Postgres date_trunc field names (used directly in SQL). */
export enum Resolution {
  HOUR = 'hour',
  DAY = 'day',
  WEEK = 'week',
  MONTH = 'month',
  QUARTER = 'quarter',
  YEAR = 'year',
}

registerEnumType(Resolution, {
  name: 'Resolution',
  description:
    'Bucket rollup unit (applied in the customer timezone via date_trunc).',
});
