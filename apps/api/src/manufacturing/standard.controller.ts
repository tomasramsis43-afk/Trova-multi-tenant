import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { PrismaService } from '../database/prisma.service.js';
import { canSeeCosts, ctxOf, inTenant } from './common.js';
import { StandardCostService } from './standard.service.js';

/** Every figure here is a cost, so both routes also need the right to see costs. */
function seeing(req: AuthzRequest): void {
  if (!canSeeCosts(req)) {
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: 'manufacturing.costs.view',
    });
  }
}

@Controller('manufacturing/standard-costs')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('manufacturing')
export class StandardCostController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly standards: StandardCostService,
  ) {}

  @Get()
  @RequirePermission('manufacturing.recipes.view')
  list(@Req() req: AuthzRequest) {
    seeing(req);
    // Every recipe is rolled up: give it the long limit.
    return this.prisma.forContext(ctxOf(req), (tx) => this.standards.list(tx), { timeout: 60_000 });
  }

  @Post(':itemId')
  @HttpCode(201)
  @RequirePermission('manufacturing.recipes.manage')
  set(@Req() req: AuthzRequest, @Param('itemId', new ParseUUIDPipe()) itemId: string) {
    seeing(req);
    return inTenant(this.prisma, req, (tx) => this.standards.set(tx, ctxOf(req), itemId));
  }
}
