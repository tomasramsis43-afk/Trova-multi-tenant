import {
  BadRequestException,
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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import { BranchShared } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequireAnyPermission,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { AddressFields } from '../common/address.js';
import { exemptionFits, ID_SCHEMES } from '../e-invoicing/zatca/ubl.js';

const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z._-]{1,40}$/);
const name = z.string().trim().min(1).max(200);
const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable();
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const CustomerFields = {
  nameAr: name,
  nameEn: name,
  vatNumber: optionalText(40),
  email: z.email().nullable(),
  phone: optionalText(40),
  address: optionalText(500),
  paymentTermsDays: z.number().int().min(0).max(365),
  creditLimit: money.nullable(),
  priceListId: z.string().uuid().nullable(),
  ...AddressFields,
  // No country: the same as the company's.
  countryCode: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  // NID: the Egyptian national ID.
  idScheme: z.enum([...ID_SCHEMES, 'NID']).nullable(),
  idNumber: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{1,40}$/)
    .nullable(),
};
/** A number means nothing without its kind, so the two are set and cleared together. */
const idComplete = (c: { idScheme?: string | null; idNumber?: string | null }) =>
  c.idScheme === undefined || c.idNumber === undefined
    ? c.idScheme === c.idNumber
    : (c.idScheme === null) === (c.idNumber === null);
export const CustomerBody = z
  .strictObject({
    ...CustomerFields,
    code,
    vatNumber: CustomerFields.vatNumber.default(null),
    email: CustomerFields.email.default(null),
    phone: CustomerFields.phone.default(null),
    address: CustomerFields.address.default(null),
    paymentTermsDays: CustomerFields.paymentTermsDays.default(0),
    creditLimit: CustomerFields.creditLimit.default(null),
    priceListId: CustomerFields.priceListId.default(null),
    street: CustomerFields.street.default(null),
    buildingNo: CustomerFields.buildingNo.default(null),
    district: CustomerFields.district.default(null),
    city: CustomerFields.city.default(null),
    postalCode: CustomerFields.postalCode.default(null),
    countryCode: CustomerFields.countryCode.default(null),
    idScheme: CustomerFields.idScheme.default(null),
    idNumber: CustomerFields.idNumber.default(null),
  })
  .refine(idComplete);
const CustomerPatch = z
  .strictObject({ ...CustomerFields, isActive: z.boolean() })
  .partial()
  .refine(idComplete);
const CustomersQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  /** One customer by id, for a screen opened on them. */
  id: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const TaxBody = z
  .strictObject({
    code,
    nameAr: name,
    nameEn: name,
    rate: z.string().regex(/^\d{1,3}(\.\d{1,3})?$/),
    category: z.enum(['S', 'Z', 'E', 'O']),
    exemptionCode: z.string().max(20).nullable().default(null),
  })
  .refine((t) => Number(t.rate) <= 100 && (t.category === 'S' || Number(t.rate) === 0))
  .refine((t) => exemptionFits(t.exemptionCode, t.category));
const TaxPatch = z
  .strictObject({ isActive: z.boolean(), exemptionCode: z.string().max(20).nullable() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const SettingsBody = z.strictObject({
  revenueAccountId: z.string().uuid(),
  returnsAccountId: z.string().uuid(),
  cogsAccountId: z.string().uuid(),
});

const CUSTOMER_SELECT = {
  id: true,
  code: true,
  nameAr: true,
  nameEn: true,
  vatNumber: true,
  email: true,
  phone: true,
  address: true,
  street: true,
  buildingNo: true,
  district: true,
  city: true,
  postalCode: true,
  countryCode: true,
  idScheme: true,
  idNumber: true,
  paymentTermsDays: true,
  creditLimit: true,
  priceListId: true,
  isActive: true,
} as const;

const SalespersonBody = z.strictObject({ name: z.string().trim().min(1).max(120) });
const SalespersonPatch = SalespersonBody.extend({ isActive: z.boolean() }).partial();

@Controller('sales')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class SalesMasterController {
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

  private async priceListExists(tx: TenantTx, id: string | null | undefined) {
    if (id && !(await tx.priceList.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'PRICE_LIST_NOT_FOUND' });
    }
  }

  /** The seller's details on printed documents, for users without the company settings. */
  @Get('print-header')
  @RequireAnyPermission('sales.invoices.view', 'hotel.reservations.view')
  @BranchShared()
  async printHeader(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: {
          legalName: true,
          tradeName: true,
          vatNumber: true,
          crNumber: true,
          street: true,
          buildingNo: true,
          district: true,
          city: true,
          postalCode: true,
          logo: true,
        },
      }),
    );
  }

  @Get('salespeople')
  @RequirePermission('sales.invoices.view')
  @BranchShared()
  async salespeople(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.salesperson.findMany({
        select: { id: true, name: true, isActive: true },
        orderBy: { name: 'asc' },
      }),
    );
  }

  @Post('salespeople')
  @HttpCode(201)
  @RequirePermission('sales.settings.manage')
  async addSalesperson(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SalespersonBody)) body: z.infer<typeof SalespersonBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.salespersonNameFree(tx, body.name);
      return tx.salesperson.create({
        data: { tenantId: req.auth!.tenantId!, name: body.name },
        select: { id: true },
      });
    });
  }

  @Patch('salespeople/:id')
  @RequirePermission('sales.settings.manage')
  async changeSalesperson(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SalespersonPatch)) body: z.infer<typeof SalespersonPatch>,
  ) {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.salesperson.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'SALESPERSON_NOT_FOUND' });
      }
      if (body.name) await this.salespersonNameFree(tx, body.name, id);
      await tx.salesperson.update({ where: { id }, data: body, select: { id: true } });
      return { id };
    });
  }

  private async salespersonNameFree(tx: TenantTx, name: string, except?: string) {
    const taken = await tx.salesperson.findFirst({
      where: { name, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'SALESPERSON_NAME_TAKEN' });
  }

  @Get('customers')
  @RequirePermission('sales.customers.view')
  @BranchShared()
  async customers(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(CustomersQuery)) q: z.infer<typeof CustomersQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.customer.findMany({
        where: {
          id: q.id,
          ...(q.q
            ? {
                OR: [
                  { code: { contains: q.q, mode: 'insensitive' } },
                  { nameAr: { contains: q.q, mode: 'insensitive' } },
                  { nameEn: { contains: q.q, mode: 'insensitive' } },
                  { phone: { contains: q.q } },
                ],
              }
            : {}),
        },
        select: CUSTOMER_SELECT,
        orderBy: { code: 'asc' },
        take: q.limit,
        skip: q.offset,
      }),
    );
    // The credit limit is a company matter: not told to someone who reads for a branch only.
    const whole = AuthzService.allows(req.grants!, 'sales.customers.view');
    // Nor their email and identity number, which no sales document shows. Whoever edits
    // customers gets them, so that saving the form does not clear them.
    const personal = whole || AuthzService.allows(req.grants!, 'sales.customers.manage');
    return rows.map((r) => ({
      ...r,
      ...(personal ? {} : { email: null, idScheme: null, idNumber: null }),
      creditLimit: whole ? (r.creditLimit?.toFixed() ?? null) : null,
    }));
  }

  @Post('customers')
  @HttpCode(201)
  @RequirePermission('sales.customers.manage')
  async createCustomer(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CustomerBody)) body: z.infer<typeof CustomerBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      if (await tx.customer.findFirst({ where: { code: body.code }, select: { id: true } })) {
        throw new ConflictException({ code: 'CUSTOMER_CODE_TAKEN' });
      }
      await this.priceListExists(tx, body.priceListId);
      const c = await tx.customer.create({
        data: { tenantId: req.auth!.tenantId!, ...body },
        select: { id: true, code: true },
      });
      await this.audit(tx, req, 'sales.customer.create', 'customer', c.id, { code: c.code });
      return c;
    });
  }

  @Patch('customers/:id')
  @RequirePermission('sales.customers.manage')
  async updateCustomer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CustomerPatch)) body: z.infer<typeof CustomerPatch>,
  ): Promise<{ id: string }> {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.customer.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
      }
      await this.priceListExists(tx, body.priceListId);
      await tx.customer.update({ where: { id }, data: body, select: { id: true } });
      // The credit limit decides what can be sold, so every change is traceable.
      await this.audit(tx, req, 'sales.customer.update', 'customer', id, body);
      return { id };
    });
  }

  @Get('tax-codes')
  @RequirePermission('sales.invoices.view')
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
          exemptionCode: true,
          isActive: true,
        },
        orderBy: { code: 'asc' },
      }),
    );
    return rows.map((r) => ({ ...r, rate: r.rate.toFixed() }));
  }

  /** A rate never changes once made: a new rate is a new code, and the old one is switched off. */
  @Post('tax-codes')
  @HttpCode(201)
  @RequirePermission('sales.settings.manage')
  async createTaxCode(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TaxBody)) body: z.infer<typeof TaxBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      if (await tx.taxCode.findFirst({ where: { code: body.code }, select: { id: true } })) {
        throw new ConflictException({ code: 'TAX_CODE_TAKEN' });
      }
      const t = await tx.taxCode.create({
        data: { tenantId: req.auth!.tenantId!, ...body },
        select: { id: true, code: true },
      });
      await this.audit(tx, req, 'sales.tax_code.create', 'tax_code', t.id, body);
      return t;
    });
  }

  @Patch('tax-codes/:id')
  @RequirePermission('sales.settings.manage')
  async updateTaxCode(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TaxPatch)) body: z.infer<typeof TaxPatch>,
  ): Promise<{ id: string }> {
    return this.inTenant(req, async (tx) => {
      const t = await tx.taxCode.findUnique({ where: { id }, select: { category: true } });
      if (!t) throw new NotFoundException({ code: 'TAX_CODE_NOT_FOUND' });
      if (!exemptionFits(body.exemptionCode ?? null, t.category)) {
        throw new BadRequestException({ code: 'EXEMPTION_INVALID' });
      }
      await tx.taxCode.update({ where: { id }, data: body, select: { id: true } });
      await this.audit(tx, req, 'sales.tax_code.update', 'tax_code', id, body);
      return { id };
    });
  }

  @Put('settings')
  @RequirePermission('sales.settings.manage')
  async saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const expected = [
        [body.revenueAccountId, 'revenue'],
        [body.returnsAccountId, 'revenue'],
        [body.cogsAccountId, 'expense'],
      ] as const;
      for (const [accountId, type] of expected) {
        const a = await tx.account.findUnique({
          where: { id: accountId },
          select: { type: true, isActive: true, isPostable: true, controlKind: true },
        });
        if (!a?.isActive || !a.isPostable || a.controlKind || a.type !== type) {
          throw new BadRequestException({ code: 'ACCOUNT_INVALID', accountId });
        }
      }
      await tx.salesSettings.upsert({
        where: { tenantId },
        create: { tenantId, ...body },
        update: body,
        select: { tenantId: true },
      });
      await this.audit(tx, req, 'sales.settings', 'tenant', tenantId, body);
      return body;
    });
  }
}
