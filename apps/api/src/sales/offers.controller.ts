import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TenantTx } from '@trova/db';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchShared } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const qty = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,4})?$/)
  .refine((v) => Number(v) > 0);
const percent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,3})?$/)
  .refine((v) => Number(v) > 0 && Number(v) <= 100);
const common = {
  itemId: z.uuid(),
  name: z.string().trim().min(1).max(100),
  minQty: qty,
  startsOn: z.iso.date(),
  endsOn: z.iso.date().optional(),
};
const OfferBody = z
  .discriminatedUnion('kind', [
    z.strictObject({ ...common, kind: z.literal('percent'), percent }),
    z.strictObject({ ...common, kind: z.literal('bonus'), freeQty: qty }),
  ])
  .refine((o) => !o.endsOn || o.endsOn >= o.startsOn);
const OfferPatch = z.strictObject({ isActive: z.boolean() });

/** Offers on items. They are priced by the shared `offerDiscount`, wherever a line is made. */
@Controller('sales/offers')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class OffersController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private audit(tx: TenantTx, req: AuthzRequest, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: req.auth!.tenantId!,
      actorId: req.auth!.userId,
      action,
      entity: 'sales_offer',
      entityId,
      after,
    });
  }

  @Get()
  @RequirePermission('sales.invoices.view')
  @BranchShared()
  async list(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const rows = await tx.salesOffer.findMany({
        include: { item: { select: { sku: true, nameAr: true } } },
        // The working ones are all here; old stopped ones fall off the end.
        orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: 2000,
      });
      return rows.map((r) => ({
        id: r.id,
        itemId: r.itemId,
        sku: r.item.sku,
        itemName: r.item.nameAr,
        name: r.name,
        kind: r.kind,
        minQty: r.minQty.toFixed(),
        percent: r.percent?.toFixed() ?? null,
        freeQty: r.freeQty?.toFixed() ?? null,
        startsOn: r.startsOn.toISOString().slice(0, 10),
        endsOn: r.endsOn?.toISOString().slice(0, 10) ?? null,
        isActive: r.isActive,
      }));
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('sales.settings.manage')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OfferBody)) body: z.infer<typeof OfferBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      const item = await tx.item.findUnique({ where: { id: body.itemId }, select: { id: true } });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      const id = randomUUID();
      await tx.salesOffer.create({
        data: {
          ...body,
          id,
          tenantId: req.auth!.tenantId!,
          startsOn: new Date(body.startsOn),
          endsOn: body.endsOn ? new Date(body.endsOn) : null,
        },
      });
      await this.audit(tx, req, 'sales.offer.create', id, body);
      return { id };
    });
  }

  /** An offer is stopped or started again, never edited: what was sold under it stays readable. */
  @Patch(':id')
  @RequirePermission('sales.settings.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(OfferPatch)) body: z.infer<typeof OfferPatch>,
  ) {
    return this.inTenant(req, async (tx) => {
      const { count } = await tx.salesOffer.updateMany({
        where: { id, isActive: !body.isActive },
        data: { isActive: body.isActive, stoppedAt: body.isActive ? null : new Date() },
      });
      if (!count) throw new NotFoundException({ code: 'OFFER_NOT_FOUND' });
      await this.audit(tx, req, 'sales.offer.update', id, body);
      return { id };
    });
  }
}
