import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchShared } from '../authz/branch-scope.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { supplierRating } from './supplier-rating.js';

const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z._-]{1,40}$/);
const name = z.string().trim().min(1).max(200);
const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable();
const SupplierFields = {
  nameAr: name,
  nameEn: name,
  vatNumber: optionalText(40),
  email: z.email().nullable(),
  phone: optionalText(40),
  address: optionalText(500),
  paymentTermsDays: z.number().int().min(0).max(365),
};
export const SupplierBody = z.strictObject({
  ...SupplierFields,
  code,
  vatNumber: SupplierFields.vatNumber.default(null),
  email: SupplierFields.email.default(null),
  phone: SupplierFields.phone.default(null),
  address: SupplierFields.address.default(null),
  paymentTermsDays: SupplierFields.paymentTermsDays.default(0),
});
const SupplierPatch = z.strictObject({ ...SupplierFields, isActive: z.boolean() }).partial();
const SuppliersQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const SUPPLIER_SELECT = {
  id: true,
  code: true,
  nameAr: true,
  nameEn: true,
  vatNumber: true,
  email: true,
  phone: true,
  address: true,
  paymentTermsDays: true,
  isActive: true,
} as const;

@Controller('purchases')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class SuppliersController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private audit(
    tx: TenantTx,
    req: AuthzRequest,
    action: string,
    entity: string,
    entityId: string,
    after: object,
  ) {
    return writeAudit(tx, {
      tenantId: req.auth!.tenantId!,
      actorId: req.auth!.userId,
      action,
      entity,
      entityId,
      after,
    });
  }

  /** The codes a purchase line needs, for a role or company without the sales module. */
  @Get('tax-codes')
  @RequireAnyPermission('purchases.invoices.view', 'purchases.orders.view')
  @BranchShared()
  async taxCodes(@Req() req: AuthzRequest) {
    const rows = await this.inTenant(req, (tx) =>
      tx.taxCode.findMany({
        select: {
          id: true,
          code: true,
          nameAr: true,
          nameEn: true,
          rate: true,
          category: true,
          isActive: true,
        },
        orderBy: { code: 'asc' },
      }),
    );
    return rows.map((r) => ({ ...r, rate: r.rate.toFixed() }));
  }

  @Get('suppliers')
  @RequirePermission('purchases.suppliers.view')
  @BranchShared()
  async suppliers(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SuppliersQuery)) q: z.infer<typeof SuppliersQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.supplier.findMany({
        where: q.q
          ? {
              OR: [
                { code: { contains: q.q, mode: 'insensitive' } },
                { nameAr: { contains: q.q, mode: 'insensitive' } },
                { nameEn: { contains: q.q, mode: 'insensitive' } },
                { phone: { contains: q.q } },
              ],
            }
          : undefined,
        select: SUPPLIER_SELECT,
        orderBy: { code: 'asc' },
        take: q.limit,
        skip: q.offset,
      }),
    );
    // As with customers: a branch reader is not told how to reach a supplier by post or mail,
    // which no purchase document shows. Whoever edits suppliers gets them, so that saving the
    // form does not clear them.
    const personal =
      AuthzService.allows(req.grants!, 'purchases.suppliers.view') ||
      AuthzService.allows(req.grants!, 'purchases.suppliers.manage');
    return personal ? rows : rows.map((r) => ({ ...r, email: null, address: null }));
  }

  /** Built from orders, receipts, returns and quotes, so it needs the right to see orders. */
  @Get('suppliers/:id/rating')
  @RequirePermission('purchases.orders.view')
  async rating(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.supplier.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'SUPPLIER_NOT_FOUND' });
      }
      // What was returned of what was billed is for those who see the invoices.
      const bills = AuthzService.allows(req.grants!, 'purchases.invoices.view');
      return supplierRating(tx, req.auth!.tenantId!, id, bills);
    });
  }

  @Post('suppliers')
  @HttpCode(201)
  @RequirePermission('purchases.suppliers.manage')
  async createSupplier(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SupplierBody)) body: z.infer<typeof SupplierBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      if (await tx.supplier.findFirst({ where: { code: body.code }, select: { id: true } })) {
        throw new ConflictException({ code: 'SUPPLIER_CODE_TAKEN' });
      }
      const c = await tx.supplier.create({
        data: { tenantId: req.auth!.tenantId!, ...body },
        select: { id: true, code: true },
      });
      await this.audit(tx, req, 'purchases.supplier.create', 'supplier', c.id, { code: c.code });
      return c;
    });
  }

  @Patch('suppliers/:id')
  @RequirePermission('purchases.suppliers.manage')
  async updateSupplier(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SupplierPatch)) body: z.infer<typeof SupplierPatch>,
  ): Promise<{ id: string }> {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.supplier.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'SUPPLIER_NOT_FOUND' });
      }
      await tx.supplier.update({ where: { id }, data: body, select: { id: true } });
      await this.audit(tx, req, 'purchases.supplier.update', 'supplier', id, body);
      return { id };
    });
  }
}
