import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { day, lockProject } from './projects.service.js';

const abs = (v: string) => v.replace(/^-/, '');

interface Ctx {
  tenantId: string;
  userId: string;
}

interface CostLine {
  id: string;
  date: Date;
  number: string | null;
  memo: string | null;
  account: string;
  amount: string;
}

/**
 * Each contract item's budget (quantity × expected unit cost) against what was spent on it. The
 * spending is the project's own expense journal lines, whatever document made them; each one, or a
 * part of it, is put on an item. A material issue from stock is put there as it posts.
 */
@Injectable()
export class LineBudgetsService {
  async overview(tx: TenantTx, tenantId: string, projectId: string) {
    const contract = await tx.projectContractLine.findMany({
      where: { projectId },
      orderBy: { lineNo: 'asc' },
    });
    const costs = await this.costLines(tx, projectId);
    const shares = await this.shares(tx, projectId);
    const currency = await this.currency(tx, tenantId);
    const byId = new Map(costs.map((c) => [c.id, c]));
    const shown = (c: CostLine, amount: string) => ({
      journalLineId: c.id,
      date: day(c.date),
      number: c.number,
      memo: c.memo,
      account: c.account,
      amount,
    });

    const lines = contract.map((l) => {
      const own = shares.filter((s) => s.contractLineId === l.id && byId.has(s.journalLineId));
      const actual = add('0', ...own.map((s) => s.amount));
      const budget = l.unitCost
        ? add(roundToCurrency(mul(l.qty.toFixed(), l.unitCost.toFixed()), currency))
        : null;
      return {
        id: l.id,
        description: l.description,
        qty: l.qty.toFixed(),
        unitCost: l.unitCost?.toFixed() ?? null,
        budget,
        actual,
        remaining: budget && sub(budget, actual),
        costs: own.map((s) => shown(byId.get(s.journalLineId)!, s.amount)),
      };
    });
    const unallocated = costs.flatMap((c) => {
      const left = sub(
        c.amount,
        add('0', ...shares.filter((s) => s.journalLineId === c.id).map((s) => s.amount)),
      );
      return isZero(left) ? [] : [shown(c, left)];
    });
    return {
      lines,
      unallocated,
      totals: {
        budget: add('0', ...lines.map((l) => l.budget ?? '0')),
        actual: add('0', ...lines.map((l) => l.actual)),
        unallocated: add('0', ...unallocated.map((u) => u.amount)),
      },
    };
  }

  /** Our own estimate, not the client's contract: a change order does not lock it. */
  async setUnitCost(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    lineId: string,
    unitCost: string | null,
  ): Promise<void> {
    await lockProject(tx, projectId, 'update');
    const { count } = await tx.projectContractLine.updateMany({
      where: { id: lineId, projectId },
      data: { unitCost },
    });
    if (!count) throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
    await this.audit(tx, ctx, 'projects.budget.update', projectId, { lineId, unitCost });
  }

  async allocate(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    input: { journalLineId: string; contractLineId: string; amount?: string },
  ): Promise<void> {
    await lockProject(tx, projectId, 'update');
    const { journalLineId, contractLineId } = input;
    if (!(await tx.projectContractLine.count({ where: { id: contractLineId, projectId } }))) {
      throw new BadRequestException({ code: 'CONTRACT_LINE_NOT_FOUND' });
    }
    const cost = (await this.costLines(tx, projectId)).find((c) => c.id === journalLineId);
    if (!cost) throw new BadRequestException({ code: 'COST_NOT_FOUND' });
    const taken = add(
      '0',
      ...(await this.shares(tx, projectId))
        .filter((s) => s.journalLineId === journalLineId)
        .map((s) => s.amount),
    );
    const left = sub(cost.amount, taken);
    // Typed without a sign: a credit (a return) is shared out as a credit.
    const typed = input.amount ?? abs(left);
    const amount = compare(left, '0') < 0 ? sub('0', typed) : typed;
    if (isZero(amount) || compare(abs(amount), abs(left)) > 0) {
      throw new ConflictException({ code: 'COST_OVER_AMOUNT' });
    }
    const where = { contractLineId, journalLineId };
    const old = await tx.projectLineCost.findFirst({ where });
    if (old) {
      await tx.projectLineCost.update({
        where: { id: old.id },
        data: { amount: add(old.amount.toFixed(), amount) },
        select: { id: true },
      });
    } else {
      await tx.projectLineCost.create({
        data: { ...where, tenantId: ctx.tenantId, projectId, amount, createdBy: ctx.userId },
        select: { id: true },
      });
    }
    await this.audit(tx, ctx, 'projects.cost.allocate', projectId, { ...where, amount });
  }

  async unallocate(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    input: { journalLineId: string; contractLineId: string },
  ): Promise<void> {
    await lockProject(tx, projectId, 'update');
    const { count } = await tx.projectLineCost.deleteMany({ where: { ...input, projectId } });
    if (!count) throw new BadRequestException({ code: 'COST_NOT_FOUND' });
    await this.audit(tx, ctx, 'projects.cost.unallocate', projectId, input);
  }

  // ---------- internals ----------

  /**
   * The project's expense lines that stand. A reversed entry and the one reversing it cancel out,
   * so both are left out, with whatever was on an item from either.
   */
  private costLines(tx: TenantTx, projectId: string) {
    return tx.$queryRaw<CostLine[]>`
      SELECT l.id, e.date, e.number, e.memo, a.name_ar AS account,
             (l.debit_base - l.credit_base)::text AS amount
        FROM projects p
        JOIN journal_lines l ON l.cost_center_id = p.cost_center_id
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN accounts a ON a.id = l.account_id
       WHERE p.id = ${projectId}::uuid AND e.status = 'posted' AND e.reversal_of_id IS NULL
         AND a.type = 'expense' AND l.debit_base <> l.credit_base
         AND NOT EXISTS (
           SELECT 1 FROM stock_adjustment_reversals r
             JOIN stock_adjustments s ON s.id = r.adjustment_id
            WHERE e.id IN (r.journal_entry_id, s.journal_entry_id))
       ORDER BY e.date, e.number, l.line_no`;
  }

  private async shares(tx: TenantTx, projectId: string) {
    const rows = await tx.projectLineCost.findMany({ where: { projectId } });
    return rows.map((r) => ({
      journalLineId: r.journalLineId,
      contractLineId: r.contractLineId,
      amount: r.amount.toFixed(),
    }));
  }

  private async currency(tx: TenantTx, tenantId: string): Promise<string> {
    return (
      await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { baseCurrency: true },
      })
    ).baseCurrency;
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, projectId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project',
      entityId: projectId,
      after,
    });
  }
}
