import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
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
import { isDuplicate } from '../restaurant/common.js';
import {
  canSeeCosts,
  checkCostInput,
  ctxOf,
  inTenant,
  money,
  positive,
  quantity,
  text,
  uuid,
} from './common.js';
import { RecipesService } from './recipes.service.js';

const lineQty = z.string().regex(/^\d{1,10}(\.\d{1,6})?$/);
const Fields = {
  outputQty: positive(quantity),
  labourCost: money.optional(),
  overheadCost: money.optional(),
  notes: text(1000).nullable().optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: uuid,
        qty: positive(lineQty),
        unit: text(20).nullable().optional(),
        wastePct: z
          .string()
          .regex(/^\d{1,2}(\.\d{1,2})?$/)
          .optional(),
      }),
    )
    .min(1)
    .max(200),
  steps: z
    .array(
      z.strictObject({
        name: text(100),
        workCentreId: uuid,
        minutes: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/),
      }),
    )
    .max(100)
    .optional(),
  byProducts: z
    .array(z.strictObject({ itemId: uuid, qty: positive(quantity), unitValue: money }))
    .max(50)
    .optional(),
};
const CreateBody = z.strictObject({ itemId: uuid, ...Fields });
const UpdateBody = z.strictObject({ ...Fields, isActive: z.boolean().optional() });
const ListQuery = z.strictObject({ q: text(100).optional() });

@Controller('manufacturing/recipes')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('manufacturing')
export class RecipesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recipes: RecipesService,
  ) {}

  @Get()
  @RequirePermission('manufacturing.recipes.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return inTenant(this.prisma, req, (tx) =>
      this.recipes.list(tx, req.auth!.tenantId!, canSeeCosts(req), q.q),
    );
  }

  @Get('candidates')
  @RequirePermission('manufacturing.recipes.manage')
  candidates(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.recipes.candidates(tx));
  }

  @Get(':id')
  @RequirePermission('manufacturing.recipes.view')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, (tx) =>
      this.recipes.get(tx, req.auth!.tenantId!, canSeeCosts(req), id),
    );
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('manufacturing.recipes.manage')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CreateBody)) { itemId, ...body }: z.infer<typeof CreateBody>,
  ) {
    checkCostInput(
      req,
      body.labourCost,
      body.overheadCost,
      ...(body.byProducts ?? []).map((b) => b.unitValue),
    );
    try {
      return await inTenant(this.prisma, req, (tx) =>
        this.recipes.create(tx, ctxOf(req), itemId, body),
      );
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'RECIPE_EXISTS' });
      throw err;
    }
  }

  @Put(':id')
  @RequirePermission('manufacturing.recipes.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UpdateBody)) body: z.infer<typeof UpdateBody>,
  ) {
    checkCostInput(
      req,
      body.labourCost,
      body.overheadCost,
      ...(body.byProducts ?? []).map((b) => b.unitValue),
    );
    return inTenant(this.prisma, req, (tx) => this.recipes.update(tx, ctxOf(req), id, body));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('manufacturing.recipes.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.recipes.remove(tx, ctxOf(req), id));
  }
}
