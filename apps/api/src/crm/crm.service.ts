import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker, type ClaimedJob } from '../jobs/worker.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { lockLead } from './quote-link.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

export const REMINDER_QUEUE = 'crm.follow_up';
/** What a company starts with; it renames, adds and removes them as it likes. */
export const DEFAULT_STAGES = ['جديد', 'تم التواصل', 'مؤهل', 'عرض سعر', 'تفاوض'];
export const MAX_STAGES = 12;

export interface LeadInput {
  title: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  source: string | null;
  expectedValue: string | null;
  expectedClose: string | null;
  notes: string | null;
  stageId?: string;
  ownerId?: string | null;
}

export interface ActivityInput {
  kind: 'call' | 'meeting' | 'message' | 'task' | 'note';
  summary: string;
  dueDate?: string;
}

@Injectable()
export class CrmService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: JobWorker,
    private readonly notify: NotifyService,
  ) {}

  onModuleInit(): void {
    this.worker.register(REMINDER_QUEUE, (job) => this.remind(job));
  }

  // ---------- stages ----------

  /** The company's stages in order. The first look at them creates the usual ones. */
  async stages(tx: TenantTx, tenantId: string) {
    const read = () =>
      tx.crmStage.findMany({
        select: { id: true, name: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
    const found = await read();
    if (found.length > 0) return found;
    await this.lockStages(tx, tenantId);
    if ((await tx.crmStage.count()) === 0) {
      await tx.crmStage.createMany({
        data: DEFAULT_STAGES.map((name, position) => ({ tenantId, name, position })),
      });
    }
    return read();
  }

  async addStage(tx: TenantTx, ctx: Ctx, name: string): Promise<{ id: string }> {
    await this.stages(tx, ctx.tenantId);
    await this.lockStages(tx, ctx.tenantId);
    const stats = await tx.crmStage.aggregate({ _count: true, _max: { position: true } });
    if (stats._count >= MAX_STAGES) throw new ConflictException({ code: 'TOO_MANY_STAGES' });
    const stage = await tx.crmStage.create({
      data: { tenantId: ctx.tenantId, name, position: (stats._max.position ?? -1) + 1 },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'crm.stage.create', 'crm_stage', stage.id, { name });
    return stage;
  }

  async renameStage(tx: TenantTx, ctx: Ctx, id: string, name: string): Promise<void> {
    const { count } = await tx.crmStage.updateMany({ where: { id }, data: { name } });
    if (count === 0) throw new NotFoundException({ code: 'STAGE_NOT_FOUND' });
    await this.audit(tx, ctx, 'crm.stage.update', 'crm_stage', id, { name });
  }

  async orderStages(tx: TenantTx, ctx: Ctx, ids: string[]): Promise<void> {
    await this.lockStages(tx, ctx.tenantId);
    const have = await tx.crmStage.findMany({ select: { id: true } });
    const wanted = new Set(ids);
    if (
      wanted.size !== ids.length ||
      ids.length !== have.length ||
      !have.every((s) => wanted.has(s.id))
    ) {
      throw new ConflictException({ code: 'STAGES_CHANGED' });
    }
    for (const [position, id] of ids.entries()) {
      await tx.crmStage.update({ where: { id }, data: { position }, select: { id: true } });
    }
    await this.audit(tx, ctx, 'crm.stage.order', 'tenant', ctx.tenantId, { ids });
  }

  /** Whatever is in the stage, open or closed, moves to `moveTo` first. */
  async removeStage(tx: TenantTx, ctx: Ctx, id: string, moveTo?: string): Promise<void> {
    await this.lockStages(tx, ctx.tenantId);
    const stages = await tx.crmStage.findMany({ select: { id: true, name: true } });
    const stage = stages.find((s) => s.id === id);
    if (!stage) throw new NotFoundException({ code: 'STAGE_NOT_FOUND' });
    if (stages.length === 1) throw new ConflictException({ code: 'LAST_STAGE' });
    if (moveTo !== undefined) {
      if (moveTo === id || !stages.some((s) => s.id === moveTo)) {
        throw new BadRequestException({ code: 'STAGE_NOT_FOUND' });
      }
      await tx.crmLead.updateMany({ where: { stageId: id }, data: { stageId: moveTo } });
    } else if ((await tx.crmLead.count({ where: { stageId: id } })) > 0) {
      throw new ConflictException({ code: 'STAGE_IN_USE' });
    }
    await tx.crmStage.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'crm.stage.delete', 'crm_stage', id, {
      name: stage.name,
      moveTo: moveTo ?? null,
    });
  }

  // ---------- opportunities ----------

  async createLead(
    tx: TenantTx,
    ctx: Ctx,
    input: LeadInput & { customerId?: string },
  ): Promise<{ id: string }> {
    const { stageId, ownerId = ctx.userId, customerId, ...fields } = input;
    const stages = await this.stages(tx, ctx.tenantId);
    if (stageId && !stages.some((s) => s.id === stageId)) {
      throw new BadRequestException({ code: 'STAGE_NOT_FOUND' });
    }
    if (ownerId && ownerId !== ctx.userId) await this.expectMember(tx, ownerId);
    if (customerId) await this.expectCustomer(tx, customerId);
    const lead = await tx.crmLead.create({
      data: {
        ...fields,
        expectedClose: fields.expectedClose ? toDate(fields.expectedClose) : null,
        stageId: stageId ?? stages[0]!.id,
        ownerId,
        customerId: customerId ?? null,
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'crm.lead.create', 'crm_lead', lead.id, { title: input.title });
    await this.tellOwner(tx, ctx, lead.id, input.title, ownerId);
    return lead;
  }

  async updateLead(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: Partial<LeadInput>,
  ): Promise<{ id: string }> {
    const lead = await this.expectOpen(tx, id);
    const { expectedClose, ...fields } = input;
    if (input.stageId && input.stageId !== lead.stageId) {
      if (!(await tx.crmStage.count({ where: { id: input.stageId } }))) {
        throw new BadRequestException({ code: 'STAGE_NOT_FOUND' });
      }
    }
    const newOwner = input.ownerId && input.ownerId !== lead.ownerId ? input.ownerId : null;
    if (newOwner) await this.expectMember(tx, newOwner);
    await tx.crmLead.update({
      where: { id },
      data: {
        ...fields,
        ...(expectedClose !== undefined
          ? { expectedClose: expectedClose ? toDate(expectedClose) : null }
          : {}),
      },
      select: { id: true },
    });
    // Contact details stay out of the log, which nobody can clean up later.
    await this.audit(tx, ctx, 'crm.lead.update', 'crm_lead', id, {
      fields: Object.keys(input),
      ...(input.stageId ? { stageId: input.stageId } : {}),
      ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
    });
    await this.tellOwner(tx, ctx, id, input.title ?? lead.title, newOwner);
    return { id };
  }

  async closeLead(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    result: { status: 'won' } | { status: 'lost'; reason: string },
  ): Promise<void> {
    await this.expectOpen(tx, id);
    const lostReason = result.status === 'lost' ? result.reason : null;
    await tx.crmLead.update({
      where: { id },
      data: { status: result.status, lostReason, closedAt: new Date() },
      select: { id: true },
    });
    await this.audit(tx, ctx, `crm.lead.${result.status}`, 'crm_lead', id, {
      ...(lostReason ? { reason: lostReason } : {}),
    });
  }

  async reopenLead(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const lead = await lockLead(tx, id);
    if (lead.status === 'open') throw new ConflictException({ code: 'LEAD_OPEN' });
    await tx.crmLead.update({
      where: { id },
      data: { status: 'open', lostReason: null, closedAt: null },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'crm.lead.reopen', 'crm_lead', id, { was: lead.status });
  }

  async removeLead(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const lead = await lockLead(tx, id);
    if (await tx.salesOrder.count({ where: { leadId: id } })) {
      throw new ConflictException({ code: 'LEAD_HAS_QUOTES' });
    }
    await tx.crmLead.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'crm.lead.delete', 'crm_lead', id, { title: lead.title });
  }

  /** Ties the opportunity to a customer. A won one may still get its customer; a lost one not. */
  async linkCustomer(tx: TenantTx, ctx: Ctx, id: string, customerId: string): Promise<void> {
    const lead = await this.expectLinkable(tx, id, customerId);
    if (lead.customerId === customerId) return;
    await this.expectCustomer(tx, customerId);
    await tx.crmLead.update({ where: { id }, data: { customerId }, select: { id: true } });
    await this.audit(tx, ctx, 'crm.lead.customer', 'crm_lead', id, { customerId });
  }

  async createCustomer(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    body: Omit<Prisma.CustomerCreateManyInput, 'tenantId'>,
  ): Promise<{ id: string }> {
    await this.expectLinkable(tx, id, null);
    if (await tx.customer.findFirst({ where: { code: body.code }, select: { id: true } })) {
      throw new ConflictException({ code: 'CUSTOMER_CODE_TAKEN' });
    }
    const list = body.priceListId;
    if (list && !(await tx.priceList.findUnique({ where: { id: list }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'PRICE_LIST_NOT_FOUND' });
    }
    const customer = await tx.customer.create({
      data: { ...body, tenantId: ctx.tenantId },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'sales.customer.create', 'customer', customer.id, {
      code: body.code,
      leadId: id,
    });
    await this.linkCustomer(tx, ctx, id, customer.id);
    return customer;
  }

  // ---------- follow-ups ----------

  async addActivity(
    tx: TenantTx,
    ctx: Ctx,
    leadId: string,
    input: ActivityInput,
  ): Promise<{ id: string }> {
    const lead = await lockLead(tx, leadId);
    const isNote = input.kind === 'note';
    if (!isNote && lead.status !== 'open') throw new ConflictException({ code: 'LEAD_CLOSED' });
    const activity = await tx.crmActivity.create({
      data: {
        tenantId: ctx.tenantId,
        leadId,
        kind: input.kind,
        summary: input.summary,
        dueDate: isNote ? null : toDate(input.dueDate!),
        doneAt: isNote ? new Date() : null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (!isNote) await this.queueReminder(tx, ctx.tenantId, activity.id, input.dueDate!);
    return activity;
  }

  async updateActivity(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { summary?: string; dueDate?: string; done?: boolean },
  ): Promise<void> {
    const old = await tx.crmActivity.findUnique({ where: { id } });
    if (!old) throw new NotFoundException({ code: 'ACTIVITY_NOT_FOUND' });
    if (old.kind === 'note' && (input.dueDate !== undefined || input.done !== undefined)) {
      throw new BadRequestException({ code: 'NOTE_HAS_NO_DUE_DATE' });
    }
    await tx.crmActivity.update({
      where: { id },
      data: {
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.dueDate !== undefined ? { dueDate: toDate(input.dueDate) } : {}),
        // Ticking it twice keeps the first time.
        ...(input.done !== undefined
          ? { doneAt: input.done ? (old.doneAt ?? new Date()) : null }
          : {}),
      },
      select: { id: true },
    });
    if (input.dueDate) await this.queueReminder(tx, ctx.tenantId, id, input.dueDate);
  }

  async removeActivity(tx: TenantTx, id: string): Promise<void> {
    const { count } = await tx.crmActivity.deleteMany({ where: { id } });
    if (count === 0) throw new NotFoundException({ code: 'ACTIVITY_NOT_FOUND' });
  }

  /** Eight in the morning of the due day by the company's clock; a day already begun has none. */
  private async queueReminder(
    tx: TenantTx,
    tenantId: string,
    activityId: string,
    dueDate: string,
  ): Promise<void> {
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const [row] = await tx.$queryRaw<{ at: Date; ahead: boolean }[]>`
      SELECT at, at > now() AS ahead
        FROM (SELECT (${dueDate}::date + time '08:00') AT TIME ZONE ${timezone} AS at) t`;
    if (!row!.ahead) return;
    await enqueue(
      tx,
      REMINDER_QUEUE,
      { activityId, dueDate },
      { runAt: row!.at, dedupeKey: `${REMINDER_QUEUE}:${activityId}:${dueDate}` },
    );
  }

  /** Says nothing when the follow-up was done, moved or deleted, or its opportunity closed. */
  private async remind(job: ClaimedJob): Promise<void> {
    if (!job.tenant_id) return;
    const tenantId = job.tenant_id;
    const { activityId, dueDate } = job.payload as { activityId: string; dueDate: string };
    await this.prisma.forTenant(tenantId, async (tx) => {
      const a = await tx.crmActivity.findUnique({
        where: { id: activityId },
        include: { lead: { select: { id: true, title: true, status: true, ownerId: true } } },
      });
      if (!a?.dueDate || a.doneAt || fmt(a.dueDate) !== dueDate || a.lead.status !== 'open') return;
      if (!(await tx.tenantModule.count({ where: { moduleKey: 'crm' } }))) return;
      const userId = a.lead.ownerId ?? a.createdBy;
      if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } })))
        return;
      await this.notify.notify(tx, tenantId, [userId], {
        kind: 'crm.follow_up',
        titleAr: `متابعة اليوم: ${a.lead.title}`,
        titleEn: `Follow-up today: ${a.lead.title}`,
        bodyAr: a.summary,
        bodyEn: a.summary,
        link: `/crm/${a.lead.id}`,
      });
    });
  }

  // ---------- internals ----------

  private async tellOwner(
    tx: TenantTx,
    ctx: Ctx,
    leadId: string,
    title: string,
    ownerId: string | null,
  ): Promise<void> {
    if (!ownerId || ownerId === ctx.userId) return;
    await this.notify.notify(tx, ctx.tenantId, [ownerId], {
      kind: 'crm.assigned',
      titleAr: `أُسندت إليك فرصة: ${title}`,
      titleEn: `An opportunity was assigned to you: ${title}`,
      link: `/crm/${leadId}`,
    });
  }

  private async expectOpen(tx: TenantTx, id: string) {
    const lead = await lockLead(tx, id);
    if (lead.status !== 'open') throw new ConflictException({ code: 'LEAD_CLOSED' });
    return lead;
  }

  /** Its quotes were written to the customer it has, so that one can no longer be swapped. */
  private async expectLinkable(tx: TenantTx, id: string, customerId: string | null) {
    const lead = await lockLead(tx, id);
    if (lead.status === 'lost') throw new ConflictException({ code: 'LEAD_CLOSED' });
    if (
      lead.customerId !== customerId &&
      (await tx.salesOrder.count({ where: { leadId: id } })) > 0
    ) {
      throw new ConflictException({ code: 'LEAD_HAS_QUOTES' });
    }
    return lead;
  }

  private async expectCustomer(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.customer.count({ where: { id, isActive: true } }))) {
      throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    }
  }

  private async expectMember(tx: TenantTx, userId: string): Promise<void> {
    if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } }))) {
      throw new BadRequestException({ code: 'LEAD_OWNER_NOT_FOUND' });
    }
  }

  private async lockStages(tx: TenantTx, tenantId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_stages:${tenantId}`}, 0))`;
  }

  private audit(
    tx: TenantTx,
    ctx: Ctx,
    action: string,
    entity: string,
    entityId: string,
    after: Prisma.InputJsonObject,
  ) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity,
      entityId,
      after,
    });
  }
}
