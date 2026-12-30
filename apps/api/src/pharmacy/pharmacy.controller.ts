import {
  Body,
  ConflictException,
  Controller,
  Delete,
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
import { requireWarehouse, warehouseIds } from '../authz/branch-docs.js';
import { BranchScoped, BranchShared, branchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { companyDay } from '../clinic/common.js';
import { InsuranceService } from '../clinic/insurance.service.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text } from '../restaurant/common.js';
import { DispenseService } from './dispense.service.js';
import { itemWarnings } from './interactions.js';
import { RegisterService } from './register.service.js';
import { reorderRows } from './reorder.js';
import { RxFields, type Rx } from './rx.js';

const DrugsQuery = z.strictObject({
  q: text(100).optional(),
  /** Items that have no medicine details yet, to add them. */
  missing: z.literal('true').optional(),
});
const DrugBody = z.strictObject({
  ingredient: text(200),
  strength: text(60).nullable().default(null),
  form: text(60).nullable().default(null),
  manufacturer: text(120).nullable().default(null),
  prescription: z.boolean().default(false),
  controlled: z.boolean().optional(),
  scanUnit: z.string().trim().min(1).max(20).nullable().optional(),
});
const RegisterQuery = z.strictObject({
  itemId: z.string().uuid(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const InsurerFields = {
  name: text(120),
  copayPercent: z.number().int().min(0).max(100),
  copayMax: amount.nullable(),
};
const InsurerBody = z.strictObject(InsurerFields).partial().required({ name: true });
const InsurerPatch = z
  .strictObject({ ...InsurerFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const DispenseFields = {
  insurerId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  copayPercent: z.number().int().min(0).max(100).optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: z
          .string()
          .regex(/^\d{1,9}(\.\d{1,4})?$/)
          .refine((v) => Number(v) > 0),
      }),
    )
    .min(1)
    .max(50),
};
const QuoteBody = z.strictObject(DispenseFields);
const SellBody = z.strictObject({
  ...DispenseFields,
  requestId: z.string().uuid(),
  patientName: text(160),
  memberNo: text(60).optional(),
  approvalNo: text(60).optional(),
  accountId: z.string().uuid().optional(),
  rx: RxFields.optional(),
  patientPhone: text(30).optional(),
  total: amount,
  patientShare: amount,
  picked: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
        lotCode: z.string().max(100).optional(),
      }),
    )
    .max(500),
});
const SearchQuery = z.strictObject({ warehouseId: z.string().uuid(), q: text(100) });
const ReorderQuery = z.strictObject({
  warehouseId: z.string().uuid(),
  /** The days the sales pace is taken over, and the days of stock to order for. */
  days: z.coerce.number().int().min(7).max(365).default(30),
  cover: z.coerce.number().int().min(1).max(180).default(30),
});
const ClaimsQuery = z.strictObject({
  from: DateOnly,
  to: DateOnly,
  insurerId: z.string().uuid().optional(),
});
const ExpiryQuery = z.strictObject({
  days: z.coerce.number().int().min(0).max(3650).default(90),
});

export const ingredientKey = (s: string): string =>
  s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export interface DrugRow {
  itemId: string;
  sku: string;
  barcode: string | null;
  name: string;
  salePrice: string | null;
  tracking: string;
  ingredient: string | null;
  strength: string | null;
  form: string | null;
  manufacturer: string | null;
  prescription: boolean;
  controlled: boolean;
  scanUnit: string | null;
  qty: string;
  nextExpiry: string | null;
}

/** `own`: the warehouses of the caller's branches, or null for all of them. */
function drugRows(
  tx: TenantTx,
  own: string[] | null,
  filter: { like?: string; missing?: boolean; ingredientKey?: string; exclude?: string },
): Promise<DrugRow[]> {
  const like = filter.like ?? null;
  return tx.$queryRaw<DrugRow[]>`
    SELECT i.id AS "itemId", i.sku, i.barcode, i.name_ar AS name,
           COALESCE(i.sale_price_gross, i.sale_price)::text AS "salePrice", i.tracking::text,
           d.ingredient, d.strength, d.form, d.manufacturer,
           COALESCE(d.prescription, false) AS prescription,
           COALESCE(d.controlled, false) AS controlled,
           d.scan_unit AS "scanUnit",
           COALESCE((SELECT sum(b.qty) FROM stock_balances b
                      WHERE b.item_id = i.id
                        AND (${own}::uuid[] IS NULL OR b.warehouse_id = ANY (${own}::uuid[]))),
                    0)::text AS qty,
           (SELECT min(l.expiry)::text FROM (
              SELECT max(m.expiry_date) AS expiry FROM stock_moves m
               WHERE m.item_id = i.id AND m.lot_code IS NOT NULL
                 AND (${own}::uuid[] IS NULL OR m.warehouse_id = ANY (${own}::uuid[]))
               GROUP BY m.warehouse_id, m.lot_code
              HAVING sum(m.qty) > 0) l) AS "nextExpiry"
      FROM items i
      LEFT JOIN drug_infos d ON d.item_id = i.id
     WHERE i.is_active
       AND (CASE WHEN ${filter.missing ?? false} THEN d.item_id IS NULL AND i.is_stocked
                 ELSE d.item_id IS NOT NULL END)
       AND (${like}::text IS NULL OR i.name_ar ILIKE ${like} OR i.name_en ILIKE ${like}
            OR i.sku ILIKE ${like} OR i.barcode ILIKE ${like} OR d.ingredient ILIKE ${like}
            OR EXISTS (SELECT 1 FROM item_barcodes b WHERE b.item_id = i.id AND b.code ILIKE ${like}))
       AND (${filter.ingredientKey ?? null}::text IS NULL
            OR d.ingredient_key = ${filter.ingredientKey ?? null})
       AND (${filter.exclude ?? null}::uuid IS NULL OR i.id <> ${filter.exclude ?? null}::uuid)
     ORDER BY i.name_ar, i.sku
     LIMIT 200`;
}

/** A medicine sold while controlled stays in the register: its history must not disappear. */
async function keepRegister(tx: TenantTx, itemId: string): Promise<void> {
  if (await tx.stockMove.count({ where: { itemId, kind: 'sale_issue' } })) {
    throw new ConflictException({ code: 'CONTROLLED_HAS_SALES' });
  }
}

@Controller('pharmacy')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('pharmacy')
export class PharmacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly insurance: InsuranceService,
    private readonly dispense: DispenseService,
    private readonly register: RegisterService,
  ) {}

  /** What to order, from how fast each medicine sells in this warehouse. */
  @Get('reorder')
  @RequirePermission('purchases.orders.create')
  @BranchScoped()
  reorder(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ReorderQuery)) q: z.infer<typeof ReorderQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      await requireWarehouse(tx, scope, q.warehouseId);
      const branches = scope.kind === 'company' ? null : [...scope.ids];
      return reorderRows(tx, await companyDay(tx, req.auth!.tenantId!), q, branches);
    });
  }

  @Get('controlled')
  @RequirePermission('pharmacy.register.view')
  @BranchScoped()
  controlled(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.register.drugs(tx, scope));
  }

  @Get('controlled/register')
  @RequirePermission('pharmacy.register.view')
  @BranchScoped()
  movements(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RegisterQuery)) q: z.infer<typeof RegisterQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.register.register(tx, ctxOf(req), scope, q));
  }

  @Put('controlled/records/:invoiceId')
  @RequirePermission('pharmacy.register.manage')
  @BranchScoped()
  record(
    @Req() req: AuthzRequest,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
    @Body(new ZodPipe(RxFields.required())) body: Required<Rx>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.register.complete(tx, ctxOf(req), scope, invoiceId, body),
    );
  }

  /** The insurers are the clinic's too: one list, whoever added them. */
  @Get('insurers')
  @RequirePermission('pharmacy.insurance.sell')
  @BranchShared()
  insurers(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.insurance.list(tx));
  }

  @Post('insurers')
  @HttpCode(201)
  @RequirePermission('pharmacy.insurance.manage')
  createInsurer(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InsurerBody)) body: z.infer<typeof InsurerBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.insurance.create(tx, ctxOf(req), body));
  }

  @Patch('insurers/:id')
  @RequirePermission('pharmacy.insurance.manage')
  async updateInsurer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(InsurerPatch)) body: z.infer<typeof InsurerPatch>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.insurance.update(tx, ctxOf(req), id, body));
    return { id };
  }

  @Get('insurance/options')
  @RequirePermission('pharmacy.insurance.sell')
  @BranchScoped()
  options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.dispense.options(tx, scope));
  }

  @Get('insurance/items')
  @RequirePermission('pharmacy.insurance.sell')
  @BranchScoped()
  search(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SearchQuery)) q: z.infer<typeof SearchQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.dispense.search(tx, scope, q.warehouseId, q.q));
  }

  @Post('insurance/quote')
  @HttpCode(200)
  @RequirePermission('pharmacy.insurance.sell')
  @BranchScoped()
  quote(@Req() req: AuthzRequest, @Body(new ZodPipe(QuoteBody)) body: z.infer<typeof QuoteBody>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      const q = await this.dispense.quote(tx, ctxOf(req), scope, body);
      // The insurer's customer record stays on the server.
      return {
        warnings: await itemWarnings(
          tx,
          q.lines.map((l) => l.itemId),
        ),
        lines: q.lines,
        total: q.total,
        copayPercent: q.copayPercent,
        patientShare: q.patientShare,
        insurerShare: q.insurerShare,
      };
    });
  }

  @Post('insurance/sales')
  @HttpCode(201)
  @RequirePermission('pharmacy.insurance.sell')
  @BranchScoped()
  sell(@Req() req: AuthzRequest, @Body(new ZodPipe(SellBody)) body: z.infer<typeof SellBody>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.dispense.sell(tx, ctxOf(req), scope, body));
  }

  @Get('claims')
  @RequirePermission('pharmacy.insurance.sell')
  @BranchScoped()
  claims(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ClaimsQuery)) q: z.infer<typeof ClaimsQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.dispense.claims(tx, ctxOf(req), scope, q));
  }

  @Get('drugs')
  @RequirePermission('pharmacy.drugs.view')
  @BranchScoped()
  drugs(@Req() req: AuthzRequest, @Query(new ZodPipe(DrugsQuery)) q: z.infer<typeof DrugsQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) =>
      drugRows(tx, (await warehouseIds(tx, scope)) ?? null, {
        like: q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : undefined,
        missing: q.missing === 'true',
      }),
    );
  }

  /**
   * The tax a new medicine is sold with, by the same rule as the web's saleTax: with a VAT number
   * the standard rate, without one a zero rate. Here so that adding a medicine needs neither the
   * company settings nor the sales invoices.
   */
  @Get('sale-tax')
  @RequirePermission('pharmacy.drugs.manage')
  saleTax(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, async (tx) => {
      const { vatNumber } = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { vatNumber: true },
      });
      const live = await tx.taxCode.findMany({
        where: { isActive: true },
        select: { id: true, rate: true, category: true },
        orderBy: { code: 'asc' },
      });
      const zero = live.filter((c) => c.rate.isZero());
      const chosen = vatNumber
        ? live.find((c) => c.category === 'S' && !c.rate.isZero())
        : (zero.find((c) => c.category === 'O') ?? zero[0]);
      return { taxCodeId: chosen?.id ?? null };
    });
  }

  /** Medicines with the same active ingredient: the same strength and form first, then in stock. */
  @Get('drugs/:itemId/alternatives')
  @RequirePermission('pharmacy.drugs.view')
  @BranchScoped()
  alternatives(@Req() req: AuthzRequest, @Param('itemId', new ParseUUIDPipe()) itemId: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      const drug = await tx.drugInfo.findFirst({ where: { itemId } });
      if (!drug) throw new NotFoundException({ code: 'DRUG_NOT_FOUND' });
      const rows = await drugRows(tx, (await warehouseIds(tx, scope)) ?? null, {
        ingredientKey: drug.ingredientKey,
        exclude: itemId,
      });
      const same = (r: DrugRow) =>
        ingredientKey(r.strength ?? '') === ingredientKey(drug.strength ?? '') &&
        ingredientKey(r.form ?? '') === ingredientKey(drug.form ?? '');
      return rows
        .map((r) => ({ ...r, sameStrengthAndForm: same(r) }))
        .sort(
          (a, b) =>
            Number(b.sameStrengthAndForm) - Number(a.sameStrengthAndForm) ||
            Number(Number(b.qty) > 0) - Number(Number(a.qty) > 0),
        );
    });
  }

  @Put('drugs/:itemId')
  @RequirePermission('pharmacy.drugs.manage')
  save(
    @Req() req: AuthzRequest,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body(new ZodPipe(DrugBody)) body: z.infer<typeof DrugBody>,
  ) {
    const ctx = ctxOf(req);
    return inTenant(this.prisma, req, async (tx) => {
      const item = await tx.item.findFirst({ where: { id: itemId }, select: { id: true } });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      const before = await tx.drugInfo.findFirst({ where: { itemId } });
      const controlled = body.controlled ?? before?.controlled ?? false;
      if (before?.controlled && !controlled) await keepRegister(tx, itemId);
      const data = {
        ...body,
        controlled,
        // A controlled medicine is always a prescription one.
        prescription: body.prescription || controlled,
        ingredientKey: ingredientKey(body.ingredient),
      };
      await tx.drugInfo.upsert({
        where: { tenantId_itemId: { tenantId: ctx.tenantId, itemId } },
        create: { tenantId: ctx.tenantId, itemId, ...data },
        update: data,
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        action: 'pharmacy.drug.save',
        entity: 'item',
        entityId: itemId,
        after: body,
      });
      return { itemId };
    });
  }

  @Delete('drugs/:itemId')
  @RequirePermission('pharmacy.drugs.manage')
  remove(@Req() req: AuthzRequest, @Param('itemId', new ParseUUIDPipe()) itemId: string) {
    const ctx = ctxOf(req);
    return inTenant(this.prisma, req, async (tx) => {
      const before = await tx.drugInfo.findFirst({ where: { itemId } });
      if (before?.controlled) await keepRegister(tx, itemId);
      const { count } = await tx.drugInfo.deleteMany({ where: { itemId } });
      if (!count) throw new NotFoundException({ code: 'DRUG_NOT_FOUND' });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        action: 'pharmacy.drug.remove',
        entity: 'item',
        entityId: itemId,
        after: {},
      });
      return { itemId };
    });
  }

  /**
   * Batches that are expired or expire within `days`, with what they cost. Every batch with a
   * date counts, so an item still without medicine details is not left out.
   */
  @Get('expiry')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  expiry(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ExpiryQuery)) q: z.infer<typeof ExpiryQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      // The company's day, not the database's: a batch that ended yesterday is expired at once.
      const today = await companyDay(tx, req.auth!.tenantId!);
      return tx.$queryRaw<
        {
          itemId: string;
          name: string;
          warehouse: string;
          lotCode: string;
          qty: string;
          expiryDate: string;
          daysLeft: number;
          cost: string;
        }[]
      >`
        WITH lots AS (
          SELECT m.item_id, m.warehouse_id, m.lot_code, sum(m.qty) AS qty,
                 max(m.expiry_date) AS expiry
            FROM stock_moves m
           WHERE m.lot_code IS NOT NULL
             AND (${own}::uuid[] IS NULL OR m.warehouse_id = ANY (${own}::uuid[]))
           GROUP BY m.item_id, m.warehouse_id, m.lot_code
          HAVING sum(m.qty) > 0
        )
        SELECT l.item_id AS "itemId", i.name_ar AS name, w.name_ar AS warehouse,
               l.lot_code AS "lotCode", l.qty::text AS qty, l.expiry::text AS "expiryDate",
               (l.expiry - ${today}::date)::int AS "daysLeft",
               round(l.qty * COALESCE(b.value / NULLIF(b.qty, 0), 0), 2)::text AS cost
          FROM lots l
          JOIN items i ON i.id = l.item_id
          JOIN warehouses w ON w.id = l.warehouse_id
          LEFT JOIN stock_balances b ON b.item_id = l.item_id AND b.warehouse_id = l.warehouse_id
         WHERE l.expiry <= ${today}::date + ${q.days}::int
         ORDER BY l.expiry, i.name_ar, l.lot_code
         LIMIT 2000`;
    });
  }
}
