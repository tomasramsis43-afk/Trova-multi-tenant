import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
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
import { ctxOf, inTenant, positive, quantity, text, uuid } from './common.js';
import { QualityService } from './quality.service.js';

const limit = z.string().regex(/^-?\d{1,10}(\.\d{1,4})?$/);
const PlanBody = z.strictObject({
  isActive: z.boolean().default(true),
  checks: z
    .array(
      z.strictObject({
        name: text(120),
        kind: z.enum(['pass', 'measure']),
        min: limit.optional(),
        max: limit.optional(),
        unit: text(20).optional(),
      }),
    )
    .min(1)
    .max(40),
});
const InspectBody = z.strictObject({
  stage: z.enum(['receipt', 'production']),
  receiptId: uuid.optional(),
  orderLineId: uuid.optional(),
  lotCode: text(60).optional(),
  orderId: uuid.optional(),
  inspectedQty: positive(quantity),
  acceptedQty: quantity,
  answers: z
    .array(
      z.strictObject({ name: text(120), passed: z.boolean().optional(), value: limit.optional() }),
    )
    .max(40),
  note: text(500).optional(),
});

enum StageParam {
  receipt = 'receipt',
  production = 'production',
}

@Controller('manufacturing/quality')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('manufacturing')
export class QualityController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quality: QualityService,
  ) {}

  @Get('items')
  @RequirePermission('manufacturing.quality.manage')
  items(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.quality.items(tx));
  }

  @Get('plans')
  @RequirePermission('manufacturing.quality.view')
  plans(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.quality.plans(tx));
  }

  @Put('plans/:itemId/:stage')
  @RequirePermission('manufacturing.quality.manage')
  savePlan(
    @Req() req: AuthzRequest,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Param('stage', new ParseEnumPipe(StageParam)) stage: StageParam,
    @Body(new ZodPipe(PlanBody)) b: z.infer<typeof PlanBody>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      this.quality.savePlan(tx, ctxOf(req), itemId, stage, b),
    );
  }

  @Get('waiting')
  @RequirePermission('manufacturing.quality.view')
  waiting(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.quality.waiting(tx));
  }

  @Get('inspections')
  @RequirePermission('manufacturing.quality.view')
  list(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.quality.list(tx));
  }

  @Post('inspections')
  @HttpCode(201)
  @RequirePermission('manufacturing.quality.manage')
  inspect(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InspectBody)) b: z.infer<typeof InspectBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.quality.inspect(tx, ctxOf(req), b));
  }
}
