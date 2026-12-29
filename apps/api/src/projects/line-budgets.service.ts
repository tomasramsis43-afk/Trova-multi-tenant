import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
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

interface Share {
  journalLineId: string;
  contractLineId: string;
  amount: string;
  mirrored: boolean;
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
        costs: own.map((s) => ({
          ...shown(byId.get(s.journalLineId)!, s.amount),
          mirrored: s.mirrored,
        })),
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

  /** The project's expense lines in posted entries, as `projectFinance` counts its cost. */
  private costLines(tx: TenantTx, projectId: string) {
    return tx.$queryRaw<CostLine[]>`
      SELECT l.id, e.date, e.number, e.memo, a.name_ar AS account,
             (l.debit_base - l.credit_base)::text AS amount
        FROM projects p
        JOIN journal_lines l ON l.cost_center_id = p.cost_center_id
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN accounts a ON a.id = l.account_id
       WHERE p.id = ${projectId}::uuid AND e.status IN ('posted', 'reversed')
         AND a.type = 'expense' AND l.debit_base <> l.credit_base
       ORDER BY e.date, e.number, l.line_no`;
  }

  /**
   * What is on the items. An entry that reverses another (`reversal_of_id`) takes the same shares
   * back, line for line, without anyone putting them there.
   */
  private shares(tx: TenantTx, projectId: string) {
    const own = Prisma.sql`c.project_id = ${projectId}::uuid`;
    return tx.$queryRaw<Share[]>`
      SELECT c.journal_line_id AS "journalLineId", c.contract_line_id AS "contractLineId",
             c.amount::text AS amount, false AS mirrored
        FROM project_line_costs c WHERE ${own}
      UNION ALL
      SELECT r.id, c.contract_line_id, (-c.amount)::text, true
        FROM project_line_costs c
        JOIN journal_lines o ON o.id = c.journal_line_id
        JOIN journal_entries re ON re.reversal_of_id = o.entry_id
                               AND re.status IN ('posted', 'reversed')
        JOIN journal_lines r ON r.entry_id = re.id AND r.line_no = o.line_no
                            AND r.account_id = o.account_id
       WHERE ${own}`;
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
