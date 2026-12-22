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

export interface CheckoutPlan {
  id: string;
  nameAr: string;
  currency: string;
  billingInterval: string;
  basePrice: string;
  perUserPrice: string;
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
        trialEndsAt: true,
        currentPeriodEnd: true,
        suspendedAt: true,
        cancelledAt: true,
      },
    });
    const region = REGIONS.find((r) => r === tenant.countryCode);
    const account = region ? paymobAccount(this.env, region) : null;
    const activeUsers = await tx.membership.count({ where: { status: 'active' } });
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
      if (minSeats > maxSeats || priceCents(p, minSeats) <= 0) return [];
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
        const cents = priceCents(plan, seats);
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
          email: payer.email,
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
   * Paymob's callback. Only the signature says it is Paymob; the order it names is then found
   * by Paymob's order number, which the signature covers.
   */
  async callback(body: unknown, hmac: string): Promise<'ok' | 'bad_signature'> {
    const obj = (body as { obj?: unknown } | null)?.obj;
    const account = REGIONS.map((r) => paymobAccount(this.env, r)).find(
      (a): a is PaymobAccount => a !== null && signedBy(obj, hmac, a.hmacSecret),
    );
    if (!account) return 'bad_signature';
    // Other callbacks (saved card tokens) are not used yet.
    if ((body as { type?: unknown }).type !== 'TRANSACTION') return 'ok';
    const txn = readTransaction(obj);
    if (!txn) return 'ok';
    const tenantId = await this.tenantOfOrder(account.region, txn.orderId);
    if (tenantId) await this.settle(tenantId, account, txn, 'webhook');
    return 'ok';
  }

  private async tenantOfOrder(region: Region, providerOrderId: string): Promise<string | null> {
    const rows = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT payment_order_tenant(${region}, ${providerOrderId}) AS id`;
    return rows[0]?.id ?? null;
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
    const auth = await this.paymob(ctx.tenantId, {
      operation: 'auth_token',
      reference: id,
      url: `${account.api}/api/auth/tokens`,
      headers: {},
      body: { api_key: account.apiKey },
    });
    let answer: Record<string, unknown>;
    try {
      const res = await this.outside.call({
        tenantId: ctx.tenantId,
        provider: 'paymob',
        operation: 'transaction_inquiry',
        reference: id,
        url: `${account.api}/api/ecommerce/orders/transaction_inquiry`,
        headers: {},
        body: { auth_token: auth.token, order_id: order.providerOrderId },
        // An order nobody tried to pay has no transaction to report.
        alsoOk: [404],
      });
      answer = res.status === 404 ? {} : res.json;
    } catch (err) {
      if (!(err instanceof OutsideUnavailable)) throw err;
      throw new ServiceUnavailableException({ code: 'PAYMENT_PROVIDER_ERROR' });
    }
    const txn = readTransaction(answer);
    if (txn && txn.orderId === order.providerOrderId) {
      await this.settle(ctx.tenantId, account, txn, 'check');
    }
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

      if (txn.isRefunded || txn.isVoided) {
        // The money went back. What happens to the subscription is a person's decision.
        if (!txn.success || !(await record('refunded'))) return;
        await update({ status: 'refunded', needsReview: order.status === 'paid' });
        if (order.status === 'paid') alert('refund of a paid subscription');
        return;
      }
      // A capture, refund or void of an earlier transaction, or money only held.
      if (txn.hasParent || txn.isAuth) return;
      if (!txn.success || txn.errorOccured) {
        if (!(await record('failed'))) return;
        if (order.status === 'pending') await update({ status: 'failed' });
        return;
      }
      if (
        txn.amountCents !== Math.round(order.amount.toNumber() * 100) ||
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
    const plan = await tx.plan.findUniqueOrThrow({
      where: { id: order.planId },
      select: { modules: true, billingInterval: true },
    });
    // Paid time is added after whatever the company still has: the trial, or the paid period
    // (its grace days included, so paying late does not give them away).
    const status = effectiveStatus(sub, now);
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
