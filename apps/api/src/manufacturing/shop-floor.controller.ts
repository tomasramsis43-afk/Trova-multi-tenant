import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant } from './common.js';
import { ShopFloorService, type StepAction } from './shop-floor.service.js';

const Action = z.enum(['start', 'pause', 'done']);

@Controller('manufacturing/shop-floor')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('manufacturing')
export class ShopFloorController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly floor: ShopFloorService,
  ) {}

  @Get()
  @RequirePermission('manufacturing.shopfloor.use')
  list(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.floor.list(tx));
  }

  @Post('orders/:id/steps/:no/:action')
  @HttpCode(200)
  @RequirePermission('manufacturing.shopfloor.use')
  act(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('no', new ParseIntPipe()) no: number,
    @Param('action', new ZodPipe(Action)) action: StepAction,
  ) {
    return inTenant(this.prisma, req, (tx) => this.floor.act(tx, ctxOf(req), id, no, action));
  }
}
