import { registerEnumType } from '@nestjs/graphql';
import { TransactionType } from '../../../constants/transaction-type';

// Register the TS enum as a GraphQL enum (side-effect on import).
registerEnumType(TransactionType, {
  name: 'TransactionType',
  description: 'PRODUCTION | SOURCEMATERIAL | DELIVERY | INVENTORY_CHECK',
});

export { TransactionType };
