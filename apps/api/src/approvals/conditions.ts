import { compare } from '@trova/money';
import { z } from 'zod';

/** Facts a document hands over when it asks for approval. */
export interface ApprovalFacts {
  amount?: string;
  currency?: string;
  branchId?: string;
}

const decimal = z.string().regex(/^-?\d{1,14}(\.\d{1,6})?$/);

export const Condition = z.discriminatedUnion('field', [
  z.strictObject({
    field: z.literal('amount'),
    op: z.enum(['gt', 'gte', 'lt', 'lte', 'eq']),
    value: decimal,
  }),
  z.strictObject({
    field: z.literal('branchId'),
    op: z.literal('in'),
    value: z.array(z.string().uuid()).min(1).max(100),
  }),
  z.strictObject({
    field: z.literal('currency'),
    op: z.literal('in'),
    value: z
      .array(z.string().regex(/^[A-Z]{3}$/))
      .min(1)
      .max(20),
  }),
]);
export type Condition = z.infer<typeof Condition>;

export const FactsSchema = z.strictObject({
  amount: decimal.optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  branchId: z.string().uuid().optional(),
});

/** All conditions must hold. A missing fact never matches its condition. */
export function matches(conditions: Condition[], facts: ApprovalFacts): boolean {
  return conditions.every((c) => {
    switch (c.field) {
      case 'amount': {
        if (facts.amount === undefined) return false;
        const r = compare(facts.amount, c.value);
        return { gt: r > 0, gte: r >= 0, lt: r < 0, lte: r <= 0, eq: r === 0 }[c.op];
      }
      case 'branchId':
        return facts.branchId !== undefined && c.value.includes(facts.branchId);
      case 'currency':
        return facts.currency !== undefined && c.value.includes(facts.currency);
    }
  });
}
