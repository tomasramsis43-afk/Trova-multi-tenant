import type { ChainState, DeviceKeys, SignedSale } from './device';

export type SaleStatus = 'pending' | 'synced' | 'failed' | 'rejected';

export interface StoredSale extends SignedSale {
  seq: number;
  clientTxnId: string;
  total: string;
  soldAt: string;
  status: SaleStatus;
  errorCode?: string;
  /** What the receipt shows, kept so it can be reprinted without the network. */
  receipt: unknown;
}

export interface DeviceRecord {
  deviceId: string;
  keys: DeviceKeys;
  chain: ChainState;
  shiftId: string | null;
  /** Highest sale number reserved for this device. */
  reservedTo: number;
  blockSize: number;
}

export interface PosStore {
  loadDevice(): Promise<DeviceRecord | null>;
  saveDevice(device: DeviceRecord): Promise<void>;
  /** The sale and the new chain position are written together or not at all. */
  commitSale(sale: StoredSale, chain: ChainState): Promise<void>;
  listSales(status?: SaleStatus): Promise<StoredSale[]>;
  updateSale(seq: number, patch: Partial<Pick<StoredSale, 'status' | 'errorCode'>>): Promise<void>;
}

const DB_NAME = 'trova-pos';

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('aborted'));
  });
}

export function openPosStore(name = DB_NAME): Promise<PosStore> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('device');
      open.result.createObjectStore('sales', { keyPath: 'seq' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(indexedDbStore(open.result));
  });
}

function indexedDbStore(db: IDBDatabase): PosStore {
  return {
    async loadDevice() {
      const row = await wrap(db.transaction('device').objectStore('device').get('main'));
      return (row as DeviceRecord | undefined) ?? null;
    },

    async saveDevice(device) {
      const tx = db.transaction('device', 'readwrite');
      tx.objectStore('device').put(device, 'main');
      await done(tx);
    },

    async commitSale(sale, chain) {
      const tx = db.transaction(['device', 'sales'], 'readwrite');
      const devices = tx.objectStore('device');
      const current = (await wrap(devices.get('main'))) as DeviceRecord | undefined;
      if (!current) {
        tx.abort();
        throw new Error('DEVICE_NOT_REGISTERED');
      }
      tx.objectStore('sales').add(sale);
      devices.put({ ...current, chain }, 'main');
      await done(tx);
    },

    async listSales(status) {
      const rows = (await wrap(
        db.transaction('sales').objectStore('sales').getAll(),
      )) as StoredSale[];
      return (status ? rows.filter((r) => r.status === status) : rows).sort(
        (a, b) => a.seq - b.seq,
      );
    },

    async updateSale(seq, patch) {
      const tx = db.transaction('sales', 'readwrite');
      const sales = tx.objectStore('sales');
      const row = (await wrap(sales.get(seq))) as StoredSale | undefined;
      if (row) sales.put({ ...row, ...patch });
      await done(tx);
    },
  };
}
