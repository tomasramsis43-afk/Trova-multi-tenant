import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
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
import { ctxOf, inTenant, uuid } from './common.js';
import { MfgSettingsService } from './settings.service.js';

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
