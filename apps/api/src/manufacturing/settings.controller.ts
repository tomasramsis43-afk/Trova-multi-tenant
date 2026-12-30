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
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { isDuplicate } from '../restaurant/common.js';
import {
  audit,
  canSeeCosts,
  checkCostInput,
  ctxOf,
  inTenant,
  money,
  text,
  uuid,
} from './common.js';
import { MfgSettingsService } from './settings.service.js';

const CentreBody = z.strictObject({
  name: text(80),
  hourlyCost: money,
  isActive: z.boolean().default(true),
  // Left out, each of these stays as it is.
  dailyHours: z
    .string()
    .regex(/^\d{1,2}(\.\d{1,2})?$/)
    .refine((v) => Number(v) > 0 && Number(v) <= 24)
    .nullable()
    .optional(),
  workDays: z.array(z.int().min(0).max(6)).min(1).max(7).optional(),
  equipmentId: uuid.nullable().optional(),
});

const SettingsBody = z.strictObject({
  wipAccountId: uuid.nullable(),
  absorbedAccountId: uuid.nullable(),
  varianceAccountId: uuid.nullable(),
});

@Controller('manufacturing/settings')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('manufacturing')
export class MfgSettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: MfgSettingsService,
  ) {}

  @Get('work-centres')
  @RequirePermission('manufacturing.recipes.view')
  async centres(@Req() req: AuthzRequest) {
    const seen = canSeeCosts(req);
    const rows = await inTenant(this.prisma, req, (tx) =>
      tx.mfgWorkCentre.findMany({
        include: { equipment: { select: { name: true } } },
        orderBy: { name: 'asc' },
      }),
    );
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      isActive: c.isActive,
      hourlyCost: seen ? c.hourlyCost.toFixed() : null,
      dailyHours: c.dailyHours?.toFixed() ?? null,
      workDays: c.workDays,
      equipmentId: c.equipmentId,
      machine: c.equipment?.name ?? null,
    }));
  }

  /** The company's own machines a work centre can stand on; none without the maintenance app. */
  @Get('machines')
  @RequirePermission('manufacturing.settings.manage')
  machines(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) =>
      tx.maintEquipment.findMany({
        where: { isActive: true, customerId: null },
        select: { id: true, name: true, code: true },
        orderBy: { name: 'asc' },
        take: 500,
      }),
    );
  }

  @Post('work-centres')
  @HttpCode(201)
  @RequirePermission('manufacturing.settings.manage')
  addCentre(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CentreBody)) body: z.infer<typeof CentreBody>,
  ) {
    checkCostInput(req, body.hourlyCost);
    return this.saveCentre(req, body);
  }

  /** A new rate is for orders made from now on: each order keeps the rate it was made with. */
  @Put('work-centres/:id')
  @RequirePermission('manufacturing.settings.manage')
  updateCentre(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CentreBody)) body: z.infer<typeof CentreBody>,
  ) {
    checkCostInput(req, body.hourlyCost);
    return this.saveCentre(req, body, id);
  }

  private async saveCentre(req: AuthzRequest, body: z.infer<typeof CentreBody>, id?: string) {
    const { tenantId } = ctxOf(req);
    try {
      return await inTenant(this.prisma, req, async (tx) => {
        if (id && !(await tx.mfgWorkCentre.count({ where: { id } }))) {
          throw new NotFoundException({ code: 'WORK_CENTRE_NOT_FOUND' });
        }
        if (
          body.equipmentId &&
          !(await tx.maintEquipment.count({ where: { id: body.equipmentId, customerId: null } }))
        ) {
          throw new BadRequestException({ code: 'EQUIPMENT_NOT_FOUND' });
        }
        const row = id
          ? await tx.mfgWorkCentre.update({ where: { id }, data: body, select: { id: true } })
          : await tx.mfgWorkCentre.create({ data: { ...body, tenantId }, select: { id: true } });
        await audit(tx, ctxOf(req), 'work_centre.save', 'mfg_work_centre', row.id, body);
        return row;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'NAME_TAKEN' });
      throw err;
    }
  }

  @Get()
  @RequirePermission('manufacturing.orders.view')
  get(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.settings.get(tx, req.auth!.tenantId!));
  }

  @Put()
  @RequirePermission('manufacturing.settings.manage')
  async save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.settings.save(tx, ctxOf(req), body));
    return { saved: true, ...body };
  }

  @Post('suggested')
  @HttpCode(200)
  @RequirePermission('manufacturing.settings.manage')
  async suggested(@Req() req: AuthzRequest) {
    if (!AuthzService.allows(req.grants!, 'accounting.accounts.manage')) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'accounting.accounts.manage',
      });
    }
    try {
      return await inTenant(this.prisma, req, (tx) =>
        this.settings.createSuggested(tx, ctxOf(req)),
      );
    } catch (err) {
      // Two people pressing the button at once.
      if (isDuplicate(err)) throw new ConflictException({ code: 'ACCOUNT_CODE_TAKEN' });
      throw err;
    }
  }
}
