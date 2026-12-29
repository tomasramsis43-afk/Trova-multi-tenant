import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { writeAudit } from '../../common/audit.js';
import { CryptoBox } from '../../common/crypto-box.js';
import { ENV, type Env } from '../../config/env.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OutsideUnavailable } from '../../integrations/outside-call.service.js';
import { isOn, setSwitch } from '../../integrations/switch.js';
import { JobWorker, type ClaimedJob } from '../../jobs/worker.service.js';
import { NotifyService } from '../../notifications/notify.service.js';
import { enqueueEta, ETA_QUEUE, type EtaSource } from '../queue.js';
import type { Problem } from '../zatca/client.js';
import {
  EtaClient,
  EtaCredentialsRefused,
  type EtaAccount,
  type EtaEnvironment,
  type EtaReceipt,
} from './client.js';
import { etaDocument, vatSubtype, type CodeType } from './document.js';
import { ETA_CUSTOMER_SELECT, etaDraft, etaSeller, receiverOf } from './draft.js';

interface Ctx {
  tenantId: string;
  userId: string;
}
type Step =
  | { do: 'send'; account: EtaAccount; body: string; number: string; lookFirst: boolean }
  | { do: 'ask'; account: EtaAccount; receipt: EtaReceipt; number: string };

export interface CodesInput {
  items: { id: string; codeType: CodeType; code: string; unit: string }[];
  taxCodes: { id: string; subtype: string | null }[];
  branches: { id: string; code: string | null }[];
}

const SAMPLE = 20;
const RETRY_BATCH = 50;
/** ETA checks a document after it takes it. The first question comes after this pause. */
const FIRST_LOOK_MS = 20_000;

const json = (problems: Problem[]) => problems as unknown as Prisma.InputJsonValue;
const sourceOf = (d: { invoiceId: string | null; creditNoteId: string | null }): EtaSource =>
  d.invoiceId ? { invoiceId: d.invoiceId } : { creditNoteId: d.creditNoteId! };

/**
 * Issues e-invoices to the Egyptian Tax Authority (docs/COMPLIANCE.md). Three steps, each
 * safe to repeat: built in one transaction, sent outside any, then asked about until ETA
 * has checked it.
 */
@Injectable()
export class EtaService implements OnModuleInit {
  private readonly box: CryptoBox | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: EtaClient,
    private readonly worker: JobWorker,
    private readonly notify: NotifyService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.box = env.FIELD_ENCRYPTION_KEY ? new CryptoBox(env.FIELD_ENCRYPTION_KEY) : null;
  }

  onModuleInit(): void {
    this.worker.register(ETA_QUEUE, (job) => this.run(job));
  }

  private get environments(): EtaEnvironment[] {
    return this.box ? this.env.ETA_ENVIRONMENTS : [];
  }

  // ---------- issuing ----------

  private async run(job: ClaimedJob): Promise<void> {
    const tenantId = job.tenant_id;
    const { documentId: id } = job.payload as { documentId: string };
    if (!tenantId) return;
    try {
      const step = await this.prisma.forTenant(tenantId, (tx) => this.prepare(tx, tenantId, id));
      if (step?.do === 'send') await this.send(tenantId, id, step);
      if (step?.do === 'ask') await this.ask(tenantId, id, step);
    } catch (err) {
      if (job.attempts >= job.max_attempts) {
        await this.prisma.forTenant(tenantId, (tx) =>
          this.giveUp(tx, tenantId, id, (err as Error).message),
        );
      }
      throw err;
    }
  }

  /** Builds the document if it is new, and says what to do next. Null: nothing. */
  private async prepare(tx: TenantTx, tenantId: string, id: string): Promise<Step | null> {
    // Switched off meanwhile: it waits, and is queued again when the switch is back on.
    if (!(await isOn(tx, tenantId, 'eta'))) return null;
    await tx.$executeRaw`SELECT 1 FROM eta_documents WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.etaDocument.findUnique({ where: { id } });
    const connection = await tx.etaConnection.findUnique({ where: { tenantId } });
    if (!doc || !connection || !this.box) return null;
    const account: EtaAccount = {
      tenantId,
      environment: connection.environment as EtaEnvironment,
      clientId: this.box.decrypt(connection.clientIdEnc),
      clientSecret: this.box.decrypt(connection.clientSecretEnc),
    };
    if (doc.status === 'submitted') {
      const receipt = { uuid: doc.uuid!, submissionId: doc.submissionId!, longId: doc.longId };
      return { do: 'ask', account, receipt, number: numberIn(doc.body!) };
    }
    let body = doc.body;
    if (doc.status === 'pending') {
      const drafted = await etaDraft(tx, tenantId, sourceOf(doc), connection);
      if (drafted.state === 'waiting') throw new Error('eta: the corrected invoice is not in yet');
      if (drafted.state === 'blocked') {
        await this.stop(tx, tenantId, id, 'blocked', drafted.problems);
        return null;
      }
      body = JSON.stringify(etaDocument(drafted.draft));
    } else if (doc.status !== 'built') return null;
    await tx.etaDocument.update({
      where: { id },
      data: {
        ...(doc.status === 'pending'
          ? { status: 'built', body, environment: account.environment, builtAt: new Date() }
          : {}),
        problems: [],
        triedAt: doc.triedAt ?? new Date(),
      },
      select: { id: true },
    });
    return {
      do: 'send',
      account,
      body: body!,
      number: numberIn(body!),
      lookFirst: doc.triedAt !== null,
    };
  }

  private async send(tenantId: string, id: string, s: Step & { do: 'send' }): Promise<void> {
    // An earlier try may have arrived with its answer lost: sending again would issue it twice.
    const issuedAt = (JSON.parse(s.body) as { dateTimeIssued: string }).dateTimeIssued;
    const known = s.lookFirst ? await this.client.find(s.account, s.number, issuedAt) : null;
    const answer = known
      ? { status: 'submitted' as const, ...known }
      : await this.client.submit(s.account, s.body, s.number);
    await this.prisma.forTenant(tenantId, async (tx) => {
      if (answer.status !== 'submitted') {
        const to = answer.status === 'invalid' ? 'invalid' : 'failed';
        await this.stop(tx, tenantId, id, to, answer.problems);
        return;
      }
      const { uuid, longId, submissionId } = answer;
      const { count } = await tx.etaDocument.updateMany({
        where: { id, status: 'built' },
        data: { status: 'submitted', uuid, longId, submissionId },
      });
      if (count) await enqueueEta(tx, id, new Date(Date.now() + FIRST_LOOK_MS));
    });
  }

  private async ask(tenantId: string, id: string, s: Step & { do: 'ask' }): Promise<void> {
    const verdict = await this.client.verdict(s.account, s.receipt, s.number);
    if (verdict.status === 'checking') throw new Error('eta: still checking');
    await this.prisma.forTenant(tenantId, async (tx) => {
      if (verdict.status === 'invalid') {
        await this.stop(tx, tenantId, id, 'invalid', verdict.problems);
        return;
      }
      await tx.etaDocument.updateMany({
        where: { id, status: 'submitted' },
        data: { status: 'valid', problems: [], answeredAt: new Date() },
      });
    });
  }

  private async giveUp(tx: TenantTx, tenantId: string, id: string, why: string): Promise<void> {
    const doc = await tx.etaDocument.findUnique({ where: { id }, select: { status: true } });
    const message = why.slice(0, 200);
    if (doc?.status === 'pending') {
      await this.stop(tx, tenantId, id, 'blocked', [{ code: 'NOT_SENT', message }]);
    } else if (doc?.status === 'built') {
      await this.stop(tx, tenantId, id, 'failed', [{ code: 'NOT_SENT', message }]);
    } else if (doc?.status === 'submitted') {
      // ETA has it. Only the verdict is missing, so it must not look like something to resend.
      await tx.etaDocument.updateMany({
        where: { id, status: 'submitted' },
        data: { problems: json([{ code: 'ETA_NO_VERDICT' }]) },
      });
    }
  }

  /** The document cannot go on without a person. Owners hear about the first one, not each. */
  private async stop(
    tx: TenantTx,
    tenantId: string,
    id: string,
    status: 'blocked' | 'failed' | 'invalid',
    problems: Problem[],
  ): Promise<void> {
    const since = new Date(Date.now() - 86_400_000);
    const others = await tx.etaDocument.count({
      where: {
        id: { not: id },
        status,
        ...(status === 'invalid' ? { answeredAt: { gte: since } } : {}),
      },
    });
    const { count } = await tx.etaDocument.updateMany({
      where: {
        id,
        status: { in: status === 'blocked' ? ['pending'] : ['built', 'submitted'] },
      },
      data: {
        status,
        problems: json(problems),
        ...(status === 'invalid' ? { answeredAt: new Date() } : {}),
      },
    });
    if (!count || others) return;
    const text = {
      blocked: ['ناقصة بيانات', 'is missing details'],
      failed: ['لم يصل إلى مصلحة الضرائب', 'did not reach the tax authority'],
      invalid: ['رفضته مصلحة الضرائب', 'was refused by the tax authority'],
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

  // ---------- settings ----------

  async overview(tx: TenantTx, ctx: Ctx) {
    const { countryCode } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { countryCode: true },
    });
    const seller = await etaSeller(tx, ctx.tenantId);
    const connection = await tx.etaConnection.findUnique({
      where: { tenantId: ctx.tenantId },
      select: {
        environment: true,
        registrationNumber: true,
        activityCode: true,
        connectedAt: true,
      },
    });
    const taxCodes = (
      await tx.taxCode.findMany({
        where: { isActive: true },
        select: { code: true, category: true, rate: true, etaSubtype: true },
        orderBy: { code: 'asc' },
      })
    ).filter((t) => !vatSubtype({ ...t, rate: t.rate.toFixed() }));
    const businesses = await tx.customer.findMany({
      where: { isActive: true, vatNumber: { not: null } },
      select: { id: true, code: true, ...ETA_CUSTOMER_SELECT },
      orderBy: { code: 'asc' },
    });
    const customers = businesses.flatMap((c) => {
      const { problems } = receiverOf(c, seller.id, '0');
      return problems.length ? [{ id: c.id, code: c.code, name: c.nameAr, problems }] : [];
    });
    // An invalid document that was issued again is history, not work to do.
    const counts = await tx.$queryRaw<{ status: string; n: number }[]>`
      SELECT d.status, count(*)::int AS n FROM eta_documents d
       WHERE d.status <> 'invalid' OR NOT EXISTS (
         SELECT 1 FROM eta_documents o
          WHERE (o.invoice_id = d.invoice_id OR o.credit_note_id = d.credit_note_id)
            AND o.id <> d.id AND o.created_at > d.created_at)
       GROUP BY d.status`;
    return {
      applicable: countryCode === 'EG',
      environments: this.environments,
      enabled: await isOn(tx, ctx.tenantId, 'eta'),
      connection,
      gaps: {
        seller: seller.problems,
        taxCodes: taxCodes.map((t) => t.code),
        itemCount: await tx.item.count({ where: { isActive: true, etaCode: null } }),
        customers: customers.slice(0, SAMPLE),
        customerCount: customers.length,
      },
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
    };
  }

  /** Checks the credentials with ETA, then keeps them encrypted. */
  async connect(
    ctx: Ctx,
    input: {
      environment: EtaEnvironment;
      clientId: string;
      clientSecret: string;
      activityCode: string;
    },
  ): Promise<void> {
    const { environment, clientId, clientSecret, activityCode } = input;
    const box = this.box;
    if (!box || !this.environments.includes(environment)) {
      throw new ConflictException({ code: 'E_INVOICING_NOT_AVAILABLE' });
    }
    const seller = await this.prisma.forContext(ctx, async (tx) => {
      const { countryCode } = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { countryCode: true },
      });
      if (countryCode !== 'EG') throw new ConflictException({ code: 'ETA_COUNTRY' });
      return etaSeller(tx, ctx.tenantId);
    });
    if (seller.problems.length) {
      throw new ConflictException({ code: 'SELLER_INCOMPLETE', problems: seller.problems });
    }
    try {
      await this.client.signIn({ tenantId: ctx.tenantId, environment, clientId, clientSecret });
    } catch (err) {
      if (err instanceof EtaCredentialsRefused) {
        throw new ConflictException({ code: 'ETA_CREDENTIALS_REFUSED' });
      }
      if (err instanceof OutsideUnavailable) {
        throw new BadGatewayException({ code: 'ETA_UNREACHABLE' });
      }
      throw err;
    }
    const data = {
      environment,
      registrationNumber: seller.id,
      activityCode,
      clientIdEnc: box.encrypt(clientId),
      clientSecretEnc: box.encrypt(clientSecret),
      connectedBy: ctx.userId,
      connectedAt: new Date(),
    };
    await this.prisma.forContext(ctx, async (tx) => {
      await tx.etaConnection.upsert({
        where: { tenantId: ctx.tenantId },
        create: { tenantId: ctx.tenantId, ...data },
        update: data,
        select: { tenantId: true },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        action: 'e_invoicing.connect_eta',
        entity: 'eta_connection',
        entityId: ctx.tenantId,
        after: { environment, registrationNumber: seller.id, activityCode },
      });
    });
  }

  async setEnabled(tx: TenantTx, ctx: Ctx, enabled: boolean, acknowledged: boolean) {
    if (enabled) {
      const connected = await tx.etaConnection.count({ where: { tenantId: ctx.tenantId } });
      if (!connected) throw new ConflictException({ code: 'ETA_NOT_CONNECTED' });
      const { problems } = await etaSeller(tx, ctx.tenantId);
      if (problems.length) throw new ConflictException({ code: 'SELLER_INCOMPLETE', problems });
    } else if (!acknowledged && (await isOn(tx, ctx.tenantId, 'eta'))) {
      throw new ConflictException({ code: 'ACK_REQUIRED' });
    }
    if (!(await setSwitch(tx, ctx, 'eta', enabled))) return;
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'e_invoicing.switch',
      entity: 'integration',
      entityId: 'eta',
      after: { enabled },
    });
    if (!enabled) return;
    const waiting = await tx.etaDocument.findMany({
      where: { status: { in: ['pending', 'built', 'submitted'] } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const d of waiting) await enqueueEta(tx, d.id);
  }

  // ---------- codes ----------

  /** What the company sells, taxes and sells from, with the authority's codes for each. */
  async codes(tx: TenantTx, q: { search?: string; missing: boolean; limit: number }) {
    const { search } = q;
    const like = { contains: search, mode: 'insensitive' as const };
    const items = await tx.item.findMany({
      where: {
        isActive: true,
        ...(q.missing ? { etaCode: null } : {}),
        ...(search ? { OR: [{ sku: like }, { nameAr: like }, { nameEn: like }] } : {}),
      },
      select: {
        id: true,
        sku: true,
        nameAr: true,
        baseUnit: true,
        barcode: true,
        etaCodeType: true,
        etaCode: true,
        etaUnit: true,
      },
      orderBy: { sku: 'asc' },
      take: q.limit,
    });
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true, category: { not: 'S' } },
      select: { id: true, code: true, nameAr: true, category: true, etaSubtype: true },
      orderBy: { code: 'asc' },
    });
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: { id: true, code: true, nameAr: true, etaCode: true },
      orderBy: { code: 'asc' },
    });
    return { items, taxCodes, branches };
  }

  async setCodes(tx: TenantTx, ctx: Ctx, input: CodesInput): Promise<void> {
    const { id: number } = await etaSeller(tx, ctx.tenantId);
    for (const i of input.items) {
      // An EGS code carries the registration number of the company that made it up.
      if (i.codeType === 'EGS' && !i.code.startsWith(`EG-${number}-`)) {
        throw new BadRequestException({ code: 'ETA_CODE_NOT_OURS', itemCode: i.code });
      }
      const { count } = await tx.item.updateMany({
        where: { id: i.id },
        data: { etaCodeType: i.codeType, etaCode: i.code, etaUnit: i.unit },
      });
      if (!count) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
    }
    for (const t of input.taxCodes) {
      const { count } = await tx.taxCode.updateMany({
        where: { id: t.id, category: { not: 'S' } },
        data: { etaSubtype: t.subtype },
      });
      if (!count) throw new NotFoundException({ code: 'TAX_CODE_NOT_FOUND' });
    }
    for (const b of input.branches) {
      const { count } = await tx.branch.updateMany({
        where: { id: b.id },
        data: { etaCode: b.code },
      });
      if (!count) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'e_invoicing.codes',
      entity: 'integration',
      entityId: 'eta',
      after: { ...input } as unknown as Prisma.InputJsonValue,
    });
  }

  // ---------- documents ----------

  /** Tries a stopped document again. An invalid one is issued anew. */
  async retry(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    if (!(await isOn(tx, ctx.tenantId, 'eta'))) {
      throw new ConflictException({ code: 'E_INVOICING_OFF' });
    }
    await tx.$executeRaw`SELECT 1 FROM eta_documents WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.etaDocument.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException({ code: 'E_INVOICE_NOT_FOUND' });
    const stuck = Array.isArray(doc.problems) && doc.problems.length > 0;
    let next = id;
    if (doc.status === 'invalid') {
      const newer = await tx.etaDocument.count({
        where: { ...sourceOf(doc), createdAt: { gt: doc.createdAt } },
      });
      if (newer) throw new ConflictException({ code: 'NOT_RETRYABLE' });
      const created = await tx.etaDocument.create({
        data: { tenantId: ctx.tenantId, ...sourceOf(doc) },
        select: { id: true },
      });
      next = created.id;
    } else if (doc.status === 'blocked' || doc.status === 'failed') {
      await tx.etaDocument.update({
        where: { id },
        data: { status: doc.status === 'blocked' ? 'pending' : 'built', problems: [] },
        select: { id: true },
      });
    } else if (doc.status === 'submitted' && stuck) {
      await tx.etaDocument.update({
        where: { id },
        data: { problems: [] },
        select: { id: true },
      });
    } else {
      throw new ConflictException({ code: 'NOT_RETRYABLE' });
    }
    await enqueueEta(tx, next);
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'e_invoicing.retry',
      entity: 'eta_document',
      entityId: next,
      before: { id, status: doc.status },
    });
  }

  /** Every document held back by missing data or a failed send. Returns how many. */
  async retryAll(tx: TenantTx, ctx: Ctx): Promise<number> {
    const docs = await tx.etaDocument.findMany({
      where: { status: { in: ['blocked', 'failed'] } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: RETRY_BATCH,
    });
    for (const d of docs) await this.retry(tx, ctx, d.id);
    return docs.length;
  }

  async list(tx: TenantTx, status: string | undefined, limit: number) {
    const rows = await tx.etaDocument.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true,
        invoiceId: true,
        creditNoteId: true,
        status: true,
        uuid: true,
        problems: true,
        createdAt: true,
        answeredAt: true,
      },
    });
    const ids = (key: 'invoiceId' | 'creditNoteId') => rows.flatMap((r) => r[key] ?? []);
    const select = { id: true, number: true } as const;
    const numbers = new Map(
      [
        ...(await tx.salesInvoice.findMany({ where: { id: { in: ids('invoiceId') } }, select })),
        ...(await tx.salesCreditNote.findMany({
          where: { id: { in: ids('creditNoteId') } },
          select,
        })),
      ].map((d) => [d.id, d.number]),
    );
    return rows.map((r) => ({ ...r, number: numbers.get(r.invoiceId ?? r.creditNoteId!) ?? null }));
  }

  /** The document as it was sent. */
  async file(tx: TenantTx, id: string): Promise<{ name: string; json: string }> {
    const doc = await tx.etaDocument.findUnique({ where: { id }, select: { body: true } });
    if (!doc?.body) throw new NotFoundException({ code: 'E_INVOICE_NOT_FOUND' });
    return { name: numberIn(doc.body), json: doc.body };
  }
}

const numberIn = (body: string) => (JSON.parse(body) as { internalID: string }).internalID;
