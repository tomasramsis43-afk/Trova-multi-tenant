import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { captureMessage } from '@sentry/nestjs';
import { Prisma, type TenantTx } from '@trova/db';
import { randomUUID } from 'node:crypto';
import { effectiveStatus } from '../billing/subscription-status.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { OutsideCallService, OutsideUnavailable } from '../integrations/outside-call.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import {
  claimsPayment,
  isWellFormed,
  mayPay,
  paymobAccount,
  REGION_CURRENCY,
  REGIONS,
  readTransaction,
  signedBy,
  type PaymobAccount,
  type Region,
  type Transaction,
} from './paymob.js';
import { addMonths, monthsOf, priceCents } from './pricing.js';
import { isReservedEmail } from '../auth/staff.js';

export interface CheckoutPlan {
  id: string;
  nameAr: string;
  currency: string;
  billingInterval: string;
  basePrice: string;
  perUserPrice: string;
  discountPercent: string;
  includedUsers: number;
  minSeats: number;
  maxSeats: number;
}

export interface PaymentRow {
  id: string;
  amount: string;
  currency: string;
  seats: number;
  status: string;
  isTest: boolean;
  needsReview: boolean;
  createdAt: Date;
  paidAt: Date | null;
}

export interface CheckoutOptions {
  /** Card payment is set up for this company's country and offered to it. */
  available: boolean;
  test: boolean;
  /** Why nothing can be bought right now, when payment is available. */
  blocked: 'CONTACT_SUPPORT' | null;
  plans: CheckoutPlan[];
  payments: PaymentRow[];
}

const MAX_SEATS = 10_000;
const HOUR = 60 * 60 * 1000;
const PAYMENT_SELECT = {
  id: true,
  amount: true,
  currency: true,
  seats: true,
  status: true,
  isTest: true,
  needsReview: true,
  createdAt: true,
  paidAt: true,
} as const;

export const paymentRow = (p: {
  id: string;
  amount: Prisma.Decimal;
  currency: string;
  seats: number;
  status: string;
  isTest: boolean;
  needsReview: boolean;
  createdAt: Date;
  paidAt: Date | null;
}): PaymentRow => ({ ...p, amount: p.amount.toFixed(2) });

interface Ctx {
  tenantId: string;
  userId: string;
}

@Injectable()
export class PaymentsService {
  private warnedAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outside: OutsideCallService,
    private readonly notifier: NotifyService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** The company's country, subscription and the account that would take its money. */
  private async situation(tx: TenantTx, tenantId: string) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { countryCode: true, legalName: true },
    });
    const sub = await tx.subscription.findUniqueOrThrow({
      where: { tenantId },
      select: {
        status: true,
        planId: true,
        userLimit: true,
        discountPercent: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        suspendedAt: true,
        cancelledAt: true,
      },
    });
    const region = REGIONS.find((r) => r === tenant.countryCode);
    const account = region ? paymobAccount(this.env, region) : null;
    const activeUsers = await tx.membership.count({ where: { status: 'active', expiresAt: null } });
    return {
      tenant,
      sub,
      account: account && mayPay(this.env, account, tenantId) ? account : null,
      activeUsers,
    };
  }

  /**
   * What may be bought. While a paid period is running only that same plan can be renewed
   * (with the same users), so nothing has to be priced pro rata. A company that Trova staff
   * suspended or cancelled talks to support instead.
   */
  private async offers(tx: TenantTx, s: Awaited<ReturnType<PaymentsService['situation']>>) {
    const { sub, account, activeUsers } = s;
    if (!account) return { blocked: null, plans: [] as CheckoutPlan[] };
    if (sub.status === 'suspended' || sub.status === 'cancelled') {
      return { blocked: 'CONTACT_SUPPORT' as const, plans: [] };
    }
    const running = effectiveStatus(sub) === 'active';
    const plans = await tx.plan.findMany({
      where: {
        isActive: true,
        countryCode: account.region,
        currency: REGION_CURRENCY[account.region],
        ...(running ? { id: sub.planId ?? randomUUID() } : {}),
      },
      orderBy: { basePrice: 'asc' },
    });
    const offered = plans.flatMap((p): CheckoutPlan[] => {
      let minSeats = Math.max(p.includedUsers, activeUsers);
      let maxSeats = p.maxUsers ?? MAX_SEATS;
      if (running && sub.userLimit !== null) minSeats = maxSeats = sub.userLimit;
      if (minSeats > maxSeats || priceCents(p, minSeats, sub.discountPercent) <= 0) return [];
      return [
        {
          id: p.id,
          nameAr: p.nameAr,
          currency: p.currency,
          billingInterval: p.billingInterval,
          basePrice: p.basePrice.toFixed(2),
          perUserPrice: p.perUserPrice.toFixed(2),
          includedUsers: p.includedUsers,
          minSeats,
          maxSeats,
          discountPercent: sub.discountPercent.toFixed(),
        },
      ];
    });
    // A running period whose plan can no longer be sold is renewed by hand.
    const blocked = running && offered.length === 0 ? ('CONTACT_SUPPORT' as const) : null;
    return { blocked, plans: offered };
  }

  async options(ctx: Ctx): Promise<CheckoutOptions> {
    return this.prisma.forContext(ctx, async (tx) => {
      const s = await this.situation(tx, ctx.tenantId);
      const payments = await tx.paymentOrder.findMany({
        // A payment that was opened and left is not history.
        where: { OR: [{ status: { not: 'pending' } }, { providerOrderId: { not: null } }] },
        select: PAYMENT_SELECT,
        orderBy: { createdAt: 'desc' },
        take: 10,
      });
      return {
        available: s.account !== null,
        test: s.account?.isTest ?? false,
        ...(await this.offers(tx, s)),
        payments: payments.map(paymentRow),
      };
    });
  }

  /** Creates the order, asks Paymob for a payment page and returns its address. */
  async checkout(ctx: Ctx, planId: string, seats: number): Promise<{ url: string }> {
    const { account, orderId, cents, currency, planName, payer, company } =
      await this.prisma.forContext(ctx, async (tx) => {
        const s = await this.situation(tx, ctx.tenantId);
        if (!s.account) throw new ConflictException({ code: 'PAYMENT_UNAVAILABLE' });
        const offers = await this.offers(tx, s);
        if (offers.blocked) throw new ConflictException({ code: 'PAYMENT_CONTACT_SUPPORT' });
        const offer = offers.plans.find((p) => p.id === planId);
        if (!offer) throw new BadRequestException({ code: 'PLAN_NOT_FOUND' });
        if (seats < offer.minSeats || seats > offer.maxSeats) {
          throw new BadRequestException({ code: 'SEATS_INVALID' });
        }
        const plan = await tx.plan.findUniqueOrThrow({ where: { id: planId } });
        const cents = priceCents(plan, seats, s.sub.discountPercent);
        const order = await tx.paymentOrder.create({
          data: {
            tenantId: ctx.tenantId,
            planId,
            seats,
            amount: new Prisma.Decimal(cents).dividedBy(100),
            currency: plan.currency,
            region: s.account.region,
            isTest: s.account.isTest,
            createdBy: ctx.userId,
          },
          select: { id: true },
        });
        const user = await tx.user.findUniqueOrThrow({
          where: { id: ctx.userId },
          select: { email: true, phone: true },
        });
        return {
          account: s.account,
          orderId: order.id,
          cents,
          currency: plan.currency,
          planName: plan.nameEn,
          payer: user,
          company: s.tenant.legalName,
        };
      });

    // Accounts have no person's name, so the company's is sent.
    const [first, ...rest] = company.trim().split(/\s+/);
    const answer = await this.paymob(ctx.tenantId, {
      operation: 'create_intention',
      reference: orderId,
      url: `${account.api}/v1/intention/`,
      headers: { Authorization: `Token ${account.secretKey}` },
      body: {
        amount: cents,
        currency,
        payment_methods: account.integrationIds,
        items: [{ name: planName.slice(0, 50), amount: cents, quantity: 1 }],
        billing_data: {
          first_name: first,
          last_name: rest.join(' ') || first,
          email: isReservedEmail(payer.email) ? 'NA' : payer.email,
          // Required by Paymob.
          phone_number: payer.phone || 'NA',
        },
        special_reference: orderId,
        expiration: 3600,
        // Through the web address, which forwards /v1/* to this server.
        notification_url: `${this.env.WEB_ORIGIN}/v1/payments/paymob/webhook`,
        redirection_url: `${this.env.WEB_ORIGIN}/settings/subscription?payment=return`,
      },
    });
    const providerOrderId = String(answer.intention_order_id ?? '');
    const clientSecret = answer.client_secret;
    if (!providerOrderId || typeof clientSecret !== 'string' || !clientSecret) {
      throw new ServiceUnavailableException({ code: 'PAYMENT_PROVIDER_ERROR' });
    }
    await this.prisma.forContext(ctx, (tx) =>
      tx.paymentOrder.update({
        where: { id: orderId },
        data: { providerOrderId },
        select: { id: true },
      }),
    );
    const query = new URLSearchParams({ publicKey: account.publicKey, clientSecret });
    return { url: `${account.checkout}?${query}` };
  }

  private async paymob(
    tenantId: string,
    request: {
      operation: string;
      reference: string;
      url: string;
      headers: Record<string, string>;
      body: unknown;
    },
  ): Promise<Record<string, unknown>> {
    try {
      const res = await this.outside.call({ tenantId, provider: 'paymob', ...request });
      if (res.status < 300) return res.json;
    } catch (err) {
      if (!(err instanceof OutsideUnavailable)) throw err;
    }
    throw new ServiceUnavailableException({ code: 'PAYMENT_PROVIDER_ERROR' });
  }

  /**
   * Paymob's callback. The signature says it is worth looking at; a payment is then taken
   * from what Paymob itself answers about the order, never from what was posted here.
   */
  async callback(body: unknown, hmac: string): Promise<'ok' | 'bad_signature'> {
    const obj = (body as { obj?: unknown } | null)?.obj;
    const accounts = REGIONS.map((r) => paymobAccount(this.env, r)).filter((a) => a !== null);
    const account = accounts.find((a) => signedBy(obj, hmac, a.hmacSecret));
    const isTransaction = (body as { type?: unknown } | null)?.type === 'TRANSACTION';
    if (!account || (isTransaction && !isWellFormed(obj))) {
      // A wrong HMAC secret would otherwise lose every payment without a word.
      if (accounts.length > 0 && Date.now() - this.warnedAt > HOUR) {
        this.warnedAt = Date.now();
        captureMessage(`Paymob callback refused: ${account ? 'shape' : 'signature'}`, 'warning');
      }
      return 'bad_signature';
    }
    // Other callbacks (saved card tokens) are not used yet.
    if (!isTransaction) return 'ok';
    const txn = readTransaction(obj);
    if (!txn) return 'ok';
    const rows = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT payment_order_tenant(${account.region}, ${txn.orderId}) AS id`;
    const tenantId = rows[0]?.id;
    if (!tenantId) return 'ok';
    if (!claimsPayment(txn)) {
      await this.settle(tenantId, account, txn, 'webhook');
      return 'ok';
    }
    // Unreachable Paymob answers 503 here; the sweep and the check button try again.
    const confirmed = await this.inquire(tenantId, account, txn.orderId, txn.orderId);
    if (confirmed) await this.settle(tenantId, account, confirmed, 'webhook');
    // Paymob answers with the order's last transaction. When that is not the one announced,
    // money may have moved that nothing here counts: a person has to look.
    if (!confirmed || !claimsPayment(confirmed) || confirmed.id !== txn.id) {
      await this.prisma.forTenant(tenantId, (tx) =>
        tx.paymentOrder.updateMany({
          where: { region: account.region, providerOrderId: txn.orderId },
          data: { needsReview: true },
        }),
      );
      captureMessage(`Paymob callback not confirmed: order ${txn.orderId}`, 'warning');
    }
    return 'ok';
  }

  /** How Paymob says the order stands: its last transaction, if it has one. */
  private async inquire(
    tenantId: string,
    account: PaymobAccount,
    providerOrderId: string,
    reference: string,
  ): Promise<Transaction | null> {
    const auth = await this.paymob(tenantId, {
      operation: 'auth_token',
      reference,
      url: `${account.api}/api/auth/tokens`,
      headers: {},
      body: { api_key: account.apiKey },
    });
    let answer: Record<string, unknown>;
    try {
      const res = await this.outside.call({
        tenantId,
        provider: 'paymob',
        operation: 'transaction_inquiry',
        reference,
        url: `${account.api}/api/ecommerce/orders/transaction_inquiry`,
        headers: {},
        body: { auth_token: auth.token, order_id: providerOrderId },
        // An order nobody tried to pay has no transaction to report.
        alsoOk: [404],
      });
      if (res.status >= 300 && res.status !== 404) {
        throw new ServiceUnavailableException({ code: 'PAYMENT_PROVIDER_ERROR' });
      }
      answer = res.status === 404 ? {} : res.json;
    } catch (err) {
      if (!(err instanceof OutsideUnavailable)) throw err;
      throw new ServiceUnavailableException({ code: 'PAYMENT_PROVIDER_ERROR' });
    }
    const txn = readTransaction(answer);
    return txn && txn.orderId === providerOrderId ? txn : null;
  }

  /** For a callback that never arrived: ask Paymob how the order ended. */
  async check(ctx: Ctx, id: string): Promise<{ status: string }> {
    const order = await this.prisma.forContext(ctx, (tx) =>
      tx.paymentOrder.findUnique({
        where: { id },
        select: { status: true, region: true, providerOrderId: true },
      }),
    );
    if (!order) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
    const account = paymobAccount(this.env, order.region as Region);
    if (!account || !order.providerOrderId) return { status: order.status };
    const txn = await this.inquire(ctx.tenantId, account, order.providerOrderId, id);
    if (txn) await this.settle(ctx.tenantId, account, txn, 'check');
    const after = await this.prisma.forContext(ctx, (tx) =>
      tx.paymentOrder.findUniqueOrThrow({ where: { id }, select: { status: true } }),
    );
    return { status: after.status };
  }

  /** Applies one transaction to its order, once, whatever order the news arrives in. */
  private async settle(
    tenantId: string,
    account: PaymobAccount,
    txn: Transaction,
    via: 'webhook' | 'check',
  ): Promise<void> {
    if (txn.pending) return;
    await this.prisma.forTenant(tenantId, async (tx) => {
      // One settlement at a time for a company.
      await tx.$queryRaw`SELECT 1 FROM subscriptions WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
      const order = await tx.paymentOrder.findUnique({
        where: {
          region_providerOrderId: { region: account.region, providerOrderId: txn.orderId },
        },
      });
      if (!order) return;
      const record = async (kind: string): Promise<boolean> => {
        const made = await tx.paymentEvent.createMany({
          data: [
            {
              tenantId,
              orderId: order.id,
              transactionId: txn.id,
              kind,
              amountCents: BigInt(txn.amountCents),
              via,
            },
          ],
          skipDuplicates: true,
        });
        return made.count === 1;
      };
      const update = (data: Prisma.PaymentOrderUpdateInput) =>
        tx.paymentOrder.update({ where: { id: order.id }, data, select: { id: true } });
      const alert = (what: string) =>
        captureMessage(`Paymob ${what}: payment order ${order.id}`, 'warning');

      const cents = Math.round(order.amount.toNumber() * 100);
      if (txn.isRefunded || txn.isVoided) {
        // The money went back, in whole or in part. A person decides about the subscription.
        if (!txn.success || !(await record('refunded'))) return;
        const partial = !txn.isVoided && txn.refundedCents !== null && txn.refundedCents < cents;
        await update({ needsReview: true, ...(partial ? {} : { status: 'refunded' }) });
        alert('refund or void');
        return;
      }
      // A refund, void or capture that Paymob reports as its own transaction.
      if (txn.hasParent) {
        if (txn.success && (await record('child'))) {
          await update({ needsReview: true });
          alert('follow-up transaction (refund, void or capture)');
        }
        return;
      }
      // Money only held.
      if (txn.isAuth) return;
      if (!txn.success || txn.errorOccured) {
        if (!(await record('failed'))) return;
        if (order.status === 'pending') await update({ status: 'failed' });
        return;
      }
      if (
        txn.amountCents !== cents ||
        txn.currency !== order.currency ||
        !account.integrationIds.includes(txn.integrationId)
      ) {
        if (await record('mismatch')) {
          await update({ needsReview: true });
          alert('payment that does not match its order');
        }
        return;
      }
      if (order.status === 'refunded') return;
      if (order.status === 'paid') {
        if (order.transactionId !== txn.id && (await record('duplicate'))) {
          await update({ needsReview: true });
          alert('second payment of one order');
        }
        return;
      }
      // One transaction pays one order, ever.
      const used = await tx.paymentOrder.count({
        where: { region: order.region, transactionId: txn.id },
      });
      if (used > 0) return;
      if (!(await record('paid'))) return;
      await this.activate(tx, tenantId, order, txn.id, update);
    });
  }

  private async activate(
    tx: TenantTx,
    tenantId: string,
    order: { id: string; planId: string; seats: number; createdBy: string },
    transactionId: string,
    update: (data: Prisma.PaymentOrderUpdateInput) => Promise<unknown>,
  ): Promise<void> {
    const now = new Date();
    const paid = { status: 'paid', transactionId, paidAt: now } as const;
    const sub = await tx.subscription.findUniqueOrThrow({
      where: { tenantId },
      select: {
        status: true,
        planId: true,
        userLimit: true,
        trialEndsAt: true,
        currentPeriodEnd: true,
        suspendedAt: true,
        cancelledAt: true,
      },
    });
    const owners = await this.notifier.owners(tx, tenantId);
    // Staff stopped this company after the payment page was opened: they decide.
    if (sub.status === 'suspended' || sub.status === 'cancelled') {
      await update({ ...paid, needsReview: true });
      captureMessage(`Paymob payment for a stopped company: order ${order.id}`, 'warning');
      return;
    }
    const status = effectiveStatus(sub, now);
    // The rule offers() applies, again: another payment page may have been paid meanwhile.
    if (
      status === 'active' &&
      sub.status !== 'trialing' &&
      (sub.planId !== order.planId || (sub.userLimit !== null && sub.userLimit !== order.seats))
    ) {
      await update({ ...paid, needsReview: true });
      captureMessage(`Paymob payment for a different plan: order ${order.id}`, 'warning');
      return;
    }
    const plan = await tx.plan.findUniqueOrThrow({
      where: { id: order.planId },
      select: { modules: true, billingInterval: true },
    });
    // Paid time is added after whatever the company still has: the trial, or the paid period
    // (its grace days included, so paying late does not give them away).
    let from = now;
    if (sub.status === 'trialing') {
      if (status === 'trialing' && sub.trialEndsAt) from = sub.trialEndsAt;
    } else if ((status === 'active' || status === 'past_due') && sub.currentPeriodEnd) {
      from = sub.currentPeriodEnd;
    }
    const periodEnd = addMonths(from, monthsOf(plan.billingInterval));
    await tx.subscription.update({
      where: { tenantId },
      data: {
        status: 'active',
        planId: order.planId,
        currentPeriodEnd: periodEnd,
        userLimit: order.seats,
        suspendedAt: null,
        cancelledAt: null,
      },
      select: { id: true },
    });
    await tx.tenantModule.deleteMany({ where: { tenantId } });
    await tx.tenantModule.createMany({
      data: plan.modules.map((moduleKey) => ({ tenantId, moduleKey })),
    });
    await tx.tenant.update({
      where: { id: tenantId },
      data: { status: 'active' },
      select: { id: true },
    });
    await update({ ...paid, periodEnd });
    await tx.subscriptionEvent.create({
      data: {
        tenantId,
        action: 'payment',
        fromStatus: sub.status,
        toStatus: 'active',
        planId: order.planId,
        periodEnd,
        reason: 'دفع إلكتروني',
        paymentRef: `paymob:${transactionId}`,
        actorId: order.createdBy,
      },
      select: { id: true },
    });
    await this.notifier.notify(tx, tenantId, owners, {
      kind: 'subscription.payment',
      titleAr: 'استلمنا دفعتك وتم تفعيل اشتراكك',
      titleEn: 'Payment received, your subscription is active',
      link: '/settings/subscription',
      email: true,
    });
  }
}
