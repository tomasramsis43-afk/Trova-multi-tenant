export interface Ticket {
  id: string;
  category: string;
  subject: string;
  status: 'open' | 'answered' | 'closed';
  createdAt: string;
  lastMessageAt: string;
}

export interface TicketMessage {
  id: string;
  fromSupport: boolean;
  body: string;
  createdAt: string;
}

export type TicketDetail = Ticket & { messages: TicketMessage[] };

export const CATEGORIES: Record<string, string> = {
  question: 'سؤال',
  problem: 'مشكلة في البرنامج',
  billing: 'الاشتراك والدفع',
  suggestion: 'اقتراح',
};

export const STATUS: Record<Ticket['status'], { label: string; badge: string }> = {
  open: { label: 'بانتظار الدعم', badge: 'is-warn' },
  answered: { label: 'تم الرد', badge: 'is-ok' },
  closed: { label: 'مغلقة', badge: '' },
};
