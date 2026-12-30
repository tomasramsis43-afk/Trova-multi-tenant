import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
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
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { GuaranteesService } from './guarantees.service.js';
import { expectSeenProject, projectScope } from './project-link.js';
import { SiteDiaryService } from './site-diary.service.js';

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => text(max).nullable().optional();

const LogBody = z.strictObject({
  date: DateOnly,
  weather: optional(100),
  work: optional(4000),
  issues: optional(2000),
  lines: z
    .array(
      z.strictObject({
        kind: z.enum(['labour', 'equipment']),
        name: text(100),
        count: z.number().int().min(1).max(100_000),
        hours: z
          .string()
          .regex(/^\d{1,2}(\.\d{1,2})?$/)
          .refine((h) => Number(h) > 0 && Number(h) <= 24)
          .nullable()
          .optional(),
      }),
    )
    .max(100),
});
const LogQuery = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});
const GuaranteeBody = z.strictObject({
  projectId: uuid.nullable().optional(),
  type: z.enum(['bid', 'performance', 'advance', 'retention', 'other']),
  bank: text(100),
  number: text(60),
  beneficiary: text(200),
  amount: z
    .string()
    .regex(/^\d{1,14}(\.\d{1,6})?$/)
    .refine((v) => Number(v) > 0),
  issueDate: DateOnly,
  expiryDate: DateOnly,
  notes: optional(2000),
});
const StatusBody = z.strictObject({
  status: z.enum(['active', 'released', 'called']),
  date: DateOnly.optional(),
});

const ctxOf = (req: AuthzRequest) => ({
  tenantId: req.auth!.tenantId!,
  userId: req.auth!.userId,
});

/** The daily site diary of a project. It holds no money, so the team on site may write it. */
@Controller('projects/:id/diary')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class SiteDiaryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly diary: SiteDiaryService,
  ) {}

  private run<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    const scope = projectScope(req.grants!, req.auth!.userId);
    return this.prisma.forContext(ctxOf(req), async (tx) => {
      await expectSeenProject(tx, scope, id);
      return fn(tx);
    });
  }

  @Get()
  @RequirePermission('projects.projects.view')
  list(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(LogQuery)) query: z.infer<typeof LogQuery>,
  ) {
    return this.run(req, id, (tx) => this.diary.list(tx, id, query.month));
  }

  @Post()
  @HttpCode(201)
  @RequireAnyPermission('projects.projects.manage', 'projects.tasks.manage')
  create(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LogBody)) body: z.infer<typeof LogBody>,
  ) {
    return this.run(req, id, (tx) => this.diary.create(tx, ctxOf(req), id, body));
  }

  @Put(':lid')
  @RequireAnyPermission('projects.projects.manage', 'projects.tasks.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lid', new ParseUUIDPipe()) lid: string,
    @Body(new ZodPipe(LogBody)) body: z.infer<typeof LogBody>,
  ) {
    await this.run(req, id, (tx) => this.diary.update(tx, ctxOf(req), id, lid, body));
    return { id: lid };
  }

  @Delete(':lid')
  @HttpCode(200)
  @RequireAnyPermission('projects.projects.manage', 'projects.tasks.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lid', new ParseUUIDPipe()) lid: string,
  ) {
    await this.run(req, id, (tx) => this.diary.remove(tx, ctxOf(req), id, lid));
    return { id: lid };
  }
}

/** Guarantees are the company's money at the bank: they take sight of every project's money. */
@Controller('projects/guarantees')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class GuaranteesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guarantees: GuaranteesService,
  ) {}

  private run<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    for (const permission of ['projects.finance.view', 'projects.projects.view_all']) {
      if (!AuthzService.allows(req.grants!, permission)) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
      }
    }
    return this.prisma.forContext(ctxOf(req), fn);
  }

  @Get()
  @RequirePermission('projects.projects.view')
  list(@Req() req: AuthzRequest) {
    return this.run(req, (tx) => this.guarantees.list(tx, ctxOf(req).tenantId));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(GuaranteeBody)) body: z.infer<typeof GuaranteeBody>,
  ) {
    return this.run(req, (tx) => this.guarantees.create(tx, ctxOf(req), body));
  }

  @Put(':gid')
  @RequirePermission('projects.projects.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('gid', new ParseUUIDPipe()) gid: string,
    @Body(new ZodPipe(GuaranteeBody)) body: z.infer<typeof GuaranteeBody>,
  ) {
    await this.run(req, (tx) => this.guarantees.update(tx, ctxOf(req), gid, body));
    return { id: gid };
  }

  @Post(':gid/status')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async status(
    @Req() req: AuthzRequest,
    @Param('gid', new ParseUUIDPipe()) gid: string,
    @Body(new ZodPipe(StatusBody)) body: z.infer<typeof StatusBody>,
  ) {
    await this.run(req, (tx) => this.guarantees.setStatus(tx, ctxOf(req), gid, body));
    return { id: gid };
  }

  @Delete(':gid')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async remove(@Req() req: AuthzRequest, @Param('gid', new ParseUUIDPipe()) gid: string) {
    await this.run(req, (tx) => this.guarantees.remove(tx, ctxOf(req), gid));
    return { id: gid };
  }
}
