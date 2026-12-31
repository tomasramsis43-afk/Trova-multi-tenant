import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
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
import { captureException } from '@sentry/nestjs';
import { z } from 'zod';
import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { SessionGuard } from '../auth/session.guard.js';
import { deviceIds, requireOwn, requireWarehouse } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, branchWhere, type BranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AuthzService } from '../authz/authz.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { effectivePrice, tillPrices, type Price } from '../sales/list-prices.js';
import { offersFrom } from '../sales/offers.js';
import { GiftCardService } from '../restaurant/gift-card.service.js';
import { SettlementService } from '../restaurant/settlement.service.js';
import { eInvoicingState } from '../e-invoicing/queue.js';
import { checkMoneyAccount } from './pos-settings.controller.js';
import { parsePublicKey, PosService } from './pos.service.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { loginName } from '../auth/staff.js';
import { allInteractions, ingredients } from '../pharmacy/interactions.js';
import { balanceByPhone, loyaltyOf } from './loyalty.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const DeviceBody = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z_-]{1,12}$/),
  name: z.string().trim().min(1).max(100),
  warehouseId: z.string().uuid(),
  cashAccountId: z.string().uuid(),
  customerId: z.string().uuid(),
  publicKey: z.string().max(200),
});
const BlockBody = z.strictObject({ size: z.number().int().min(1).max(1000).default(500) });
const CashBody = z.strictObject({ cash: money });
const CashMoveBody = z.strictObject({
  requestId: z.string().uuid(),
  kind: z.enum(['in', 'out']),
  amount: money,
  accountId: z.string().uuid(),
  note: z.string().trim().min(1).max(200),
});
/** Postgres cannot store NUL, and no device sends it: JSON escapes it. */
const SignedText = z.string().regex(/^[^\0]*$/);
const SyncBody = z.strictObject({
  sales: z
    .array(z.strictObject({ payload: SignedText.max(100_000), signature: SignedText.max(200) }))
    .min(1)
    .max(100),
});
const SalesQuery = z.strictObject({
  status: z.enum(['pending', 'posted', 'failed', 'review']).optional(),
  kind: z.enum(['sale', 'return']).optional(),
  shiftId: z.string().uuid().optional(),
  /** Posted, flagged and not yet looked at by a manager. */
  flagged: z.enum(['1']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** As printed on the receipt: device code, dash, number. */
const ReturnableQuery = z.strictObject({
  number: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z_-]{1,12}-\d{1,9}$/),
});

const CatalogQuery = z.strictObject({ deviceId: z.string().uuid().optional() });

const LimitQuery = SalesQuery.pick({ limit: true });

/**
 * The accounts a branch user may set against a drawer: the money accounts a receipt may use
 * (receipt.service.ts) and, for a small expense, the expense accounts.
 */
export async function ownDrawerAccounts(tx: TenantTx, scope: BranchScope): Promise<string[]> {
  const money = await receivingAccounts(tx, scope);
  const spent = await tx.account.findMany({ where: { type: 'expense' }, select: { id: true } });
  return [...money, ...spent].map((a) => a.id);
}

/**
 * The cash accounts a branch user may give a device: the main cash account (1101), which branches
 * share, or a cash box of their own. Not a bank account, not one a payment method uses, and not
 * one that a branch outside the scope has received into or paid from.
 */
async function drawerAccounts(tx: TenantTx, scope: BranchScope, id?: string) {
  const found = await receivingAccounts(tx, scope, id);
  if (scope.kind === 'company') return found;
  const outside = Prisma.sql`branch_id <> ALL (${[...scope.ids]}::uuid[])`;
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT a.id FROM accounts a
     WHERE a.code = '1101' OR (
           a.code NOT LIKE '1102%'
       AND NOT EXISTS (SELECT 1 FROM pos_payment_methods m WHERE m.account_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM sales_receipts r WHERE r.account_id = a.id AND r.${outside})
       AND NOT EXISTS (SELECT 1 FROM supplier_payments p WHERE p.account_id = a.id AND p.${outside}))`);
  const own = new Set(rows.map((r) => r.id));
  return found.filter((a) => own.has(a.id));
}

/** The lines of a refused sale that name an item. Nothing in it is trusted. */
/** The fields of a signed sale that not everyone who reviews refused sales may see. */
function without(payload: string, hidden: string[]): string {
  if (!hidden.length) return payload;
  try {
    const sale = JSON.parse(payload) as Record<string, unknown>;
    if (hidden.every((k) => sale[k] === undefined)) return payload;
    return JSON.stringify(
      Object.fromEntries(Object.entries(sale).filter(([k]) => !hidden.includes(k))),
    );
  } catch {
    return '';
  }
}

function refusedItems(payload: string): { itemId: string; qty: string }[] {
  const line = z.object({ itemId: z.string().uuid(), qty: z.string().max(20) });
  try {
    const lines = (JSON.parse(payload) as { lines?: unknown } | null)?.lines;
    return (Array.isArray(lines) ? lines.slice(0, 200) : []).flatMap((l) => {
      const read = line.safeParse(l);
      return read.success ? [read.data] : [];
    });
  } catch {
    return [];
  }
}

const drugOf = (
  d: {
    ingredient: string;
    ingredientKey: string;
    strength: string | null;
    form: string | null;
    prescription: boolean;
    controlled: boolean;
  },
  packs: { unit: string; factor: number }[] = [],
  scanUnit: string | null = null,
) => ({
  ...(packs.length ? { packs } : {}),
  ...(packs.some((p) => p.unit === scanUnit)
    ? { scanQty: packs.find((p) => p.unit === scanUnit)!.factor }
    : {}),
  ingredient: d.ingredient,
  key: d.ingredientKey,
  parts: ingredients(d.ingredient),
  strength: d.strength,
  form: d.form,
  prescription: d.prescription,
  controlled: d.controlled,
});

@Controller('pos')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('pos')
export class PosController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pos: PosService,
    private readonly restaurant: SettlementService,
    private readonly giftCards: GiftCardService,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(this.ctx(req), fn);
  }

  private async device(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM pos_devices WHERE id = ${id}::uuid FOR UPDATE`;
    const d = await tx.posDevice.findUnique({ where: { id } });
    if (!d) throw new NotFoundException({ code: 'DEVICE_NOT_FOUND' });
    if (!d.isActive) throw new ConflictException({ code: 'DEVICE_REVOKED' });
    return d;
  }

  /** For managing devices, and for naming them beside their sales. The public key stays out. */
  @Get('devices')
  @RequireAnyPermission('pos.devices.manage', 'pos.sales.view')
  @BranchScoped()
  devices(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.posDevice.findMany({
        where: branchWhere(scope),
        select: {
          id: true,
          code: true,
          name: true,
          warehouseId: true,
          isActive: true,
          createdAt: true,
          revokedAt: true,
        },
        orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
      });
      const warehouses = await tx.warehouse.findMany({
        where: { id: { in: rows.map((d) => d.warehouseId) } },
        select: { id: true, nameAr: true },
      });
      const names = new Map(warehouses.map((w) => [w.id, w.nameAr]));
      return rows.map(({ warehouseId, ...d }) => ({
        ...d,
        warehouse: names.get(warehouseId) ?? null,
      }));
    });
  }

  /** The accounts a device may take cash into, for who has no accounts screen. */
  @Get('devices/options')
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => ({
      accounts: await drawerAccounts(tx, scope),
    }));
  }

  @Post('devices')
  @HttpCode(201)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  register(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DeviceBody)) body: z.infer<typeof DeviceBody>,
  ) {
    parsePublicKey(body.publicKey);
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      await requireWarehouse(tx, scope, body.warehouseId);
      if (
        scope.kind === 'branches' &&
        !(await drawerAccounts(tx, scope, body.cashAccountId)).length
      ) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      const wh = await tx.warehouse.findUnique({
        where: { id: body.warehouseId },
        select: { branchId: true, isActive: true },
      });
      if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
      await checkMoneyAccount(tx, body.cashAccountId);
      const customer = await tx.customer.findUnique({ where: { id: body.customerId } });
      // The walk-in customer: a credit limit would block cash sales.
      if (!customer?.isActive || customer.creditLimit) {
        throw new BadRequestException({ code: 'CUSTOMER_INVALID' });
      }
      if (await tx.posDevice.findFirst({ where: { code: body.code }, select: { id: true } })) {
        throw new ConflictException({ code: 'DEVICE_CODE_TAKEN' });
      }
      const d = await tx.posDevice.create({
        data: { ...body, branchId: wh.branchId, tenantId: req.auth!.tenantId! },
        select: { id: true },
      });
      await this.pos.audit(tx, this.ctx(req), 'device_register', d.id, { code: body.code });
      return d;
    });
  }

  @Post('devices/:id/revoke')
  @HttpCode(200)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  revoke(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'pos_devices', id, 'DEVICE_NOT_FOUND');
      await this.device(tx, id);
      await tx.posDevice.update({
        where: { id },
        data: { isActive: false, revokedAt: new Date() },
        select: { id: true },
      });
      await this.pos.audit(tx, this.ctx(req), 'device_revoke', id, {});
      return { id };
    });
  }

  /**
   * What a device keeps locally to sell offline. `unitPrice` is before tax; `priceWithTax` is
   * there when the shelf price was typed with the tax inside.
   */
  @Get('catalog')
  @RequirePermission('pos.sales.create')
  catalog(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(CatalogQuery)) q: z.infer<typeof CatalogQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      // A till that names itself can ask for a batch or a serial. One that does not is an older
      // version still open in a browser: it would sell tracked items without saying which.
      const device = q.deviceId ? await this.device(tx, q.deviceId) : null;
      const lots = device ? await this.pos.sellableLots(tx, device.warehouseId) : null;
      // The till sells at the price list of its cash customer, when that customer has one.
      const listed = device ? await tillPrices(tx, device.customerId) : new Map<string, Price>();
      const items = await tx.item.findMany({
        where: {
          isActive: true,
          ...(lots ? {} : { tracking: 'none' }),
          salePrice: { not: null },
          saleTaxCode: { is: { isActive: true } },
        },
        select: {
          id: true,
          sku: true,
          barcode: true,
          nameAr: true,
          nameEn: true,
          baseUnit: true,
          tracking: true,
          salePrice: true,
          salePriceGross: true,
          saleTaxCode: { select: { id: true, rate: true } },
          categoryId: true,
          size: true,
          color: true,
          style: { select: { id: true, nameAr: true, nameEn: true, sizes: true, colors: true } },
        },
        orderBy: { sku: 'asc' },
      });
      // A restaurant's printed bill uses the plain price, as it does with price lists.
      const offers =
        (await tx.restaurantMenuItem.count()) > 0
          ? new Map<string, never[]>()
          : await offersFrom(tx, await this.pos.companyDay(tx, this.ctx(req), new Date()));
      const categories = new Map(
        (await tx.itemCategory.findMany({ select: { id: true, nameAr: true, nameEn: true } })).map(
          (c) => [c.id, c],
        ),
      );
      const drugs = new Map((await tx.drugInfo.findMany()).map((d) => [d.itemId, d]));
      // A medicine's whole packs, such as a box of strips: the till still sells base units.
      const packs = new Map<string, { unit: string; factor: number }[]>();
      if (drugs.size) {
        for (const u of await tx.itemUnit.findMany({
          where: { itemId: { in: [...drugs.keys()] } },
          orderBy: { factor: 'asc' },
        })) {
          const factor = Number(u.factor.toFixed());
          if (!Number.isInteger(factor) || factor < 2) continue;
          packs.set(u.itemId, [...(packs.get(u.itemId) ?? []), { unit: u.unit, factor }]);
        }
      }
      const further = new Map<string, string[]>();
      for (const b of await tx.itemBarcode.findMany({ orderBy: { code: 'asc' } })) {
        further.set(b.itemId, [...(further.get(b.itemId) ?? []), b.code]);
      }
      // Added fields only: a till that does not know them ignores them (POS_OFFLINE.md).
      return items.map((row) => {
        const { salePrice, salePriceGross, saleTaxCode, categoryId, style, size, color, ...item } =
          row;
        const price = effectivePrice(listed.get(item.id), { salePrice, salePriceGross })!;
        return {
          ...item,
          category: categories.get(categoryId ?? '') ?? null,
          ...(style ? { style, size, color } : {}),
          ...(lots && item.tracking !== 'none' ? { lots: lots.get(item.id) ?? [] } : {}),
          unitPrice: price.unitPrice,
          ...(price.gross ? { priceWithTax: price.gross } : {}),
          taxCodeId: saleTaxCode!.id,
          taxRate: saleTaxCode!.rate.toFixed(),
          offers: offers.get(item.id) ?? [],
          ...(drugs.has(item.id)
            ? {
                drug: drugOf(drugs.get(item.id)!, packs.get(item.id), drugs.get(item.id)!.scanUnit),
              }
            : {}),
          ...(further.has(item.id) ? { barcodes: further.get(item.id) } : {}),
        };
      });
    });
  }

  /** Where the chain stands, so a device that lost its storage can carry on. */
  @Get('devices/:id/state')
  @RequirePermission('pos.sales.create')
  state(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await this.device(tx, id);
      const last = await tx.posSale.findFirst({
        where: { deviceId: id },
        orderBy: { seq: 'desc' },
      });
      const block = await tx.posNumberBlock.findFirst({
        where: { deviceId: id },
        orderBy: { rangeStart: 'desc' },
      });
      const shift = await tx.posShift.findFirst({
        where: { deviceId: id, closedAt: null },
        select: { id: true },
      });
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { vatNumber: true, countryCode: true, logo: true, legalName: true },
      });
      const paymentMethods = await tx.posPaymentMethod.findMany({
        where: { isActive: true },
        select: { id: true, name: true, isGiftCard: true },
        orderBy: { createdAt: 'asc' },
      });
      const settings = await tx.posSettings.findUnique({
        where: { tenantId: req.auth!.tenantId! },
        select: { scalePrefix: true },
      });
      const loyalty = await loyaltyOf(tx, req.auth!.tenantId!);
      return {
        // For the receipts: a cashier may not read the company settings.
        vatNumber: tenant.vatNumber,
        logo: tenant.logo,
        legalName: tenant.legalName,
        // The first-phase code. A company that is live on e-invoicing needs the stamped one,
        // which the till cannot make.
        taxQr:
          tenant.countryCode === 'SA' &&
          !!tenant.vatNumber &&
          (await eInvoicingState(tx, req.auth!.tenantId!, 'SA')) !== 'on',
        lastSeq: last?.seq ?? 0,
        lastHash: last?.hash ?? '',
        reservedTo: block?.rangeEnd ?? 0,
        openShiftId: shift?.id ?? null,
        // A till signs no return until it has seen this: an older server would refuse the
        // unknown document and break the chain.
        acceptsReturns: true,
        // The same goes for payments: a till that never saw this list takes cash only.
        // The flag is only there when true: a till built before cards reads the rest as it did.
        paymentMethods: paymentMethods.map(({ isGiftCard, ...m }) =>
          isGiftCard ? { ...m, isGiftCard } : m,
        ),
        // And for restaurant orders: a sale names one only once this was true.
        restaurantOrders: req.access!.modules.has('restaurant'),
        // Labels starting with this carry an item and its weight (lib/pos/cart.ts on the till).
        ...(settings?.scalePrefix ? { scalePrefix: settings.scalePrefix } : {}),
        // A till names a member on a sale only once it has seen this.
        ...(loyalty ? { loyalty } : {}),
        // A till sends prescription data only once it has seen this.
        ...(req.access!.modules.has('pharmacy')
          ? { pharmacyRx: true, interactions: await allInteractions(tx) }
          : {}),
      };
    });
  }

  /** A member's points, for the till to offer them. */
  /** What a gift card or prepaid balance holds, before it pays at this till. */
  @Get('devices/:id/gift-card')
  @RequirePermission('pos.sales.create')
  giftCard(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('code') code: string,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.device(tx, id);
      const card =
        req.access!.modules.has('restaurant') && typeof code === 'string' && code.length <= 40
          ? await this.giftCards.find(tx, code)
          : null;
      if (!card) throw new NotFoundException({ code: 'CARD_NOT_FOUND' });
      return { balance: await this.giftCards.balance(tx, card.id) };
    });
  }

  @Get('devices/:id/loyalty')
  @RequirePermission('pos.sales.create')
  loyaltyBalance(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('phone') phone: string,
  ) {
    if (!/^\d{7,15}$/.test(phone ?? '')) throw new BadRequestException({ code: 'PHONE_INVALID' });
    return this.inTenant(req, async (tx) => {
      await this.device(tx, id);
      return { points: await balanceByPhone(tx, phone) };
    });
  }

  /** The branch's restaurant orders that have something to pay. */
  @Get('devices/:id/orders')
  @RequirePermission('pos.sales.create')
  restaurantOrders(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    if (!req.access!.modules.has('restaurant')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'restaurant' });
    }
    return this.inTenant(req, async (tx) => {
      const device = await this.device(tx, id);
      return this.restaurant.tillOrders(tx, device.branchId);
    });
  }

  /** The sale a customer brings back, with what is left of it to return. */
  @Get('devices/:id/returnable')
  @RequirePermission('pos.sales.create')
  returnable(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(ReturnableQuery)) q: z.infer<typeof ReturnableQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.device(tx, id);
      return this.pos.returnable(tx, id, q.number);
    });
  }

  @Post('devices/:id/blocks')
  @HttpCode(201)
  @RequirePermission('pos.sales.create')
  reserve(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BlockBody)) body: z.infer<typeof BlockBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.device(tx, id);
      const last = await tx.posNumberBlock.findFirst({
        where: { deviceId: id },
        orderBy: { rangeStart: 'desc' },
      });
      const rangeStart = (last?.rangeEnd ?? 0) + 1;
      const rangeEnd = rangeStart + body.size - 1;
      await tx.posNumberBlock.create({
        data: { tenantId: req.auth!.tenantId!, deviceId: id, rangeStart, rangeEnd },
      });
      return { rangeStart, rangeEnd };
    });
  }

  @Post('devices/:id/shifts')
  @HttpCode(201)
  @RequirePermission('pos.sales.create')
  open(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CashBody)) body: z.infer<typeof CashBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.device(tx, id);
      if (await tx.posShift.findFirst({ where: { deviceId: id, closedAt: null } })) {
        throw new ConflictException({ code: 'SHIFT_ALREADY_OPEN' });
      }
      return tx.posShift.create({
        data: {
          tenantId: req.auth!.tenantId!,
          deviceId: id,
          openedBy: req.auth!.userId,
          openingCash: body.cash,
          previousCounted: (
            await tx.posShift.findFirst({
              where: { deviceId: id, closedAt: { not: null } },
              orderBy: { closedAt: 'desc' },
              select: { countedCash: true },
            })
          )?.countedCash,
        },
        select: { id: true },
      });
    });
  }

  /**
   * The device syncs first; expected cash counts the cash of every sale and return received,
   * posted or not. Closing again (the first answer got lost) gives the result on record.
   */
  @Post('shifts/:id/close')
  @HttpCode(200)
  @RequirePermission('pos.sales.create')
  async close(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CashBody)) body: z.infer<typeof CashBody>,
  ) {
    return this.closeShift(req, id, body.cash);
  }

  /** A revoked device can no longer close its drawer: a manager counts it and closes it. */
  @Post('shifts/:id/close-revoked')
  @HttpCode(200)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  async closeRevoked(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CashBody)) body: z.infer<typeof CashBody>,
  ) {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'pos_shifts', id, 'SHIFT_NOT_FOUND', false);
      const shift = await tx.posShift.findUnique({ where: { id }, select: { deviceId: true } });
      if (!shift) throw new NotFoundException({ code: 'SHIFT_NOT_FOUND' });
      const device = await tx.posDevice.findUniqueOrThrow({ where: { id: shift.deviceId } });
      if (device.isActive) throw new ConflictException({ code: 'DEVICE_ACTIVE' });
    });
    return this.closeShift(req, id, body.cash);
  }

  private async closeShift(req: AuthzRequest, id: string, counted: string) {
    const body = { cash: counted };
    const { closedNow, ...result } = await this.inTenant(req, async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM pos_shifts WHERE id = ${id}::uuid FOR UPDATE`;
      const shift = await tx.posShift.findUnique({ where: { id } });
      if (!shift) throw new NotFoundException({ code: 'SHIFT_NOT_FOUND' });
      if (shift.closedAt) {
        const [was, counted] = [shift.expectedCash!.toFixed(), shift.countedCash!.toFixed()];
        return { expected: was, counted, difference: sub(counted, was), closedNow: false };
      }
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true },
      });
      if (compare(body.cash, roundToCurrency(body.cash, tenant.baseCurrency)) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
      const sums = await tx.posSale.groupBy({
        by: ['kind'],
        where: { shiftId: id },
        _sum: { total: true, nonCash: true },
      });
      const cash = (kind: string) => {
        const sum = sums.find((s) => s.kind === kind)?._sum;
        return sub(sum?.total?.toFixed() ?? '0', sum?.nonCash?.toFixed() ?? '0');
      };
      const moves = await tx.posCashMove.findMany({
        where: { shiftId: id },
        select: { kind: true, amount: true },
      });
      const moved = (kind: string) =>
        add('0', ...moves.filter((m) => m.kind === kind).map((m) => m.amount.toFixed()));
      const expected = sub(
        add(shift.openingCash.toFixed(), cash('sale'), moved('in')),
        add(cash('return'), moved('out')),
      );
      await tx.posShift.update({
        where: { id },
        data: {
          closedAt: new Date(),
          closedBy: req.auth!.userId,
          countedCash: body.cash,
          expectedCash: expected,
        },
        select: { id: true },
      });
      const result = { expected, counted: body.cash, difference: sub(body.cash, expected) };
      await this.pos.audit(tx, this.ctx(req), 'shift_close', shift.deviceId, result);
      return { ...result, closedNow: true };
    });
    if (closedNow && !isZero(result.difference)) {
      // The shift is closed whatever happens here; a manager can post the difference later.
      await this.pos.postDifference(this.ctx(req), id).catch(captureException);
    }
    return result;
  }

  /** Drawers in use now, with the cash moved in or out of each, and where it may go. */
  @Get('shifts/open')
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  openShifts(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = await deviceIds(tx, scope);
      const reach = scope.kind === 'company' ? null : await ownDrawerAccounts(tx, scope);
      const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true },
      });
      const rows = await tx.posShift.findMany({
        where: { closedAt: null, deviceId: { in: own } },
        include: { moves: { orderBy: { createdAt: 'asc' } } },
        orderBy: { openedAt: 'desc' },
      });
      const devices = await tx.posDevice.findMany({
        where: { id: { in: rows.map((r) => r.deviceId) } },
        select: { id: true, code: true, name: true, cashAccountId: true, isActive: true },
      });
      const accounts = await tx.account.findMany({
        where: {
          ...(reach ? { id: { in: reach } } : {}),
          isActive: true,
          isPostable: true,
          controlKind: null,
          type: { in: ['asset', 'expense'] },
          OR: [{ currency: null }, { currency: baseCurrency }],
        },
        select: { id: true, code: true, nameAr: true, type: true },
        orderBy: { code: 'asc' },
      });
      return {
        accounts,
        shifts: rows.map((r) => {
          const d = devices.find((x) => x.id === r.deviceId)!;
          return {
            id: r.id,
            device: `${d.code} ${d.name}`,
            cashAccountId: d.cashAccountId,
            openedAt: r.openedAt,
            openingCash: r.openingCash.toFixed(),
            previousCounted: r.previousCounted?.toFixed() ?? null,
            revoked: !d.isActive,
            moves: r.moves.map((m) => ({
              id: m.id,
              kind: m.kind,
              amount: m.amount.toFixed(),
              accountId: m.accountId,
              note: m.note,
              createdAt: m.createdAt,
            })),
          };
        }),
      };
    });
  }

  @Post('shifts/:id/cash-moves')
  @HttpCode(201)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  moveCash(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CashMoveBody)) body: z.infer<typeof CashMoveBody>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, scope, 'pos_shifts', id, 'SHIFT_NOT_FOUND');
      if (
        scope.kind === 'branches' &&
        !(await ownDrawerAccounts(tx, scope)).includes(body.accountId)
      ) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      return this.pos.moveCash(tx, this.ctx(req), id, body);
    });
  }

  /** Booked only when a person confirms what «اليوم» showed them. */
  @Post('shifts/:id/float')
  @HttpCode(201)
  @RequirePermission('accounting.journal.post')
  bookFloat(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CashBody)) body: z.infer<typeof CashBody>,
  ) {
    if (!req.access!.modules.has('accounting')) {
      throw new ConflictException({ code: 'FLOAT_CHANGED' });
    }
    return this.inTenant(req, (tx) => this.pos.bookFloat(tx, this.ctx(req), id, body.cash));
  }

  /** Closed shifts, for whoever reviews the drawers. */
  @Get('shifts')
  @RequirePermission('pos.sales.view')
  @BranchScoped()
  shifts(@Req() req: AuthzRequest, @Query(new ZodPipe(LimitQuery)) q: z.infer<typeof LimitQuery>) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.posShift.findMany({
        where: { closedAt: { not: null }, deviceId: { in: await deviceIds(tx, scope) } },
        orderBy: { closedAt: 'desc' },
        take: q.limit,
      });
      const sums = await tx.posSale.groupBy({
        by: ['shiftId', 'kind'],
        where: { shiftId: { in: rows.map((r) => r.id) } },
        _sum: { nonCash: true },
      });
      const other = (id: string, kind: string) =>
        sums.find((s) => s.shiftId === id && s.kind === kind)?._sum.nonCash?.toFixed() ?? '0';
      return rows.map((r) => ({
        id: r.id,
        deviceId: r.deviceId,
        openedAt: r.openedAt,
        closedAt: r.closedAt,
        openingCash: r.openingCash.toFixed(),
        /** What the drawer held when it was last closed: the float should match it. */
        previousCounted: r.previousCounted?.toFixed() ?? null,
        expected: r.expectedCash!.toFixed(),
        counted: r.countedCash!.toFixed(),
        difference: sub(r.countedCash!.toFixed(), r.expectedCash!.toFixed()),
        /** Taken by card or transfer, less what went back the same way. */
        nonCash: sub(other(r.id, 'sale'), other(r.id, 'return')),
        differencePosted: r.differenceEntryId !== null,
        differenceError: r.differenceError,
      }));
    });
  }

  @Post('shifts/:id/post-difference')
  @HttpCode(200)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  async postDifference(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    // A shift never moves to another device, so this check need not share its transaction.
    await this.inTenant(req, (tx) =>
      requireOwn(tx, branchScope(req), 'pos_shifts', id, 'SHIFT_NOT_FOUND', false),
    );
    return this.pos.postDifference(this.ctx(req), id);
  }

  @Post('devices/:id/unsent')
  @HttpCode(200)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  async unsent(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SyncBody)) body: z.infer<typeof SyncBody>,
  ) {
    await this.inTenant(req, (tx) =>
      requireOwn(tx, branchScope(req), 'pos_devices', id, 'DEVICE_NOT_FOUND', false),
    );
    return this.pos.keepUnsent(this.ctx(req), id, body.sales);
  }

  @Post('devices/:id/sync')
  @HttpCode(200)
  @RequirePermission('pos.sales.create')
  async sync(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SyncBody)) body: z.infer<typeof SyncBody>,
  ) {
    return { results: await this.pos.sync(this.ctx(req), id, body.sales) };
  }

  @Get('sales')
  @RequirePermission('pos.sales.view')
  @BranchScoped()
  async sales(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SalesQuery)) q: z.infer<typeof SalesQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = await deviceIds(tx, scope);
      const rows = await tx.posSale.findMany({
        where: {
          deviceId: { in: own },
          ...(q.status ? { status: q.status } : {}),
          ...(q.kind ? { kind: q.kind } : {}),
          ...(q.shiftId ? { shiftId: q.shiftId } : {}),
          ...(q.flagged ? { status: 'posted', approvedAt: null, flags: { isEmpty: false } } : {}),
        },
        select: {
          id: true,
          deviceId: true,
          shiftId: true,
          seq: true,
          soldAt: true,
          total: true,
          nonCash: true,
          status: true,
          errorCode: true,
          invoiceId: true,
          kind: true,
          originalSaleId: true,
          creditNoteId: true,
          late: true,
          flags: true,
          approvedAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: q.limit,
      });
      const originals = await tx.posSale.findMany({
        where: { id: { in: rows.flatMap((r) => r.originalSaleId ?? []) }, deviceId: { in: own } },
        select: { id: true, deviceId: true, seq: true },
      });
      const byId = new Map(originals.map(({ id, ...o }) => [id, o]));
      return rows.map(({ originalSaleId, ...r }) => ({
        ...r,
        total: r.total.toFixed(),
        nonCash: r.nonCash.toFixed(),
        original: byId.get(originalSaleId ?? '') ?? null,
      }));
    });
  }

  /** Sales that were not accepted, exactly as sent: money was taken, so someone must look. */
  @Get('refused-sales')
  @RequirePermission('pos.sales.view')
  @BranchScoped()
  refused(@Req() req: AuthzRequest, @Query(new ZodPipe(LimitQuery)) q: z.infer<typeof LimitQuery>) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.posRefusedSale.findMany({
        where: { deviceId: { in: await deviceIds(tx, scope) } },
        select: {
          id: true,
          deviceId: true,
          errorCode: true,
          payload: true,
          signature: true,
          createdAt: true,
          syncedBy: true,
        },
        orderBy: { createdAt: 'desc' },
        take: q.limit,
      });
      const lines = rows.map((r) => refusedItems(r.payload));
      const items = await tx.item.findMany({
        where: { id: { in: lines.flat().map((l) => l.itemId) } },
        select: { id: true, nameAr: true },
      });
      const users = await tx.user.findMany({
        where: { id: { in: rows.map((r) => r.syncedBy) } },
        select: { id: true, email: true },
      });
      const itemName = new Map(items.map((i) => [i.id, i.nameAr]));
      const userName = new Map(users.map((u) => [u.id, loginName(u.email)]));
      const hidden = [
        ...(AuthzService.allows(req.grants!, 'pharmacy.register.view') ? [] : ['rx']),
        ...(AuthzService.allows(req.grants!, 'pharmacy.patients.view') ? [] : ['patientPhone']),
      ];
      return rows.map(({ syncedBy, ...r }, n) => ({
        ...r,
        payload: without(r.payload, hidden),
        cashier: userName.get(syncedBy) ?? null,
        items: lines[n]!.map((l) => ({ name: itemName.get(l.itemId) ?? null, qty: l.qty })),
      }));
    });
  }

  @Post('sales/:id/approve')
  @HttpCode(200)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  approve(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'pos_sales', id, 'SALE_NOT_FOUND', false);
      return this.pos.approveFlagged(tx, this.ctx(req), id);
    });
  }

  /** Posts a failed sale, or one held for review because its device was revoked. */
  @Post('sales/:id/retry')
  @HttpCode(200)
  @RequirePermission('pos.devices.manage')
  @BranchScoped()
  async retry(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) =>
      requireOwn(tx, branchScope(req), 'pos_sales', id, 'SALE_NOT_FOUND', false),
    );
    return this.pos.process(this.ctx(req), id);
  }
}
