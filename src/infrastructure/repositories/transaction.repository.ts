import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** PrismaService or an interactive-transaction client — both expose model delegates. */
export type DbClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class TransactionRepository {
  constructor(private readonly prisma: PrismaService) {}

  findStockpile(id: string, client: DbClient = this.prisma) {
    return client.stockpile.findUnique({ where: { id } });
  }

  findById(id: string, client: DbClient = this.prisma) {
    return client.materialTransaction.findUnique({ where: { id } });
  }

  create(
    data: Prisma.MaterialTransactionUncheckedCreateInput,
    client: DbClient = this.prisma,
  ) {
    return client.materialTransaction.create({ data });
  }

  softDelete(id: string, client: DbClient = this.prisma) {
    return client.materialTransaction.update({
      where: { id },
      data: { deleted: true },
    });
  }

  update(
    id: string,
    data: Prisma.MaterialTransactionUncheckedUpdateInput,
    client: DbClient = this.prisma,
  ) {
    return client.materialTransaction.update({ where: { id }, data });
  }
}
