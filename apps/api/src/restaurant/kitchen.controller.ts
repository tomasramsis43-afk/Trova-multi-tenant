import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
  NotFoundException,
} from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { inTenant, uuid } from './common.js';
import { KitchenService } from './kitchen.service.js';

const KitchenQuery = z.strictObject({ branchId: uuid, stationId: uuid.optional() });
const MarkBody = z.strictObject({
  lineIds: z.array(uuid).min(1).max(200),
  status: z.enum(['sent', 'preparing', 'ready']),
});

@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class KitchenController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kitchen: KitchenService,
  ) {}

  @Get('kitchen')
  @RequirePermission('restaurant.kitchen.manage')
  @BranchScoped()
  tickets(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(KitchenQuery)) q: z.infer<typeof KitchenQuery>,
  ) {
    if (!inBranchScope(branchScope(req), q.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    return inTenant(this.prisma, req, (tx) => this.kitchen.tickets(tx, q.branchId, q.stationId));
  }

  @Post('kitchen/lines')
  @HttpCode(200)
  @RequirePermission('restaurant.kitchen.manage')
  @BranchScoped()
  mark(@Req() req: AuthzRequest, @Body(new ZodPipe(MarkBody)) body: z.infer<typeof MarkBody>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.kitchen.mark(tx, scope, body.lineIds, body.status),
    );
  }
}
