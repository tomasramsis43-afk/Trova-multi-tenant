/** Prisma and Postgres codes for problems that pass by themselves: conflicts and lost connections. */
const TRANSIENT_CODES = new Set([
  'P1001', // cannot reach the server
  'P1002', // server reached, timed out
  'P1008', // operation timed out
  'P1017', // server closed the connection
  'P2024', // no free connection in the pool
  'P2034', // write conflict or deadlock
  '40001', // serialization failure
  '40P01', // deadlock
  '55P03', // lock not available
  '53300', // too many connections
  '57P01', // server shutting down
  '57P02',
  '57P03', // server starting up
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
]);
/** The same, as the Postgres driver adapter names them. */
const TRANSIENT_KINDS = new Set([
  'TransactionWriteConflict',
  'TooManyConnections',
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
]);

const WRITE_CONFLICT_CODES = new Set(['P2034', '40001', '40P01']);

/** The database gave up one of two transactions that were in each other's way. */
export function isWriteConflict(err: unknown): boolean {
  let e = err;
  for (let depth = 0; depth < 4 && typeof e === 'object' && e !== null; depth++) {
    const x = e as {
      code?: unknown;
      kind?: unknown;
      originalCode?: unknown;
      cause?: unknown;
      meta?: { driverAdapterError?: unknown };
    };
    if (WRITE_CONFLICT_CODES.has(String(x.code))) return true;
    if (WRITE_CONFLICT_CODES.has(String(x.originalCode))) return true;
    if (x.kind === 'TransactionWriteConflict') return true;
    e = x.meta?.driverAdapterError ?? x.cause;
  }
  return false;
}

/** Worth trying again unchanged? A transaction that ran out of time is not: it would again. */
export function isTransientDbError(err: unknown): boolean {
  let e = err;
  for (let depth = 0; depth < 4 && typeof e === 'object' && e !== null; depth++) {
    const x = e as {
      code?: unknown;
      kind?: unknown;
      originalCode?: unknown;
      message?: unknown;
      cause?: unknown;
      meta?: { driverAdapterError?: unknown };
    };
    if (TRANSIENT_CODES.has(String(x.code)) || TRANSIENT_CODES.has(String(x.originalCode))) {
      return true;
    }
    if (TRANSIENT_KINDS.has(String(x.kind))) return true;
    // P2028 covers both: never got a connection (try again) and took too long (do not).
    if (x.code === 'P2028') return String(x.message).includes('Unable to start a transaction');
    e = x.meta?.driverAdapterError ?? x.cause;
  }
  return false;
}
