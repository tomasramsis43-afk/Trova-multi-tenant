import { ApiError } from '../api';
import { exportPublicKey, generateDeviceKeys } from './device';
import type { PosStore } from './store';
import { reserveBlock, syncPending, type Post } from './sync';

/** Any API call the POS makes; the real one is `api` from ../api. */
export type Call = <T>(path: string, init?: { method: 'POST'; body?: unknown }) => Promise<T>;

export class ShiftError extends Error {
  constructor(readonly code: 'DEVICE_NOT_REGISTERED' | 'NO_OPEN_SHIFT' | 'UNSYNCED_SALES') {
    super(code);
  }
}

export interface DeviceForm {
  code: string;
  name: string;
  warehouseId: string;
  cashAccountId: string;
  customerId: string;
}

const DEFAULT_BLOCK = 500;

export async function registerDevice(store: PosStore, call: Call, form: DeviceForm): Promise<void> {
  const keys = await generateDeviceKeys();
  const { id } = await call<{ id: string }>('/v1/pos/devices', {
    method: 'POST',
    body: { ...form, publicKey: await exportPublicKey(keys.publicKey) },
  });
  await store.saveDevice({
    deviceId: id,
    keys,
    chain: { seq: 0, hash: '' },
    shiftId: null,
    reservedTo: 0,
    blockSize: DEFAULT_BLOCK,
  });
}

export async function openShift(store: PosStore, call: Call, cash: string): Promise<void> {
  const device = await store.loadDevice();
  if (!device) throw new ShiftError('DEVICE_NOT_REGISTERED');
  const base = `/v1/pos/devices/${device.deviceId}`;
  let shiftId: string;
  try {
    ({ id: shiftId } = await call<{ id: string }>(`${base}/shifts`, {
      method: 'POST',
      body: { cash },
    }));
  } catch (err) {
    // The answer to an earlier request was lost: carry on with the shift the server holds.
    if (!(err instanceof ApiError) || err.code !== 'SHIFT_ALREADY_OPEN') throw err;
    const state = await call<{ openShiftId: string | null }>(`${base}/state`);
    if (!state.openShiftId) throw err;
    shiftId = state.openShiftId;
  }
  await store.updateDevice({ shiftId });
  if (device.chain.seq >= device.reservedTo) await reserveBlock(store, call as Post);
}

export interface ShiftResult {
  expected: string;
  counted: string;
  difference: string;
}

/**
 * The server's expected cash counts only the sales it has received, so the queue must be empty
 * before a shift is closed.
 */
export async function closeShift(store: PosStore, call: Call, cash: string): Promise<ShiftResult> {
  const device = await store.loadDevice();
  if (!device) throw new ShiftError('DEVICE_NOT_REGISTERED');
  if (!device.shiftId) throw new ShiftError('NO_OPEN_SHIFT');
  await syncPending(store, call as Post, device.deviceId);
  const unsent = [...(await store.listSales('pending')), ...(await store.listSales('rejected'))];
  if (unsent.length > 0) throw new ShiftError('UNSYNCED_SALES');
  let result: ShiftResult;
  try {
    result = await call<ShiftResult>(`/v1/pos/shifts/${device.shiftId}/close`, {
      method: 'POST',
      body: { cash },
    });
  } catch (err) {
    // Closed already (the earlier reply was lost): do not keep selling into it.
    if (err instanceof ApiError && err.code === 'SHIFT_CLOSED') {
      await store.updateDevice({ shiftId: null });
    }
    throw err;
  }
  await store.updateDevice({ shiftId: null });
  return result;
}

/** A few at a time: a request is capped at 100 KB. */
const HAND_OVER = 10;
/** Under the server's request size limit, with room to spare. */
const HAND_OVER_BYTES = 80_000;

function batches(sales: { payload: string; signature: string }[]) {
  const out: { payload: string; signature: string }[][] = [];
  let size = 0;
  for (const { payload, signature } of sales) {
    const bytes = new TextEncoder().encode(JSON.stringify({ payload, signature })).length;
    const last = out.at(-1);
    if (!last || last.length >= HAND_OVER || size + bytes > HAND_OVER_BYTES) {
      out.push([{ payload, signature }]);
      size = bytes;
    } else {
      last.push({ payload, signature });
      size += bytes;
    }
  }
  return out;
}

/**
 * The way out for a till that stopped on a refused sale: hand the unsent sales to the server
 * (kept there for a manager), revoke the device, then forget it so it can be registered again.
 * Nothing on the till is erased unless every step before it succeeded.
 */
export async function retireDevice(store: PosStore, call: Call): Promise<void> {
  const device = await store.loadDevice();
  if (!device) throw new ShiftError('DEVICE_NOT_REGISTERED');
  const base = `/v1/pos/devices/${device.deviceId}`;
  const unsent = [...(await store.listSales('rejected')), ...(await store.listSales('pending'))];
  for (const sales of batches(unsent)) {
    await call(`${base}/unsent`, { method: 'POST', body: { sales } });
  }
  try {
    await call(`${base}/revoke`, { method: 'POST' });
  } catch (err) {
    // Revoked from the admin screen, or an earlier answer was lost.
    if (!(err instanceof ApiError && err.code === 'DEVICE_REVOKED')) throw err;
  }
  await store.retire();
}
