import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import { CryptoBox } from '../common/crypto-box.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { OutsideUnavailable } from '../integrations/outside-call.service.js';
import { isOn } from '../integrations/switch.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker } from '../jobs/worker.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { sellerOf } from './documents.js';
import { ZatcaClient, ZatcaRefused, type Credentials, type Target } from './zatca/client.js';
import { stamp } from './zatca/stamp.js';
import { FIRST_HASH, type Party, type TaxDocument } from './zatca/ubl.js';
import {
  certificateFromToken,
  certificateRequest,
  newPrivateKey,
  publicKeyOf,
  readCertificate,
  type Certificate,
  type ZatcaEnvironment,
} from './zatca/unit.js';

export const EXPIRY_QUEUE = 'e_invoicing.expiry';
export const EXPIRY_NOTICE_DAYS = 30;
const DAY_MS = 86_400_000;

interface Ctx {
  tenantId: string;
  userId: string;
}

/** Registers a company with ZATCA: its key, its certificates and the six sample documents. */
@Injectable()
export class ZatcaOnboarding implements OnModuleInit {
  private readonly log = new Logger('ZatcaOnboarding');
  private readonly box: CryptoBox | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: ZatcaClient,
    private readonly worker: JobWorker,
    private readonly notify: NotifyService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.box = env.FIELD_ENCRYPTION_KEY ? new CryptoBox(env.FIELD_ENCRYPTION_KEY) : null;
  }

  onModuleInit(): void {
    this.worker.register(EXPIRY_QUEUE, async (job) => {
      const { unitId } = job.payload as { unitId: string };
      if (job.tenant_id) await this.warnExpiry(job.tenant_id, unitId);
    });
  }

  /** The environments this server may call. Empty until the platform owner opens one. */
  get environments(): ZatcaEnvironment[] {
    return this.box ? this.env.ZATCA_ENVIRONMENTS : [];
  }

  async connect(ctx: Ctx, environment: ZatcaEnvironment, otp: string): Promise<void> {
    const box = this.box;
    if (!box || !this.environments.includes(environment)) {
      throw new ConflictException({ code: 'E_INVOICING_NOT_AVAILABLE' });
    }
    const start = await this.prisma.forContext(ctx, async (tx) => {
      const t = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { countryCode: true, sector: true, city: true, buildingNo: true, street: true },
      });
      if (t.countryCode !== 'SA') throw new ConflictException({ code: 'COUNTRY_NOT_SUPPORTED' });
      await this.refuseDowngrade(tx, ctx.tenantId, environment);
      return { ...t, seller: await sellerOf(tx, ctx.tenantId) };
    });
    const { seller } = start;
    if (seller.problems.length) {
      throw new ConflictException({ code: 'SELLER_INCOMPLETE', problems: seller.problems });
    }

    const vatNumber = seller.party.vatNumber!;
    const serial = `1-Trova|2-1.0|3-${randomUUID()}`;
    const privateKeyPem = newPrivateKey();
    const csr = certificateRequest(
      {
        environment,
        commonName: `TROVA-${serial.slice(-12)}`,
        serial,
        vatNumber,
        organization: seller.party.name,
        // A VAT group (11th digit 1) names the member by its 10-digit tax number.
        organizationUnit: vatNumber[10] === '1' ? vatNumber.slice(0, 10) : 'Head Office',
        location: [start.buildingNo, start.street, start.city].join(' '),
        industry: start.sector ?? 'General',
      },
      privateKeyPem,
    );

    // Until the last answer is in, everything stays in memory: a failure leaves nothing behind.
    const target: Target = { tenantId: ctx.tenantId, environment };
    const { credentials, certificate } = await this.talk(async () => {
      const first = await this.client.complianceCertificate(target, csr, otp);
      const checking = readCertificate(certificateFromToken(first.credentials.token));
      if (!checking.publicKey.equals(publicKeyOf(privateKeyPem))) {
        throw new ZatcaRefused([{ code: 'CERTIFICATE_MISMATCH' }]);
      }
      await this.runSamples(target, first.credentials, privateKeyPem, checking, seller.party);
      const final = await this.client.productionCertificate(
        target,
        first.credentials,
        first.requestId,
      );
      const certificate = readCertificate(certificateFromToken(final.token));
      // The sandbox hands everyone the same certificate; elsewhere it must be for our key.
      if (environment !== 'sandbox' && !certificate.publicKey.equals(checking.publicKey)) {
        throw new ZatcaRefused([{ code: 'CERTIFICATE_MISMATCH' }]);
      }
      return { credentials: final, certificate };
    });

    try {
      await this.prisma.forContext(ctx, async (tx) => {
        await this.refuseDowngrade(tx, ctx.tenantId, environment);
        await tx.zatcaUnit.updateMany({ where: { isActive: true }, data: { isActive: false } });
        const unit = await tx.zatcaUnit.create({
          data: {
            tenantId: ctx.tenantId,
            environment,
            vatNumber,
            serial,
            certificate: certificate.base64,
            expiresAt: certificate.expiresAt,
            privateKeyEnc: box.encrypt(privateKeyPem),
            tokenEnc: box.encrypt(credentials.token),
            secretEnc: box.encrypt(credentials.secret),
            lastHash: FIRST_HASH,
            createdBy: ctx.userId,
          },
          select: { id: true },
        });
        await enqueue(
          tx,
          EXPIRY_QUEUE,
          { unitId: unit.id },
          { runAt: new Date(certificate.expiresAt.getTime() - EXPIRY_NOTICE_DAYS * DAY_MS) },
        );
        await writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorId: ctx.userId,
          action: 'e_invoicing.connect',
          entity: 'zatca_unit',
          entityId: unit.id,
          after: { environment, serial, expiresAt: certificate.expiresAt.toISOString() },
        });
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException({ code: 'CONNECT_BUSY' });
      }
      throw err;
    }
  }

  /** Real invoices must not start going to a test environment by accident. */
  private async refuseDowngrade(tx: TenantTx, tenantId: string, next: ZatcaEnvironment) {
    if (next === 'production' || !(await isOn(tx, tenantId, 'zatca'))) return;
    const live = await tx.zatcaUnit.count({
      where: { isActive: true, environment: 'production' },
    });
    if (live) throw new ConflictException({ code: 'SWITCH_OFF_FIRST' });
  }

  private async talk<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ZatcaRefused) {
        throw new ConflictException({ code: 'ZATCA_REFUSED', problems: err.problems });
      }
      if (err instanceof OutsideUnavailable) {
        throw new BadGatewayException({ code: 'ZATCA_UNREACHABLE' });
      }
      this.log.error(`Connecting failed: ${(err as Error).message}`);
      throw err;
    }
  }

  /** An invoice, a credit note and a debit note of each kind, all made up. */
  private async runSamples(
    target: Target,
    credentials: Credentials,
    privateKeyPem: string,
    certificate: Certificate,
    seller: Party,
  ): Promise<void> {
    const now = new Date();
    const local = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Riyadh',
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(now);
    const [date, time] = local.split(' ') as [string, string];
    const buyer: Party = {
      name: 'عميل تجريبي',
      vatNumber: seller.vatNumber === '399999999900003' ? '399999999800003' : '399999999900003',
      id: null,
      address: seller.address,
    };
    let previousHash = FIRST_HASH;
    let counter = 0;
    for (const simplified of [false, true]) {
      for (const type of ['388', '381', '383'] as const) {
        counter += 1;
        const doc: TaxDocument = {
          type,
          simplified,
          exported: false,
          number: `CHECK-${counter}`,
          uuid: randomUUID(),
          date,
          time,
          counter,
          previousHash,
          corrects: type === '388' ? null : { number: 'CHECK-1', reason: 'تجربة' },
          seller,
          buyer: simplified ? null : buyer,
          lines: [
            {
              name: 'صنف تجريبي',
              qty: '1',
              unitPrice: '100',
              net: '100',
              tax: '15',
              rate: '15',
              category: 'S',
              exemption: null,
            },
          ],
        };
        const { xml, hash } = stamp(doc, { privateKeyPem, certificate }, now);
        await this.client.check(target, credentials, {
          uuid: doc.uuid,
          hash,
          xml,
          number: doc.number,
        });
        previousHash = hash;
      }
    }
  }

  private async warnExpiry(tenantId: string, unitId: string): Promise<void> {
    await this.prisma.forTenant(tenantId, async (tx) => {
      const unit = await tx.zatcaUnit.findUnique({
        where: { id: unitId },
        select: { isActive: true, expiresAt: true },
      });
      if (!unit?.isActive) return;
      const day = unit.expiresAt.toISOString().slice(0, 10);
      await this.notify.notify(tx, tenantId, await this.notify.owners(tx, tenantId), {
        kind: 'e_invoicing.expiry',
        titleAr: 'شهادة الفوترة الإلكترونية قاربت على الانتهاء',
        titleEn: 'The e-invoicing certificate is about to expire',
        bodyAr: `تنتهي يوم ${day}. أعد الربط برمز جديد من بوابة فاتورة قبل هذا اليوم.`,
        bodyEn: `It ends on ${day}. Connect again with a new code from the Fatoora portal before then.`,
        link: '/settings/e-invoicing',
        email: true,
      });
    });
  }
}
