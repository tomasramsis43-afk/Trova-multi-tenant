import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ReceiptService } from './receipt.service.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const ReceiptBody = z.strictObject({
  requestId: z.string().uuid(),
  customerId: z.string().uuid(),
  branchId: z.string().uuid(),
  accountId: z.string().uuid(),
  date: DateOnly,
  amount: money,
  reference: z.string().trim().min(1).max(100).optional(),
  memo: z.string().trim().max(500).optional(),
  allocations: z
    .array(z.strictObject({ invoiceId: z.string().uuid(), amount: money }))
    .max(200)
    .default([]),
});

const ListQuery = z.strictObject({
  customerId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const OpenQuery = z.strictObject({ customerId: z.string().uuid() });

@Controller('sales/receipts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class ReceiptsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  @Get()
  @RequirePermission('sales.receipts.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.salesReceipt.findMany({
        where: q.customerId ? { customerId: q.customerId } : {},
        select: { id: true, number: true, date: true, customerId: true, amount: true },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: q.limit,
      }),
    );
    return rows.map((r) => ({ ...r, date: fmt(r.date), amount: r.amount.toFixed() }));
  }

  @Get('open-invoices')
  @RequirePermission('sales.receipts.view')
  async open(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(OpenQuery)) q: z.infer<typeof OpenQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) => this.receipts.openInvoices(tx, q.customerId));
    return rows.map((r) => ({ ...r, date: fmt(r.date), dueDate: fmt(r.dueDate) }));
  }

  @Get(':id')
  @RequirePermission('sales.receipts.view')
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const d = await this.inTenant(req, (tx) =>
      tx.salesReceipt.findUnique({
        where: { id },
        select: {
          id: true,
          number: true,
          date: true,
          branchId: true,
          customerId: true,
          accountId: true,
          amount: true,
          reference: true,
          memo: true,
          journalEntryId: true,
          allocations: { select: { invoiceId: true, amount: true } },
        },
      }),
    );
    if (!d) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    return {
      ...d,
      date: fmt(d.date),
      amount: d.amount.toFixed(),
      allocations: d.allocations.map((a) => ({ ...a, amount: a.amount.toFixed() })),
    };
  }

  /** Saved and posted in one step: there is no draft of money already received. */
  @Post()
  @HttpCode(201)
  @RequirePermission('sales.receipts.create')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ReceiptBody)) body: z.infer<typeof ReceiptBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.receipts.create(
        tx,
        { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
        { ...body, date: toDate(body.date) },
      ),
    );
  }
}
