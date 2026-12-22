interface Reply {
  status: number;
  json: object;
}
interface Line {
  quantity: number;
  unitValue: { amountEGP: number };
  salesTotal: number;
  discount: { amount: number };
  netTotal: number;
  total: number;
  taxableItems: { amount: number; rate: number }[];
}
export interface SentDocument {
  internalID: string;
  documentType: string;
  documentTypeVersion: string;
  dateTimeIssued: string;
  taxpayerActivityCode: string;
  references?: string[];
  issuer: Record<string, unknown> & { address: Record<string, unknown> };
  receiver: Record<string, unknown>;
  invoiceLines: (Line & Record<string, unknown>)[];
  totalSalesAmount: number;
  totalDiscountAmount: number;
  netAmount: number;
  taxTotals: { amount: number }[];
  totalAmount: number;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.00002;

/** What the authority's own sums would say. Empty: they agree. */
export function sumsWrong(d: SentDocument): string[] {
  const wrong: string[] = [];
  const check = (name: string, a: number, b: number) => {
    if (!near(a, b)) wrong.push(`${name}: ${a} is not ${b}`);
  };
  const sum = (f: (l: Line) => number) => d.invoiceLines.reduce((a, l) => a + f(l), 0);
  for (const l of d.invoiceLines) {
    const [vat] = l.taxableItems;
    check('salesTotal', l.salesTotal, l.quantity * l.unitValue.amountEGP);
    check('netTotal', l.netTotal, l.salesTotal - l.discount.amount);
    check('tax', vat!.amount, (l.netTotal * vat!.rate) / 100);
    check('total', l.total, l.netTotal + vat!.amount);
  }
  check(
    'totalSalesAmount',
    d.totalSalesAmount,
    sum((l) => l.salesTotal),
  );
  check(
    'totalDiscountAmount',
    d.totalDiscountAmount,
    sum((l) => l.discount.amount),
  );
  check('netAmount', d.netAmount, d.totalSalesAmount - d.totalDiscountAmount);
  check(
    'taxTotals',
    d.taxTotals[0]!.amount,
    sum((l) => l.taxableItems[0]!.amount),
  );
  check('totalAmount', d.totalAmount, d.netAmount + d.taxTotals[0]!.amount);
  return wrong;
}

const ID = 'https://id.preprod.eta.gov.eg';
const API = 'https://api.preprod.invoicing.eta.gov.eg/api/v1.0';

/** Stands in for the Egyptian Tax Authority, built from its public documentation. */
export class FakeEta {
  requests: string[] = [];
  received: { doc: SentDocument; uuid: string; status: string }[] = [];
  /** What happens to documents once checked. */
  verdict = 'Valid';
  private replies: { path: string; reply: Reply | 'down' | 'lost' }[] = [];
  private seq = 0;

  reset(): void {
    this.requests = [];
    this.received = [];
    this.replies = [];
    this.verdict = 'Valid';
  }

  /** What the next call to this path gets. "lost": it arrives, but the answer does not. */
  next(path: string, reply: Reply | 'down' | 'lost'): void {
    this.replies.push({ path, reply });
  }

  async fetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    const url = String(input);
    const base = [ID, API].find((b) => url.startsWith(`${b}/`));
    if (!base) throw new Error(`Unexpected ${url}`);
    const path = url.slice(base.length).split('?')[0]!;
    this.requests.push(`${init!.method} ${path}`);
    const at = this.replies.findIndex((r) => path.includes(r.path));
    const reply = at < 0 ? null : this.replies.splice(at, 1)[0]!.reply;
    if (reply === 'down') throw new TypeError('fetch failed');
    const answer =
      reply && reply !== 'lost' ? reply : this.answer(path, new URL(url).searchParams, init!);
    if (reply === 'lost') throw new TypeError('socket closed');
    return new Response(JSON.stringify(answer.json), { status: answer.status });
  }

  private answer(path: string, query: URLSearchParams, init: RequestInit): Reply {
    const headers = init.headers as Record<string, string>;
    if (path === '/connect/token') {
      const form = new URLSearchParams(String(init.body));
      const good =
        form.get('grant_type') === 'client_credentials' &&
        form.get('client_id') === 'client-1' &&
        form.get('client_secret') === 'hush-hush';
      return good
        ? { status: 200, json: { access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600 } }
        : { status: 400, json: { error: 'invalid_client' } };
    }
    if (headers.Authorization !== 'Bearer tok-1') return { status: 401, json: {} };
    if (path === '/documentsubmissions') {
      const { documents } = JSON.parse(String(init.body)) as { documents: SentDocument[] };
      const doc = documents[0]!;
      const uuid = `UUID${(this.seq += 1)}`;
      this.received.push({ doc, uuid, status: 'Submitted' });
      const accepted = { uuid, longId: `LONG-${uuid}`, internalId: doc.internalID };
      return {
        status: 202,
        json: { submissionUUID: `S-${uuid}`, acceptedDocuments: [accepted], rejectedDocuments: [] },
      };
    }
    if (path === '/documents/search') {
      const from = new Date(`${query.get('issueDateFrom')}Z`);
      const to = new Date(`${query.get('issueDateTo')}Z`);
      const result = this.received
        .filter(({ doc }) => {
          const at = new Date(doc.dateTimeIssued);
          return doc.internalID === query.get('internalID') && at >= from && at <= to;
        })
        .map(({ doc, uuid, status }) => ({
          uuid,
          submissionUUID: `S-${uuid}`,
          longId: `LONG-${uuid}`,
          internalId: doc.internalID,
          status,
        }));
      return { status: 200, json: { result, metadata: { continuationToken: 'EndofResultSet' } } };
    }
    const mine = this.received.find((r) => path.includes(r.uuid));
    if (!mine) return { status: 404, json: {} };
    if (path.startsWith('/documentsubmissions/')) {
      mine.status = this.verdict;
      return { status: 200, json: { documentSummary: [{ uuid: mine.uuid, status: mine.status }] } };
    }
    return {
      status: 200,
      json: {
        validationResults: {
          status: 'Invalid',
          validationSteps: [
            { name: 'Structure', status: 'Valid' },
            {
              name: 'Codes',
              status: 'Invalid',
              error: {
                code: 'Error',
                message: 'Validation Error',
                details: [{ code: '4043', message: 'كود غير مسجل', target: 'itemCode' }],
              },
            },
          ],
        },
      },
    };
  }
}
