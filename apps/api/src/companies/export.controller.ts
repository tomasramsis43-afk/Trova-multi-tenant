import { Controller, Get, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES } from './export-tables.js';

export const EXPORT_PAGE = 1000;

const PageQuery = z.strictObject({
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
});

/** The members' email addresses live outside the company's own tables. */
const MEMBERS = 'members_users';

interface Source {
  columns: string[];
  order: string[];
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
    const key = await tx.$queryRaw<{ name: string }[]>`
      SELECT a.attname AS name
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = ${`public.${table}`}::regclass AND i.indisprimary`;
    const hidden = ['tenant_id', ...(EXCLUDED_COLUMNS[table] ?? [])];
    const shown = columns.map((c) => c.name).filter((c) => !hidden.includes(c));
    const order = key.map((k) => k.name);
    return { columns: shown, order: order.length > 0 ? order : shown };
  }

  /** The list of files the export is made of. Asking for it is what gets recorded. */
  @Get()
  @RequirePermission('company.data.export')
  async list(@Req() req: AuthzRequest) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'company.export',
        entity: 'tenant',
        entityId: tenantId,
      });
      return { tables: ['company', MEMBERS, ...(await this.tables(tx))] };
    });
  }

  /** One page of one table, every value as text so amounts keep all their digits. */
  @Get(':table')
  @RequirePermission('company.data.export')
  async page(
    @Req() req: AuthzRequest,
    @Param('table') table: string,
    @Query(new ZodPipe(PageQuery)) q: z.infer<typeof PageQuery>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      let from: string;
      let where: string;
      let source: Source;
      if (table === 'company') {
        source = await this.source(tx, 'tenants');
        [from, where] = ['tenants', 'id = $1::uuid'];
      } else if (table === MEMBERS) {
        source = { columns: ['user_id', 'email', 'phone', 'status'], order: ['user_id'] };
        from = `(SELECT m.tenant_id, m.user_id, u.email, u.phone, m.status
                   FROM memberships m JOIN users u ON u.id = m.user_id) AS people`;
        where = 'tenant_id = $1::uuid';
      } else {
        // Only a name the schema itself returned ever reaches the SQL text.
        if (!(await this.tables(tx)).includes(table)) {
          throw new NotFoundException({ code: 'EXPORT_TABLE_NOT_FOUND' });
        }
        source = await this.source(tx, table);
        [from, where] = [quote(table), 'tenant_id = $1::uuid'];
      }
      const select = source.columns.map((c) => `${quote(c)}::text AS ${quote(c)}`).join(', ');
      // The company is named in the query as well as by row level security.
      const rows = await tx.$queryRawUnsafe<Record<string, string | null>[]>(
        `SELECT ${select} FROM ${from} WHERE ${where}
          ORDER BY ${source.order.map(quote).join(', ')} LIMIT ${EXPORT_PAGE} OFFSET ${q.offset}`,
        tenantId,
      );
      return {
        columns: source.columns,
        rows: rows.map((r) => source.columns.map((c) => r[c] ?? null)),
        done: rows.length < EXPORT_PAGE,
      };
    });
  }
}
