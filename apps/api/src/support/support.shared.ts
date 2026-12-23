import { z } from 'zod';
import type { TenantTx } from '@trova/db';

export const Body = z.string().trim().min(1).max(4000);

export const CreateTicket = z.strictObject({
  category: z.enum(['question', 'problem', 'billing', 'suggestion']),
  subject: z.string().trim().min(3).max(150),
  body: Body,
});
export const Reply = z.strictObject({ body: Body });

export interface TicketView {
  id: string;
  category: string;
  subject: string;
  status: 'open' | 'answered' | 'closed';
  createdAt: Date;
  lastMessageAt: Date;
}

export interface MessageView {
  id: string;
  fromSupport: boolean;
  body: string;
  createdAt: Date;
}

export const TICKET_SELECT = {
  id: true,
  category: true,
  subject: true,
  status: true,
  createdAt: true,
  lastMessageAt: true,
} as const;

export function messagesOf(tx: TenantTx, ticketId: string): Promise<MessageView[]> {
  return tx.supportMessage.findMany({
    where: { ticketId },
    select: { id: true, fromSupport: true, body: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}
