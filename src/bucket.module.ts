import { Module } from '@nestjs/common';
import { BucketRepository } from './infrastructure/repositories/bucket.repository';
import { TransactionRepository } from './infrastructure/repositories/transaction.repository';
import { QueryRepository } from './infrastructure/repositories/query.repository';
import { RecomputeService } from './core/services/recompute.service';
import { IngestService } from './core/services/ingest.service';
import { QueryService } from './core/services/query.service';
import { BucketResolver } from './api/mutations/bucket.resolver';
import { IngestResolver } from './api/mutations/ingest.resolver';
import { QueryResolver } from './api/queries/query.resolver';

@Module({
  providers: [
    BucketRepository,
    TransactionRepository,
    QueryRepository,
    RecomputeService,
    IngestService,
    QueryService,
    BucketResolver,
    IngestResolver,
    QueryResolver,
  ],
  exports: [RecomputeService, IngestService, QueryService, BucketRepository],
})
export class BucketModule {}
