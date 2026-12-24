import { z } from 'zod';
import { ExpenseBody } from '../accounting/expense-voucher.js';
import { SalesLineBody } from '../sales/line-body.js';

export const KINDS = ['journal', 'expense', 'sales_invoice'] as const;
export type Kind = (typeof KINDS)[number];

const amount = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const JournalPayload = z.strictObject({
  branchId: z.string().uuid(),
  memo: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z
        .strictObject({
          accountId: z.string().uuid(),
          debit: amount.optional(),
          credit: amount.optional(),
          costCenterId: z.string().uuid().optional(),
          description: z.string().trim().max(300).optional(),
        })
        .refine(
          (l) =>
            (l.debit !== undefined) !== (l.credit !== undefined) && Number(l.debit ?? l.credit) > 0,
          'Each line has a debit or a credit above zero, not both',
        ),
    )
    .min(2)
    .max(500),
});

/** A voucher without what each occurrence brings: its date and request id. */
const ExpensePayload = ExpenseBody.omit({ requestId: true, date: true, projectId: true });

/** In the company's currency only, and without a project. */
const SalesPayload = z.strictObject({
  customerId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  memo: z.string().trim().max(500).optional(),
  lines: z.array(SalesLineBody).min(1).max(500),
});

export const PAYLOADS = {
  journal: JournalPayload,
  expense: ExpensePayload,
  sales_invoice: SalesPayload,
} as const;

export type Payloads = {
  journal: z.infer<typeof JournalPayload>;
  expense: z.infer<typeof ExpensePayload>;
  sales_invoice: z.infer<typeof SalesPayload>;
};
