import { ApiError } from '../api';
import type { PosStore } from './store';

export type Post = <T>(path: string, init: { method: 'POST'; body?: unknown }) => Promise<T>;

type SaleResult =
  | { status: 'posted' | 'failed'; seq: number; id: string; errorCode?: string }
  | { status: 'rejected'; errorCode: string };

export interface SyncOutcome {
  synced: number;
  failed: number;
  /** Why it stopped before the queue was empty. */
  stopped: 'network' | 'rejected' | 'error' | null;
  errorCode?: string;
}

const BATCH = 50;

/**
 * Sends pending sales in order. Safe to call again at any time: the server recognises a sale it
 * already holds by its transaction id and answers with the same result. A network failure keeps
 * everything pending. A refused sale stops the run, since later sales chain onto it.
 */
export async function syncPending(
  store: PosStore,
  post: Post,
  deviceId: string,
): Promise<SyncOutcome> {
  const out: SyncOutcome = { synced: 0, failed: 0, stopped: null };
  for (;;) {
    // Every later sale chains onto a refused one, so sending them would only get them refused too.
    const [refused] = await store.listSales('rejected');
    if (refused) return { ...out, stopped: 'rejected', errorCode: refused.errorCode };
    const batch = (await store.listSales('pending')).slice(0, BATCH);
    if (batch.length === 0) return out;
    let results: SaleResult[];
    try {
      const res = await post<{ results: SaleResult[] }>(`/v1/pos/devices/${deviceId}/sync`, {
        method: 'POST',
        body: { sales: batch.map((s) => ({ payload: s.payload, signature: s.signature })) },
      });
      results = res.results;
    } catch (err) {
      if (err instanceof ApiError) {
        out.stopped = err.status === 0 ? 'network' : 'error';
        if (err.status !== 0) out.errorCode = err.code;
        return out;
      }
      throw err;
    }
    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      const seq = batch[i]!.seq;
      if (r.status === 'posted') {
        await store.updateSale(seq, { status: 'synced' });
        out.synced++;
      } else if (r.status === 'failed') {
        await store.updateSale(seq, { status: 'failed', errorCode: r.errorCode });
        out.failed++;
      } else {
        await store.updateSale(seq, { status: 'rejected', errorCode: r.errorCode });
        out.stopped = 'rejected';
        out.errorCode = r.errorCode;
        return out;
      }
    }
    if (results.length < batch.length) {
      out.stopped = 'error';
      return out;
    }
  }
}

/** Reserves the next block of sale numbers and records it on the device. */
export async function reserveBlock(
  store: PosStore,
  post: Post,
  size?: number,
): Promise<{ rangeStart: number; rangeEnd: number }> {
  const device = await store.loadDevice();
  if (!device) throw new Error('DEVICE_NOT_REGISTERED');
  const block = await post<{ rangeStart: number; rangeEnd: number }>(
    `/v1/pos/devices/${device.deviceId}/blocks`,
    { method: 'POST', body: { size: size ?? device.blockSize } },
  );
  // Only these fields: a sale may have moved the chain while the request was in flight.
  await store.updateDevice({ reservedTo: block.rangeEnd, blockSize: size ?? device.blockSize });
  return block;
}
