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
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma, type TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, BranchShared, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { companyDay } from '../clinic/common.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text } from '../restaurant/common.js';
import { allInteractions, BUILT_IN, ingredients, pairKey, warningsAmong } from './interactions.js';
import { digits } from './patient-link.js';

/** How many days ahead a refill shows as coming due. */
const SOON = 7;

const Fields = {
  name: text(160),
  phone: z
    .string()
    .transform(digits)
    .refine((v) => /^\d{7,15}$/.test(v)),
  allergies: text(500).nullable().default(null),
  chronic: text(500).nullable().default(null),
  notes: text(1000).nullable().default(null),
};
const PatientBody = z.strictObject(Fields);
const RefillBody = z.strictObject({
  days: z.number().int().min(1).max(365),
  startedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
const InteractionBody = z.strictObject({
  a: text(120),
  b: text(120),
  severity: z.enum(['major', 'moderate']),
  note: text(300).nullable().default(null),
});
const ListQuery = z.strictObject({ q: text(100).optional() });

interface RefillRow {
  patientId: string;
  patient: string;
  phone: string;
  itemId: string;
  medicine: string;
  days: number;
  startedOn: string;
  lastDispensed: string | null;
  dueOn: string;
  daysLeft: number;
}

/**
 * Each refill with when it was last handed to this patient: the latest posted invoice of theirs
 * that still holds the medicine after returns. Due counts from that day, or from the start given.
 */
function refills(
  tx: TenantTx,
  today: string,
  filter: { patientId?: string; dueWithin?: number },
): Promise<RefillRow[]> {
  return tx.$queryRaw<RefillRow[]>`
    WITH given AS (
      SELECT s.patient_id, l.item_id, max(d.date) AS last
        FROM pharmacy_patient_sales s
        JOIN sales_invoices d ON d.id = s.invoice_id AND d.status = 'posted'
        JOIN sales_invoice_lines l ON l.invoice_id = d.id
       WHERE l.qty > COALESCE((SELECT sum(r.qty) FROM sales_credit_note_lines r
                                 JOIN sales_credit_notes n ON n.id = r.credit_note_id
                                WHERE n.invoice_id = d.id AND n.status = 'posted'
                                  AND r.invoice_line_no = l.line_no), 0)
       GROUP BY s.patient_id, l.item_id
    ), due AS (
      SELECT f.patient_id, f.item_id, f.days, f.started_on, g.last,
             (COALESCE(g.last, f.started_on - f.days) + f.days)::date AS due_on
        FROM pharmacy_refills f
        LEFT JOIN given g ON g.patient_id = f.patient_id AND g.item_id = f.item_id
    )
    SELECT p.id AS "patientId", p.name AS patient, p.phone, i.id AS "itemId", i.name_ar AS medicine,
           d.days, d.started_on::text AS "startedOn", d.last::text AS "lastDispensed",
           d.due_on::text AS "dueOn", (d.due_on - ${today}::date)::int AS "daysLeft"
      FROM due d
      JOIN pharmacy_patients p ON p.id = d.patient_id
      JOIN items i ON i.id = d.item_id
     WHERE (${filter.patientId ?? null}::uuid IS NULL OR p.id = ${filter.patientId ?? null}::uuid)
       AND (${filter.dueWithin ?? null}::int IS NULL
            OR d.due_on <= ${today}::date + ${filter.dueWithin ?? 0}::int)
     ORDER BY d.due_on, p.name, i.name_ar
     LIMIT 1000`;
}

/** The pharmacy's patient files, refill reminders, and drug interactions. */
@Controller('pharmacy')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('pharmacy')
export class PatientsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('patients')
  @RequirePermission('pharmacy.patients.view')
  @BranchShared()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return inTenant(this.prisma, req, async (tx) => {
      const contains = q.q ? { contains: q.q, mode: 'insensitive' as const } : undefined;
      const phone = digits(q.q ?? '');
      return tx.pharmacyPatient.findMany({
        where: contains
          ? { OR: [{ name: contains }, ...(phone ? [{ phone: { contains: phone } }] : [])] }
          : {},
        select: { id: true, name: true, phone: true, chronic: true },
        orderBy: { name: 'asc' },
        take: 200,
      });
    });
  }

  @Get('refills')
  @RequirePermission('pharmacy.patients.view')
  @BranchShared()
  due(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, async (tx) =>
      refills(tx, await companyDay(tx, req.auth!.tenantId!), { dueWithin: SOON }),
    );
  }

  @Post('patients')
  @HttpCode(201)
  @RequirePermission('pharmacy.patients.manage')
  @BranchScoped() // A patient's file is the company's, whichever branch keeps it up.
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(PatientBody)) body: z.infer<typeof PatientBody>,
  ) {
    const ctx = ctxOf(req);
    return inTenant(this.prisma, req, async (tx) => {
      const id = randomUUID();
      await this.unique(() =>
        tx.pharmacyPatient.create({
          data: { id, tenantId: ctx.tenantId, ...body },
          select: { id: true },
        }),
      );
      await this.audit(tx, req, 'pharmacy.patient.create', id);
      return { id };
    });
  }

  @Patch('patients/:id')
  @RequirePermission('pharmacy.patients.manage')
  @BranchScoped() // A patient's file is the company's, whichever branch keeps it up.
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PatientBody)) body: z.infer<typeof PatientBody>,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      const { count } = await this.unique(() =>
        tx.pharmacyPatient.updateMany({ where: { id }, data: body }),
      );
      if (!count) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
      await this.audit(tx, req, 'pharmacy.patient.update', id);
      return { id };
    });
  }

  @Delete('patients/:id')
  @RequirePermission('pharmacy.patients.manage')
  @BranchScoped() // A patient's file is the company's, whichever branch keeps it up.
  remove(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, async (tx) => {
      // The file only: the invoices stay as they are.
      const { count } = await tx.pharmacyPatient.deleteMany({ where: { id } });
      if (!count) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
      await this.audit(tx, req, 'pharmacy.patient.remove', id);
      return { id };
    });
  }

  @Get('patients/:id')
  @RequirePermission('pharmacy.patients.view')
  @BranchScoped() // The dispensing listed is the caller's branches' only.
  profile(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      const patient = await tx.pharmacyPatient.findFirst({
        where: { id },
        select: {
          id: true,
          name: true,
          phone: true,
          allergies: true,
          chronic: true,
          notes: true,
        },
      });
      if (!patient) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
      const everywhere = await tx.$queryRaw<
        {
          date: string;
          invoiceId: string;
          number: string | null;
          itemId: string;
          medicine: string;
          ingredient: string;
          qty: string;
          branchId: string;
        }[]
      >`
        SELECT d.date::text AS date, d.id AS "invoiceId", d.number, i.id AS "itemId",
               i.name_ar AS medicine, m.ingredient, x.qty::text AS qty,
               d.branch_id AS "branchId"
          FROM pharmacy_patient_sales s
          JOIN sales_invoices d ON d.id = s.invoice_id AND d.status = 'posted'
          JOIN LATERAL (
            SELECT l.item_id,
                   sum(l.qty - COALESCE((SELECT sum(r.qty) FROM sales_credit_note_lines r
                                          JOIN sales_credit_notes n ON n.id = r.credit_note_id
                                         WHERE n.invoice_id = l.invoice_id AND n.status = 'posted'
                                           AND r.invoice_line_no = l.line_no), 0)) AS qty
              FROM sales_invoice_lines l WHERE l.invoice_id = d.id GROUP BY l.item_id
          ) x ON x.qty > 0
          JOIN items i ON i.id = x.item_id
          JOIN drug_infos m ON m.item_id = x.item_id
         WHERE s.patient_id = ${id}::uuid
         ORDER BY d.date DESC, d.created_at DESC, i.name_ar
         LIMIT 500`;
      const history = everywhere.filter((h) => inBranchScope(scope, h.branchId));
      const today = await companyDay(tx, req.auth!.tenantId!);
      const list = await refills(tx, today, { patientId: id });
      // What the patient is likely taking now: regular medicines, and what was bought lately.
      const since = new Date(`${today}T00:00:00Z`);
      since.setUTCDate(since.getUTCDate() - 30);
      const recent = since.toISOString().slice(0, 10);
      const now = await tx.drugInfo.findMany({
        where: {
          itemId: {
            in: [
              ...list.map((r) => r.itemId),
              ...everywhere.filter((h) => h.date >= recent).map((h) => h.itemId),
            ],
          },
        },
        select: { ingredient: true, item: { select: { nameAr: true } } },
      });
      const warnings = warningsAmong(
        now.map((d) => ({ name: d.item.nameAr, ingredient: d.ingredient })),
        await allInteractions(tx),
      );
      await this.audit(tx, req, 'pharmacy.patient.view', id);
      return { ...patient, history, refills: list, warnings };
    });
  }

  @Put('patients/:id/refills/:itemId')
  @RequirePermission('pharmacy.patients.manage')
  @BranchScoped() // A patient's file is the company's, whichever branch keeps it up.
  setRefill(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body(new ZodPipe(RefillBody)) body: z.infer<typeof RefillBody>,
  ) {
    const { tenantId } = ctxOf(req);
    return inTenant(this.prisma, req, async (tx) => {
      const patient = await tx.pharmacyPatient.findFirst({ where: { id }, select: { id: true } });
      if (!patient) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
      const drug = await tx.drugInfo.findFirst({ where: { itemId }, select: { itemId: true } });
      if (!drug) throw new NotFoundException({ code: 'DRUG_NOT_FOUND' });
      const startedOn = new Date(body.startedOn ?? (await companyDay(tx, tenantId)));
      await tx.pharmacyRefill.upsert({
        where: { tenantId_patientId_itemId: { tenantId, patientId: id, itemId } },
        create: { tenantId, patientId: id, itemId, days: body.days, startedOn },
        update: { days: body.days, ...(body.startedOn ? { startedOn } : {}) },
      });
      await this.audit(tx, req, 'pharmacy.patient.refill', id);
      return { itemId };
    });
  }

  @Delete('patients/:id/refills/:itemId')
  @RequirePermission('pharmacy.patients.manage')
  @BranchScoped() // A patient's file is the company's, whichever branch keeps it up.
  stopRefill(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      const { count } = await tx.pharmacyRefill.deleteMany({ where: { patientId: id, itemId } });
      if (!count) throw new NotFoundException({ code: 'DRUG_NOT_FOUND' });
      await this.audit(tx, req, 'pharmacy.patient.refill', id);
      return { itemId };
    });
  }

  @Delete('patients/:id/sales/:invoiceId')
  @RequirePermission('pharmacy.patients.manage')
  @BranchScoped() // A patient's file is the company's, whichever branch keeps it up.
  unlink(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('invoiceId', new ParseUUIDPipe()) invoiceId: string,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      // A sale put in the wrong file: the invoice stays as it is.
      const { count } = await tx.pharmacyPatientSale.deleteMany({
        where: { patientId: id, invoiceId },
      });
      if (!count) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
      await this.audit(tx, req, 'pharmacy.patient.unlink', id);
      return { invoiceId };
    });
  }

  @Get('interactions')
  @RequirePermission('pharmacy.drugs.view')
  @BranchShared()
  interactions(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, async (tx) => ({
      own: await tx.pharmacyInteraction.findMany({
        select: { id: true, a: true, b: true, severity: true, note: true },
        orderBy: [{ aKey: 'asc' }, { bKey: 'asc' }],
      }),
      builtIn: BUILT_IN,
    }));
  }

  @Post('interactions')
  @HttpCode(201)
  @RequirePermission('pharmacy.drugs.manage')
  addInteraction(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InteractionBody)) body: z.infer<typeof InteractionBody>,
  ) {
    const { tenantId } = ctxOf(req);
    return inTenant(this.prisma, req, async (tx) => {
      const [a, b] = [body.a, body.b].map((v) => ingredients(v));
      if (a!.length !== 1 || b!.length !== 1 || a![0] === b![0]) {
        throw new ConflictException({ code: 'INTERACTION_INVALID' });
      }
      const [aKey, bKey] = pairKey(a![0]!, b![0]!);
      const id = randomUUID();
      const data = { a: body.a, b: body.b, severity: body.severity, note: body.note };
      await tx.pharmacyInteraction.upsert({
        where: { tenantId_aKey_bKey: { tenantId, aKey, bKey } },
        create: { id, tenantId, aKey, bKey, ...data },
        update: data,
      });
      await this.audit(tx, req, 'pharmacy.interaction.save', id);
      return { ok: true };
    });
  }

  @Delete('interactions/:id')
  @RequirePermission('pharmacy.drugs.manage')
  removeInteraction(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, async (tx) => {
      const { count } = await tx.pharmacyInteraction.deleteMany({ where: { id } });
      if (!count) throw new NotFoundException({ code: 'INTERACTION_NOT_FOUND' });
      await this.audit(tx, req, 'pharmacy.interaction.remove', id);
      return { id };
    });
  }

  private async unique<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException({ code: 'PATIENT_PHONE_TAKEN' });
      }
      throw err;
    }
  }

  /** Ids only: nothing of the patient goes into the audit log. */
  private audit(tx: TenantTx, req: AuthzRequest, action: string, entityId: string) {
    const ctx = ctxOf(req);
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'pharmacy_patient',
      entityId,
      after: {},
    });
  }
}
