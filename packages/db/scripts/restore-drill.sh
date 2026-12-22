#!/usr/bin/env bash
# Backup and restore drill (docs/BACKUP_AND_RECOVERY.md section 4).
# Dumps a database, restores it into a new throwaway database on another server,
# and checks that the copy matches. Reads the source; writes only to the throwaway.
#
#   SOURCE_URL         the database to back up, as a role that bypasses row level
#                      security (on Neon: migrator, direct connection, not the pooler)
#   RESTORE_ADMIN_URL  superuser on a LOCAL Postgres of the same major version
#   KEEP_DUMP          optional path to keep the dump. It holds all company data:
#                      encrypt it, and never put it in the repository.
set -euo pipefail
: "${SOURCE_URL:?set SOURCE_URL}" "${RESTORE_ADMIN_URL:?set RESTORE_ADMIN_URL}"

# Without the userinfo (which may contain "@"), then the host up to port, path or query.
authority=${RESTORE_ADMIN_URL#*://}
authority=${authority%%/*}
host=${authority##*@}
case "${host%%:*}" in
  localhost | 127.0.0.1) ;;
  *) echo "Refusing to restore on a server that is not local" >&2 && exit 1 ;;
esac
# A query string can name another host and override the one checked above.
case "$RESTORE_ADMIN_URL" in *\?*) echo "RESTORE_ADMIN_URL must not have a query" >&2 && exit 1 ;; esac

work=$(mktemp -d)
name="trova_drill_$$"
target="${RESTORE_ADMIN_URL%/*}/$name"
cleanup() {
  psql "$RESTORE_ADMIN_URL" -qc "DROP DATABASE IF EXISTS $name WITH (FORCE)" || true
  rm -rf "$work"
}
trap cleanup EXIT

q() { psql "$1" -v ON_ERROR_STOP=1 -At -c "$2"; }

# A role that does not bypass row level security would dump nothing, or fail half way.
if [ "$(q "$SOURCE_URL" 'SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user')" != t ]; then
  echo "The source role does not bypass row level security" >&2
  exit 1
fi

# What must survive a restore, one line each: rows per table, row level security,
# policies, functions that run as their owner, and journals that still balance.
fingerprint() {
  q "$1" "SELECT format('rows %s %s', tablename, (xpath('/row/n/text()', query_to_xml(
            format('SELECT count(*) AS n FROM public.%I', tablename), false, true, '')))[1])
          FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
  q "$1" "SELECT format('rls %s %s %s', c.relname, c.relrowsecurity, c.relforcerowsecurity)
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname"
  q "$1" "SELECT format('policy %s %s %s', tablename, policyname, md5(coalesce(qual, '') || coalesce(with_check, '')))
          FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname"
  q "$1" "SELECT format('definer %s', p.oid::regprocedure) FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.prosecdef ORDER BY 1"
  q "$1" "SELECT format('journal %s debit %s credit %s', l.tenant_id, sum(l.debit_base), sum(l.credit_base))
          FROM journal_lines l JOIN journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          WHERE e.status <> 'draft' GROUP BY l.tenant_id ORDER BY l.tenant_id"
}

start=$SECONDS
# Counted before the dump: a write in between shows up as a difference. Run again.
fingerprint "$SOURCE_URL" >"$work/source.txt"
pg_dump "$SOURCE_URL" --format=custom --file="$work/db.dump"
echo "dump: $(du -h "$work/db.dump" | cut -f1) after $((SECONDS - start))s"

for role in migrator app_user; do
  if [ -z "$(q "$RESTORE_ADMIN_URL" "SELECT 1 FROM pg_roles WHERE rolname = '$role'")" ]; then
    q "$RESTORE_ADMIN_URL" "CREATE ROLE $role NOLOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
  fi
done
q "$RESTORE_ADMIN_URL" "CREATE DATABASE $name" >/dev/null
restore_start=$SECONDS
# Hosted servers grant to roles of their own that a local server does not have,
# so errors are collected and the comparison below decides.
pg_restore --dbname="$target" "$work/db.dump" 2>"$work/restore.log" || true
echo "restore: $((SECONDS - restore_start))s, $(grep -c 'error:' "$work/restore.log" || true) errors"

fingerprint "$target" >"$work/target.txt"
if ! diff "$work/source.txt" "$work/target.txt"; then
  grep 'error:' "$work/restore.log" | head -20 >&2 || true
  echo "DRILL FAILED: the restored copy differs" >&2
  exit 1
fi
unbalanced=$(awk '$1 == "journal" && $4 != $6' "$work/target.txt")
if [ -n "$unbalanced" ]; then
  echo "DRILL FAILED: journals do not balance" >&2
  exit 1
fi
if [ -n "${KEEP_DUMP:-}" ]; then
  (umask 077 && cp "$work/db.dump" "$KEEP_DUMP")
  echo "dump kept at $KEEP_DUMP: encrypt it"
fi
echo "DRILL OK: $(grep -c '^rows' "$work/target.txt") tables match, $((SECONDS - start))s in total"
