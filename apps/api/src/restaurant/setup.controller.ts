import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, isDuplicate, needAny, text, uuid } from './common.js';
import { SetupService, type NamedList } from './setup.service.js';

const NameBody = z.strictObject({ name: text(60) });
const OrderBody = z.strictObject({ ids: z.array(uuid).min(1).max(200) });
const AreaBody = z.strictObject({ branchId: uuid, name: text(60) });
const seats = z.number().int().min(1).max(99);
const TableBody = z.strictObject({ areaId: uuid, name: text(30), seats });
const TablePatch = z
  .strictObject({ name: text(30), seats, isActive: z.boolean(), areaId: uuid })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class SetupController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly setup: SetupService,
  ) {}

  private async write<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    try {
      return await inTenant(this.prisma, req, fn);
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'NAME_TAKEN' });
      throw err;
    }
  }

  /** Open to the kitchen screen too, which may not read the company's branches. */
  @Get('branches')
  branches(@Req() req: AuthzRequest) {
    needAny(req, 'restaurant.orders.view', 'restaurant.kitchen.manage');
    return inTenant(this.prisma, req, async (tx) => {
      const rows = await tx.branch.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((b) => ({ id: b.id, name: b.nameAr }));
    });
  }

  // ---------- areas ----------

  @Post('areas')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  addArea(@Req() req: AuthzRequest, @Body(new ZodPipe(AreaBody)) b: z.infer<typeof AreaBody>) {
    return this.write(req, (tx) => this.setup.addArea(tx, ctxOf(req), b.branchId, b.name));
  }

  @Put('areas/order')
  @RequirePermission('restaurant.settings.manage')
  async orderAreas(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    await this.write(req, (tx) => this.setup.orderAreas(tx, ctxOf(req), body.ids));
    return body;
  }

  @Patch('areas/:id')
  @RequirePermission('restaurant.settings.manage')
  async renameArea(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(NameBody)) body: z.infer<typeof NameBody>,
  ) {
    await this.write(req, (tx) => this.setup.renameArea(tx, ctxOf(req), id, body.name));
    return { id };
  }

  @Delete('areas/:id')
  @HttpCode(204)
  @RequirePermission('restaurant.settings.manage')
  async removeArea(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.write(req, (tx) => this.setup.removeArea(tx, ctxOf(req), id));
  }

  // ---------- tables ----------

  @Post('tables')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  addTable(@Req() req: AuthzRequest, @Body(new ZodPipe(TableBody)) b: z.infer<typeof TableBody>) {
    return this.write(req, (tx) => this.setup.addTable(tx, ctxOf(req), b));
  }

  @Patch('tables/:id')
  @RequirePermission('restaurant.settings.manage')
  async updateTable(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TablePatch)) body: z.infer<typeof TablePatch>,
  ) {
    await this.write(req, (tx) => this.setup.updateTable(tx, ctxOf(req), id, body));
    return { id };
  }

  @Delete('tables/:id')
  @HttpCode(204)
  @RequirePermission('restaurant.settings.manage')
  async removeTable(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.write(req, (tx) => this.setup.removeTable(tx, ctxOf(req), id));
  }

  // ---------- kitchen stations ----------

  @Get('stations')
  stations(@Req() req: AuthzRequest) {
    needAny(req, 'restaurant.orders.view', 'restaurant.kitchen.manage');
    return inTenant(this.prisma, req, (tx) => this.setup.all(tx, 'station'));
  }

  @Post('stations')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  addStation(@Req() req: AuthzRequest, @Body(new ZodPipe(NameBody)) b: z.infer<typeof NameBody>) {
    return this.add(req, 'station', b.name);
  }

  @Put('stations/order')
  @RequirePermission('restaurant.settings.manage')
  orderStations(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    return this.reorder(req, 'station', body);
  }

  @Patch('stations/:id')
  @RequirePermission('restaurant.settings.manage')
  renameStation(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(NameBody)) body: z.infer<typeof NameBody>,
  ) {
    return this.rename(req, 'station', id, body.name);
  }

  @Delete('stations/:id')
  @HttpCode(204)
  @RequirePermission('restaurant.settings.manage')
  removeStation(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.remove(req, 'station', id);
  }

  // ---------- menu sections ----------

  @Get('sections')
  @RequirePermission('restaurant.orders.view')
  sections(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.setup.all(tx, 'section'));
  }

  @Post('sections')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  addSection(@Req() req: AuthzRequest, @Body(new ZodPipe(NameBody)) b: z.infer<typeof NameBody>) {
    return this.add(req, 'section', b.name);
  }

  @Put('sections/order')
  @RequirePermission('restaurant.settings.manage')
  orderSections(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    return this.reorder(req, 'section', body);
  }

  @Patch('sections/:id')
  @RequirePermission('restaurant.settings.manage')
  renameSection(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(NameBody)) body: z.infer<typeof NameBody>,
  ) {
    return this.rename(req, 'section', id, body.name);
  }

  @Delete('sections/:id')
  @HttpCode(204)
  @RequirePermission('restaurant.settings.manage')
  removeSection(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.remove(req, 'section', id);
  }

  private add(req: AuthzRequest, kind: NamedList, name: string) {
    return this.write(req, (tx) => this.setup.add(tx, ctxOf(req), kind, name));
  }

  private async reorder(req: AuthzRequest, kind: NamedList, body: z.infer<typeof OrderBody>) {
    await this.write(req, (tx) => this.setup.reorder(tx, ctxOf(req), kind, body.ids));
    return body;
  }

  private async rename(req: AuthzRequest, kind: NamedList, id: string, name: string) {
    await this.write(req, (tx) => this.setup.rename(tx, ctxOf(req), kind, id, name));
    return { id };
  }

  private async remove(req: AuthzRequest, kind: NamedList, id: string): Promise<void> {
    await this.write(req, (tx) => this.setup.remove(tx, ctxOf(req), kind, id));
  }
}
