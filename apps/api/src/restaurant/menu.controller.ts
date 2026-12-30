import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, BranchShared, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, isDuplicate, text, uuid } from './common.js';
import { MenuService } from './menu.service.js';

const MenuQuery = z.strictObject({ branchId: uuid });
const CandidateQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  forOption: z.enum(['true', 'false']).default('false'),
});
const GroupBody = z
  .strictObject({
    name: text(60),
    minChoices: z.number().int().min(0).max(50),
    maxChoices: z.number().int().min(1).max(50),
    options: z
      .array(
        z.strictObject({
          id: uuid.optional(),
          name: text(60),
          itemId: uuid.nullable().optional(),
        }),
      )
      .max(50),
  })
  // More required than there are would make its items impossible to order.
  .refine((g) => g.minChoices <= g.maxChoices && g.minChoices <= g.options.length, {
    path: ['minChoices'],
  });
const groupIds = z
  .array(uuid)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length);
const MenuItemBody = z.strictObject({
  itemId: uuid,
  sectionId: uuid,
  stationId: uuid.nullable().optional(),
  groupIds: groupIds.optional(),
});
const MenuItemPatch = z
  .strictObject({ sectionId: uuid, stationId: uuid.nullable(), groupIds })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const SoldOutBody = z.strictObject({ branchId: uuid, itemId: uuid, soldOut: z.boolean() });

const CourseBody = z.strictObject({ course: z.number().int().min(1).max(3).nullable() });

@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class MenuController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly menus: MenuService,
  ) {}

  private async write<T>(
    req: AuthzRequest,
    duplicate: string,
    fn: (tx: TenantTx) => Promise<T>,
  ): Promise<T> {
    try {
      return await inTenant(this.prisma, req, fn);
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: duplicate });
      throw err;
    }
  }

  @Get('menu')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  menu(@Req() req: AuthzRequest, @Query(new ZodPipe(MenuQuery)) q: z.infer<typeof MenuQuery>) {
    if (!inBranchScope(branchScope(req), q.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    return inTenant(this.prisma, req, (tx) => this.menus.menu(tx, q.branchId));
  }

  @Get('items/candidates')
  @RequirePermission('restaurant.orders.view')
  @BranchShared()
  candidates(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(CandidateQuery)) q: z.infer<typeof CandidateQuery>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      this.menus.candidates(tx, q.q, q.forOption === 'true'),
    );
  }

  @Get('option-groups')
  @RequirePermission('restaurant.orders.view')
  @BranchShared()
  groups(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, async (tx) =>
      (await this.menus.groups(tx)).map(({ options, ...g }) => ({
        ...g,
        options: options.map(({ id, name, itemId, itemName, unitPrice, priceWithTax }) => ({
          id,
          name,
          itemId,
          itemName,
          unitPrice,
          priceWithTax,
        })),
      })),
    );
  }

  @Post('option-groups')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  addGroup(@Req() req: AuthzRequest, @Body(new ZodPipe(GroupBody)) b: z.infer<typeof GroupBody>) {
    return this.write(req, 'NAME_TAKEN', (tx) => this.menus.saveGroup(tx, ctxOf(req), null, b));
  }

  @Put('option-groups/:id')
  @RequirePermission('restaurant.settings.manage')
  updateGroup(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(GroupBody)) body: z.infer<typeof GroupBody>,
  ) {
    return this.write(req, 'NAME_TAKEN', (tx) => this.menus.saveGroup(tx, ctxOf(req), id, body));
  }

  @Delete('option-groups/:id')
  @HttpCode(204)
  @RequirePermission('restaurant.settings.manage')
  async removeGroup(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.menus.removeGroup(tx, ctxOf(req), id));
  }

  @Post('menu-items')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  addItem(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(MenuItemBody)) body: z.infer<typeof MenuItemBody>,
  ) {
    return this.write(req, 'ITEM_ON_MENU', (tx) => this.menus.addItem(tx, ctxOf(req), body));
  }

  @Put('sections/:id/course')
  @HttpCode(200)
  @RequirePermission('restaurant.settings.manage')
  async setCourse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CourseBody)) body: z.infer<typeof CourseBody>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.menus.setCourse(tx, ctxOf(req), id, body.course));
    return { id };
  }

  @Patch('menu-items/:id')
  @RequirePermission('restaurant.settings.manage')
  async updateItem(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MenuItemPatch)) body: z.infer<typeof MenuItemPatch>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.menus.updateItem(tx, ctxOf(req), id, body));
    return { id };
  }

  @Delete('menu-items/:id')
  @HttpCode(204)
  @RequirePermission('restaurant.settings.manage')
  async removeItem(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.menus.removeItem(tx, ctxOf(req), id));
  }

  @Put('sold-out')
  @RequireAnyPermission('restaurant.orders.manage', 'restaurant.kitchen.manage')
  @BranchScoped()
  async soldOut(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SoldOutBody)) body: z.infer<typeof SoldOutBody>,
  ) {
    if (!inBranchScope(branchScope(req), body.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    await inTenant(this.prisma, req, (tx) => this.menus.setSoldOut(tx, ctxOf(req), body));
    return body;
  }
}
