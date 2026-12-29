import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import { CryptoBox } from '../common/crypto-box.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { isOn, setSwitch } from '../integrations/switch.js';
import { JobWorker, type ClaimedJob } from '../jobs/worker.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { businessBuyer, CUSTOMER_SELECT, draftOf, isBusiness, sellerOf } from './documents.js';
import { ZatcaOnboarding } from './onboarding.service.js';
import { E_INVOICE_QUEUE, enqueueDocument, type Source } from './queue.js';
import {
  ZatcaClient,
  type Credentials,
  type Problem,
  type Submission,
  type Target,
  type ZatcaAnswer,
} from './zatca/client.js';
import { qrOf, stamp } from './zatca/stamp.js';
import { readCertificate, type ZatcaEnvironment } from './zatca/unit.js';

interface Ctx {
  tenantId: string;
  userId: string;
}
interface Ready {
  target: Target;
  credentials: Credentials;
  submission: Submission;
  simplified: boolean;
}

const SAMPLE = 20;
/** How many documents one "send all again" takes. */
const RETRY_BATCH = 50;

const DOCUMENT_SELECT = {
  id: true,
  invoiceId: true,
  creditNoteId: true,
  advanceId: true,
  advanceReleaseId: true,
  status: true,
  simplified: true,
  unitId: true,
  uuid: true,
  hash: true,
  xml: true,
} as const;

const json = (problems: Problem[]) => problems as unknown as Prisma.InputJsonValue;
interface Sources {
  invoiceId: string | null;
  creditNoteId: string | null;
  advanceId: string | null;
  advanceReleaseId: string | null;
}
const sourceOf = (d: Sources): Source => {
  if (d.invoiceId) return { invoiceId: d.invoiceId };
  if (d.creditNoteId) return { creditNoteId: d.creditNoteId };
  if (d.advanceId) return { advanceId: d.advanceId };
  return { advanceReleaseId: d.advanceReleaseId! };
};

/**
 * Issues e-invoices for posted sales documents (docs/COMPLIANCE.md). Each document goes
 * through two steps: built and signed in one transaction, in the unit's order, then sent
 * outside any transaction. Sending can be repeated: what was signed never changes.
 */
@Injectable()
export class EInvoicingService implements OnModuleInit {
  private readonly box: CryptoBox | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: ZatcaClient,
    private readonly onboarding: ZatcaOnboarding,
    private readonly worker: JobWorker,
    private readonly notify: NotifyService,
    @Inject(ENV) env: Env,
  ) {
    this.box = env.FIELD_ENCRYPTION_KEY ? new CryptoBox(env.FIELD_ENCRYPTION_KEY) : null;
  }

  onModuleInit(): void {
    this.worker.register(E_INVOICE_QUEUE, (job) => this.run(job));
  }

  // ---------- issuing ----------

  private async run(job: ClaimedJob): Promise<void> {
    const tenantId = job.tenant_id;
    const { documentId } = job.payload as { documentId: string };
    if (!tenantId) return;
    try {
      const ready = await this.prisma.forTenant(tenantId, (tx) =>
        this.prepare(tx, tenantId, documentId),
      );
      if (!ready) return;
      const answer = await this.client.submit(
        ready.target,
        ready.credentials,
        ready.submission,
        ready.simplified,
      );
      await this.prisma.forTenant(tenantId, (tx) => this.record(tx, tenantId, documentId, answer));
    } catch (err) {
      if (job.attempts >= job.max_attempts) {
        const problems = [{ code: 'NOT_SENT', message: (err as Error).message.slice(0, 200) }];
        await this.prisma.forTenant(tenantId, async (tx) => {
          // Whichever step it was stuck in: only one of the two matches.
          await this.stop(tx, tenantId, documentId, 'blocked', problems);
          await this.stop(tx, tenantId, documentId, 'failed', problems);
        });
      }
      throw err;
    }
  }

  /** Signs the document if it is new. Null: there is nothing to send. */
  private async prepare(tx: TenantTx, tenantId: string, id: string): Promise<Ready | null> {
    // Switched off meanwhile: it waits, and is queued again when the switch is back on.
    if (!(await isOn(tx, tenantId, 'zatca'))) return null;
    // The unit first, always: documents take their place in its chain one at a time.
    await tx.$executeRaw`SELECT 1 FROM zatca_units WHERE is_active FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM einvoice_documents WHERE id = ${id}::uuid FOR UPDATE`;
    let doc = await tx.einvoiceDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT });
    if (!doc) return null;
    if (doc.status === 'pending') {
      const problems = await this.sign(tx, tenantId, id, sourceOf(doc));
      if (problems.length) {
        await this.stop(tx, tenantId, id, 'blocked', problems);
        return null;
      }
      doc = await tx.einvoiceDocument.findUniqueOrThrow({ where: { id }, select: DOCUMENT_SELECT });
    }
    if (doc.status !== 'signed') return null;
    const unit = await tx.zatcaUnit.findUniqueOrThrow({ where: { id: doc.unitId! } });
    return {
      target: { tenantId, environment: unit.environment as ZatcaEnvironment },
      credentials: {
        token: this.box!.decrypt(unit.tokenEnc),
        secret: this.box!.decrypt(unit.secretEnc),
      },
      submission: {
        uuid: doc.uuid!,
        hash: doc.hash!,
        xml: doc.xml!,
        number: await this.numberOf(tx, sourceOf(doc)),
      },
      simplified: doc.simplified!,
    };
  }

  /** Builds and signs a document and moves the unit's chain on. Returns what is in the way. */
  private async sign(
    tx: TenantTx,
    tenantId: string,
    id: string,
    source: Source,
  ): Promise<Problem[]> {
    const unit = await tx.zatcaUnit.findFirst({ where: { isActive: true } });
    if (!unit || !this.box) return [{ code: 'UNIT_MISSING' }];
    const now = new Date();
    if (unit.expiresAt <= now) return [{ code: 'CERTIFICATE_EXPIRED' }];
    const drafted = await draftOf(tx, tenantId, source);
    if (!drafted.ok) return drafted.problems;
    const { draft } = drafted;
    if (draft.seller.vatNumber !== unit.vatNumber) return [{ code: 'SELLER_VAT_CHANGED' }];

    const place = {
      uuid: randomUUID(),
      counter: unit.lastCounter + 1,
      previousHash: unit.lastHash,
    };
    const { xml, hash, qr } = stamp(
      { ...draft, ...place },
      {
        privateKeyPem: this.box.decrypt(unit.privateKeyEnc),
        certificate: readCertificate(unit.certificate),
      },
      now,
    );
    await tx.einvoiceDocument.update({
      where: { id },
      data: {
        ...place,
        status: 'signed',
        simplified: draft.simplified,
        unitId: unit.id,
        hash,
        xml,
        qr,
        signedAt: now,
        problems: [],
      },
      select: { id: true },
    });
    await tx.zatcaUnit.update({
      where: { id: unit.id },
      data: { lastCounter: place.counter, lastHash: hash },
      select: { id: true },
    });
    return [];
  }

  private async record(
    tx: TenantTx,
    tenantId: string,
    id: string,
    answer: ZatcaAnswer,
  ): Promise<void> {
    if (answer.status === 'rejected') {
      await this.stop(tx, tenantId, id, 'rejected', answer.problems);
      return;
    }
    const cleared = answer.status === 'cleared' ? answer.xml : null;
    const qr = cleared ? qrOf(cleared) : null;
    await tx.einvoiceDocument.updateMany({
      where: { id, status: 'signed' },
      data: {
        status: answer.status,
        answeredAt: new Date(),
        problems: json(answer.warnings),
        clearedXml: cleared,
        // ZATCA writes its own QR code on a cleared invoice.
        ...(qr ? { qr } : {}),
      },
    });
  }

  /** The document cannot go on without a person. Owners hear about the first one, not each. */
  private async stop(
    tx: TenantTx,
    tenantId: string,
    id: string,
    status: 'blocked' | 'failed' | 'rejected',
    problems: Problem[],
  ): Promise<void> {
    const since = new Date(Date.now() - 86_400_000);
    const others = await tx.einvoiceDocument.count({
      where: {
        id: { not: id },
        status,
        ...(status === 'rejected' ? { answeredAt: { gte: since } } : {}),
      },
    });
    const { count } = await tx.einvoiceDocument.updateMany({
      where: { id, status: status === 'blocked' ? 'pending' : 'signed' },
      data: {
        status,
        problems: json(problems),
        ...(status === 'rejected' ? { answeredAt: new Date() } : {}),
      },
    });
    if (!count || others) return;
    const text = {
      blocked: ['ناقصة بيانات', 'is missing details'],
      failed: ['لم يصل إلى الهيئة', 'did not reach ZATCA'],
      rejected: ['رفضته الهيئة', 'was refused by ZATCA'],
    }[status];
    await this.notify.notify(tx, tenantId, await this.notify.owners(tx, tenantId), {
      kind: `e_invoicing.${status}`,
      titleAr: `مستند إلكتروني ${text[0]}`,
      titleEn: `An e-invoice ${text[1]}`,
      bodyAr: 'افتح شاشة الفوترة الإلكترونية لمعرفة السبب وإعادة الإرسال.',
      bodyEn: 'Open the e-invoicing screen to see why and send it again.',
      link: '/settings/e-invoicing',
      email: true,
    });
  }

  private async numberOf(tx: TenantTx, source: Source): Promise<string> {
    const select = { number: true } as const;
    let row;
    if ('invoiceId' in source) {
      row = await tx.salesInvoice.findUnique({ where: { id: source.invoiceId }, select });
    } else if ('creditNoteId' in source) {
      row = await tx.salesCreditNote.findUnique({ where: { id: source.creditNoteId }, select });
    } else if ('advanceId' in source) {
      row = await tx.salesAdvanceInvoice.findUnique({ where: { id: source.advanceId }, select });
    } else {
      row = await tx.salesAdvanceRelease.findUnique({
        where: { id: source.advanceReleaseId },
        select,
      });
    }
    return row?.number ?? '';
  }

  // ---------- settings ----------

  async overview(tx: TenantTx, ctx: Ctx) {
    const { countryCode } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { countryCode: true },
    });
    const seller = await sellerOf(tx, ctx.tenantId);
    const unit = await tx.zatcaUnit.findFirst({
      where: { isActive: true },
      select: { environment: true, vatNumber: true, expiresAt: true, createdAt: true },
    });
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true, category: { in: ['Z', 'E'] }, exemptionCode: null },
      select: { id: true, code: true },
      orderBy: { code: 'asc' },
    });
    const customers = (
      await tx.customer.findMany({
        where: {
          isActive: true,
          OR: [{ vatNumber: { not: null } }, { idScheme: { not: null } }],
        },
        select: { id: true, code: true, ...CUSTOMER_SELECT },
        orderBy: { code: 'asc' },
      })
    ).flatMap((c) => {
      if (!isBusiness(c)) return [];
      const { problems } = businessBuyer(c, seller.party.vatNumber);
      return problems.length ? [{ id: c.id, code: c.code, name: c.nameAr, problems }] : [];
    });
    // A refused document that was issued again is history, not work to do.
    const counts = await tx.$queryRaw<{ status: string; n: number }[]>`
      SELECT d.status, count(*)::int AS n FROM einvoice_documents d
       WHERE d.status <> 'rejected' OR NOT EXISTS (
         SELECT 1 FROM einvoice_documents o
          WHERE (o.invoice_id = d.invoice_id OR o.credit_note_id = d.credit_note_id
                 OR o.advance_id = d.advance_id OR o.advance_release_id = d.advance_release_id)
            AND o.id <> d.id AND o.created_at > d.created_at)
       GROUP BY d.status`;
    return {
      applicable: countryCode === 'SA',
      environments: this.onboarding.environments,
      enabled: await isOn(tx, ctx.tenantId, 'zatca'),
      unit,
      gaps: {
        seller: seller.problems,
        taxCodes,
        customers: customers.slice(0, SAMPLE),
        customerCount: customers.length,
      },
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
    };
  }

  async setEnabled(tx: TenantTx, ctx: Ctx, enabled: boolean, acknowledged: boolean) {
    if (enabled) {
      const unit = await tx.zatcaUnit.findFirst({
        where: { isActive: true },
        select: { expiresAt: true },
      });
      if (!unit) throw new ConflictException({ code: 'UNIT_MISSING' });
      if (unit.expiresAt <= new Date())
        throw new ConflictException({ code: 'CERTIFICATE_EXPIRED' });
      const { problems } = await sellerOf(tx, ctx.tenantId);
      if (problems.length) throw new ConflictException({ code: 'SELLER_INCOMPLETE', problems });
    } else if (!acknowledged && (await isOn(tx, ctx.tenantId, 'zatca'))) {
      throw new ConflictException({ code: 'ACK_REQUIRED' });
    }
    if (!(await setSwitch(tx, ctx, 'zatca', enabled))) return;
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'e_invoicing.switch',
      entity: 'integration',
      entityId: 'zatca',
      after: { enabled },
    });
    if (!enabled) return;
    // Whatever was waiting when it was switched off goes on, oldest first.
    const waiting = await tx.einvoiceDocument.findMany({
      where: { status: { in: ['pending', 'signed'] } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const d of waiting) await enqueueDocument(tx, d.id);
  }

  // ---------- documents ----------

  /** Tries a stopped document again. A refused one is issued anew: new identity, same sale. */
  async retry(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    if (!(await isOn(tx, ctx.tenantId, 'zatca'))) {
      throw new ConflictException({ code: 'E_INVOICING_OFF' });
    }
    await tx.$executeRaw`SELECT 1 FROM einvoice_documents WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.einvoiceDocument.findUnique({
      where: { id },
      select: {
        invoiceId: true,
        creditNoteId: true,
        advanceId: true,
        advanceReleaseId: true,
        status: true,
        createdAt: true,
      },
    });
    if (!doc) throw new NotFoundException({ code: 'E_INVOICE_NOT_FOUND' });
    let next = id;
    if (doc.status === 'rejected') {
      const newer = await tx.einvoiceDocument.count({
        where: { ...sourceOf(doc), createdAt: { gt: doc.createdAt } },
      });
      if (newer) throw new ConflictException({ code: 'NOT_RETRYABLE' });
      const created = await tx.einvoiceDocument.create({
        data: { tenantId: ctx.tenantId, ...sourceOf(doc) },
        select: { id: true },
      });
      next = created.id;
    } else if (doc.status === 'blocked' || doc.status === 'failed') {
      await tx.einvoiceDocument.update({
        where: { id },
        data: { status: doc.status === 'blocked' ? 'pending' : 'signed', problems: [] },
        select: { id: true },
      });
    } else {
      throw new ConflictException({ code: 'NOT_RETRYABLE' });
    }
    await enqueueDocument(tx, next);
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'e_invoicing.retry',
      entity: 'einvoice_document',
      entityId: next,
      before: { id, status: doc.status },
    });
  }

  /** Every document held back by missing data or a failed send. Returns how many. */
  async retryAll(tx: TenantTx, ctx: Ctx): Promise<number> {
    const docs = await tx.einvoiceDocument.findMany({
      where: { status: { in: ['blocked', 'failed'] } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: RETRY_BATCH,
    });
    for (const d of docs) await this.retry(tx, ctx, d.id);
    return docs.length;
  }

  async list(tx: TenantTx, status: string | undefined, limit: number) {
    const rows = await tx.einvoiceDocument.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true,
        invoiceId: true,
        creditNoteId: true,
        advanceId: true,
        advanceReleaseId: true,
        status: true,
        simplified: true,
        counter: true,
        problems: true,
        createdAt: true,
        signedAt: true,
        answeredAt: true,
      },
    });
    type Key = keyof Sources;
    const ids = (key: Key) => rows.flatMap((r) => r[key] ?? []);
    const select = { id: true, number: true } as const;
    const where = (key: Key) => ({ where: { id: { in: ids(key) } }, select });
    const numbers = new Map(
      [
        ...(await tx.salesInvoice.findMany(where('invoiceId'))),
        ...(await tx.salesCreditNote.findMany(where('creditNoteId'))),
        ...(await tx.salesAdvanceInvoice.findMany(where('advanceId'))),
        ...(await tx.salesAdvanceRelease.findMany(where('advanceReleaseId'))),
      ].map((d) => [d.id, d.number]),
    );
    // An advance, or a release of one, is shown on its receipt's page.
    const released = await tx.salesAdvanceRelease.findMany({
      where: { id: { in: ids('advanceReleaseId') } },
      select: { id: true, advanceId: true },
    });
    const advances = new Map(
      (
        await tx.salesAdvanceInvoice.findMany({
          where: { id: { in: [...ids('advanceId'), ...released.map((r) => r.advanceId)] } },
          select: { id: true, receiptId: true },
        })
      ).map((a) => [a.id, a.receiptId]),
    );
    const advanceOf = new Map(released.map((r) => [r.id, r.advanceId]));
    return rows.map((r) => ({
      ...r,
      receiptId: advances.get(r.advanceId ?? advanceOf.get(r.advanceReleaseId ?? '') ?? '') ?? null,
      number:
        numbers.get(r.invoiceId ?? r.creditNoteId ?? r.advanceId ?? r.advanceReleaseId!) ?? null,
    }));
  }

  /** The stored file: ZATCA's copy when it gave one back, ours otherwise. */
  async file(tx: TenantTx, id: string): Promise<{ name: string; xml: string }> {
    const doc = await tx.einvoiceDocument.findUnique({
      where: { id },
      select: {
        invoiceId: true,
        creditNoteId: true,
        advanceId: true,
        advanceReleaseId: true,
        xml: true,
        clearedXml: true,
      },
    });
    const xml = doc?.clearedXml ?? doc?.xml;
    if (!doc || !xml) throw new NotFoundException({ code: 'E_INVOICE_NOT_FOUND' });
    return { name: await this.numberOf(tx, sourceOf(doc)), xml };
  }
}
