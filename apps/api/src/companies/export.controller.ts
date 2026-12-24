import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { requireOwnerMfa } from '../authz/owner-mfa.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES, WIDE_TABLES } from './export-tables.js';

export const EXPORT_PAGE = 1000;
const WIDE_PAGE = 100;

const PageQuery = z.strictObject({
  /** The `next` of the previous page: the key of its last row. */
  after: z.string().max(2000).optional(),
});
const Cursor = z.array(z.string().max(200)).max(8);

/** The members' email addresses live outside the company's own tables. */
const MEMBERS = 'members_users';

interface Source {
  columns: string[];
  /** The primary key, without the company: what a page resumes from. */
  key: { name: string; type: string }[];
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * The company's data as it is stored, for the company to keep. Reading stays open after the trial
 * or subscription ends (docs/SUBSCRIPTIONS.md).
 */
@Controller('company/export')
@UseGuards(SessionGuard, PermissionGuard)
export class ExportController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private async tables(tx: TenantTx): Promise<string[]> {
    const rows = await tx.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       ORDER BY 1`;
    return rows.map((r) => r.name).filter((t) => !EXCLUDED_TABLES.includes(t));
  }

  private async source(tx: TenantTx, table: string): Promise<Source> {
    const columns = await tx.$queryRaw<{ name: string }[]>`
      SELECT a.attname AS name
        FROM pg_attribute a
       WHERE a.attrelid = ${`public.${table}`}::regclass AND a.attnum > 0 AND NOT a.attisdropped
         AND has_column_privilege(a.attrelid, a.attnum, 'SELECT')
       ORDER BY a.attnum`;
    const key = await tx.$queryRaw<Source['key']>`
      SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = ${`public.${table}`}::regclass AND i.indisprimary
       ORDER BY array_position(i.indkey::int2[], a.attnum)`;
    const hidden = ['tenant_id', ...(EXCLUDED_COLUMNS[table] ?? [])];
    const shown = columns.map((c) => c.name).filter((c) => !hidden.includes(c));
    return { columns: shown, key: key.filter((k) => shown.includes(k.name)) };
  }

  /** The whole company leaves in one file, so only its owner, with two-step sign-in on, may. */
  private ownerOnly(req: AuthzRequest): void {
    if (!req.grants?.isOwner) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
  }

  private async record(tx: TenantTx, req: AuthzRequest, table: string): Promise<void> {
    const tenantId = req.auth!.tenantId!;
    await writeAudit(tx, {
      tenantId,
      actorId: req.auth!.userId,
      action: 'company.export',
      entity: 'tenant',
      entityId: tenantId,
      after: { table },
    });
  }

  /** The list of files the export is made of. */
  @Get()
  @RequirePermission('company.settings.manage')
  async list(@Req() req: AuthzRequest) {
    this.ownerOnly(req);
    return this.inTenant(req, async (tx) => {
      await requireOwnerMfa(tx, req);
      return { tables: ['company', MEMBERS, ...(await this.tables(tx))] };
    });
  }

  /** One page of one table, every value as text so amounts keep all their digits. */
  @Get(':table')
  @RequirePermission('company.settings.manage')
  async page(
    @Req() req: AuthzRequest,
    @Param('table') table: string,
    @Query(new ZodPipe(PageQuery)) q: z.infer<typeof PageQuery>,
  ) {
    this.ownerOnly(req);
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await requireOwnerMfa(tx, req);
      let from: string;
      let company = 't.tenant_id';
      let source: Source;
      if (table === 'company') {
        source = await this.source(tx, 'tenants');
        [from, company] = ['tenants AS t', 't.id'];
      } else if (table === MEMBERS) {
        source = {
          columns: ['user_id', 'email', 'status'],
          key: [{ name: 'user_id', type: 'uuid' }],
        };
        from = `(SELECT m.tenant_id, m.user_id, u.email, m.status
                   FROM memberships m JOIN users u ON u.id = m.user_id) AS t`;
      } else {
        // Only a name the schema itself returned ever reaches the SQL text.
        if (!(await this.tables(tx)).includes(table)) {
          throw new NotFoundException({ code: 'EXPORT_TABLE_NOT_FOUND' });
        }
        source = await this.source(tx, table);
        from = `${quote(table)} AS t`;
      }
      const after = q.after === undefined ? [] : this.cursor(q.after, source.key.length);
      // Every page is recorded, so the data cannot be read without a trace.
      await this.record(tx, req, table);

      const limit = WIDE_TABLES.includes(table) ? WIDE_PAGE : EXPORT_PAGE;
      const keys = source.key.map((k) => `t.${quote(k.name)}`).join(', ');
      const values = source.key.map((k, i) => `$${i + 2}::${k.type}`).join(', ');
      const resume = after.length > 0 ? ` AND (${keys}) > (${values})` : '';
      // A table keyed by the company alone has one row per company.
      const order = keys ? ` ORDER BY ${keys}` : '';
      const select = source.columns.map((c) => `t.${quote(c)}::text AS ${quote(c)}`).join(', ');
      // The company is named in the query as well as by row level security.
      const rows = await tx.$queryRawUnsafe<Record<string, string | null>[]>(
        `SELECT ${select} FROM ${from} WHERE ${company} = $1::uuid${resume}${order}
          LIMIT ${limit}`,
        tenantId,
        ...after,
      );
      const last = rows.length === limit && source.key.length > 0 ? rows[rows.length - 1] : null;
      return {
        columns: source.columns,
        rows: rows.map((r) => source.columns.map((c) => r[c] ?? null)),
        next: last ? JSON.stringify(source.key.map((k) => last[k.name])) : null,
      };
    });
  }

  private cursor(text: string, length: number): string[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const values = Cursor.safeParse(parsed);
    if (!values.success || values.data.length !== length) {
      throw new BadRequestException({ code: 'EXPORT_CURSOR_INVALID' });
    }
    return values.data;
  }
}
