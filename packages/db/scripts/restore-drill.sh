#!/usr/bin/env bash
# Backup and restore drill (docs/BACKUP_AND_RECOVERY.md section 4).
# Dumps a database, restores it into a new throwaway database on another server,
# and checks that the copy matches. The source is only read. On the local server it
# writes the throwaway database, and the migrator and app_user roles if missing.
#
#   SOURCE_URL         the database to back up, as a role that bypasses row level
#                      security (on Neon: migrator, direct connection, not the pooler)
#   RESTORE_ADMIN_URL  superuser on a LOCAL Postgres of the same major version
#   KEEP_DUMP          optional path to keep the dump. It holds all company data:
#                      encrypt it, and never put it in the repository.
set -euo pipefail
: "${SOURCE_URL:?set SOURCE_URL}" "${RESTORE_ADMIN_URL:?set RESTORE_ADMIN_URL}"

# libpq variables can point a connection somewhere else than its URL says.
unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS
export PGTZ=UTC PGDATESTYLE=ISO

# One local host, one database, no query string (which could name another host).
local_url='^postgres(ql)?://([^@/?#,]*@)?(localhost|127\.0\.0\.1)(:[0-9]+)?/[A-Za-z0-9_]+$'
if ! [[ "$RESTORE_ADMIN_URL" =~ $local_url ]]; then
  echo "Refusing: RESTORE_ADMIN_URL must be postgresql://user@localhost:port/database" >&2
  exit 1
fi

work=$(mktemp -d)
name="trova_drill_$$_$RANDOM"
target="${RESTORE_ADMIN_URL%/*}/$name"
created=
cleanup() {
  if [ -n "$created" ]; then
    psql "$RESTORE_ADMIN_URL" -qc "DROP DATABASE IF EXISTS $name WITH (FORCE)" || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

q() { psql "$1" -v ON_ERROR_STOP=1 -At -c "$2"; }
# The source is only ever read.
source_q() { PGOPTIONS='-c default_transaction_read_only=on' q "$SOURCE_URL" "$1"; }

# A role that does not bypass row level security would dump nothing, or fail half way.
if [ "$(source_q 'SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user')" != t ]; then
  echo "The source role does not bypass row level security" >&2
  exit 1
fi

# What must survive a restore, one line each.
cat >"$work/fingerprint.sql" <<'SQL'
-- contents of every table
SELECT format('rows %s %s %s', tablename,
         (xpath('/row/n/text()', x))[1], (xpath('/row/h/text()', x))[1])
  FROM pg_tables, LATERAL query_to_xml(format(
         'SELECT count(*) AS n, md5(coalesce(string_agg(md5(t::text), '''' ORDER BY md5(t::text) COLLATE "C"), '''')) AS h FROM public.%I t',
         tablename), false, true, '') x
 WHERE schemaname = 'public' ORDER BY tablename COLLATE "C";
SELECT line FROM (
  SELECT format('table %s %s %s %s', c.relname, c.relrowsecurity, c.relforcerowsecurity,
                pg_get_userbyid(c.relowner)) AS line
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
  UNION ALL
  SELECT format('policy %s %s %s %s %s %s', tablename, policyname, cmd, roles, permissive,
                md5(coalesce(qual, '-') || '|' || coalesce(with_check, '-')))
    FROM pg_policies WHERE schemaname = 'public'
  UNION ALL
  -- without parentheses: a reload regroups BETWEEN and similar
  SELECT format('constraint %s %s %s %s', conrelid::regclass, conname, convalidated,
                md5(regexp_replace(pg_get_constraintdef(oid), '[()]', '', 'g')))
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL
  SELECT format('index %s', indexdef) FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL
  SELECT format('trigger %s %s %s', t.tgrelid::regclass, t.tgenabled, md5(pg_get_triggerdef(t.oid)))
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
  UNION ALL
  SELECT format('function %s %s %s', p.oid::regprocedure, pg_get_userbyid(p.proowner),
                md5(pg_get_functiondef(p.oid)))
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
  UNION ALL
  -- what the application role and everyone may do
  SELECT format('grant %s %s %s', o.name,
                CASE a.grantee WHEN 0 THEN 'public' ELSE 'app_user' END, a.privilege_type)
    FROM (
      SELECT c.oid::regclass::text AS name,
             coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner)) AS acl
        FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
      UNION ALL
      SELECT format('%s.%s', a.attrelid::regclass, a.attname), a.attacl
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL
      UNION ALL
      SELECT p.oid::regprocedure::text, coalesce(p.proacl, acldefault('f', p.proowner))
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    ) o, LATERAL aclexplode(o.acl) a
   WHERE a.grantee = 0 OR a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'app_user')
) f ORDER BY line COLLATE "C";
SELECT format('journal %s debit %s credit %s', l.tenant_id, sum(l.debit_base), sum(l.credit_base))
  FROM journal_lines l JOIN journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
 WHERE e.status <> 'draft' GROUP BY l.tenant_id ORDER BY l.tenant_id;
SQL
fingerprint() { psql "$1" -v ON_ERROR_STOP=1 -At -f "$work/fingerprint.sql"; }

start=$SECONDS
# Read before the dump: a write in between shows up as a difference. Run again.
PGOPTIONS='-c default_transaction_read_only=on' fingerprint "$SOURCE_URL" >"$work/source.txt"
pg_dump "$SOURCE_URL" --format=custom --file="$work/db.dump"
echo "dump: $(du -h "$work/db.dump" | cut -f1) after $((SECONDS - start))s"

for role in migrator app_user; do
  if [ -z "$(q "$RESTORE_ADMIN_URL" "SELECT 1 FROM pg_roles WHERE rolname = '$role'")" ]; then
    q "$RESTORE_ADMIN_URL" "CREATE ROLE $role NOLOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
  fi
done
q "$RESTORE_ADMIN_URL" "CREATE DATABASE $name" >/dev/null
created=1
restore_start=$SECONDS
# Hosted servers grant to roles of their own that a local server does not have.
# Any other error fails the drill.
pg_restore --dbname="$target" "$work/db.dump" 2>"$work/restore.log" || true
echo "restore: $((SECONDS - restore_start))s"
if grep 'error:' "$work/restore.log" |
  grep -vE 'role "[^"]+" does not exist|schema "public" already exists' | head -20 | grep . >&2; then
  echo "DRILL FAILED: pg_restore reported errors" >&2
  exit 1
fi

fingerprint "$target" >"$work/target.txt"
if ! diff "$work/source.txt" "$work/target.txt" >"$work/diff.txt"; then
  head -40 "$work/diff.txt"
  echo "DRILL FAILED: the restored copy differs" >&2
  exit 1
fi
unbalanced=$(awk '$1 == "journal" && $4 != $6' "$work/target.txt")
if [ -n "$unbalanced" ]; then
  echo "DRILL FAILED: journals do not balance" >&2
  exit 1
fi
if [ -n "${KEEP_DUMP:-}" ]; then
  install -m 600 "$work/db.dump" "$KEEP_DUMP"
  echo "dump kept at $KEEP_DUMP: encrypt it"
fi
echo "DRILL OK: $(grep -c '^rows' "$work/target.txt") tables match in contents and definition, $((SECONDS - start))s in total"
