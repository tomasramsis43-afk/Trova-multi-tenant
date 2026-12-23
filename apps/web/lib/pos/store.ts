import type { ChainState, DeviceKeys, SignedSale } from './device';

export type SaleStatus = 'pending' | 'synced' | 'failed' | 'rejected';

export interface StoredSale extends SignedSale {
  /** Absent on a sale. A return shares the sales' numbers, chain and queue. */
  kind?: 'return';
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
  /** Changes some fields in one transaction, so a sale saved meanwhile is not undone. */
  updateDevice(patch: Partial<Omit<DeviceRecord, 'chain' | 'keys' | 'deviceId'>>): Promise<void>;
  /** Small values kept for offline use: catalogue, device settings, PIN, held sales. */
  getMeta<T>(key: string): Promise<T | null>;
  setMeta(key: string, value: unknown): Promise<void>;
  /** The sale and the new chain position are written together or not at all. */
  commitSale(sale: StoredSale, chain: ChainState): Promise<void>;
  listSales(status?: SaleStatus): Promise<StoredSale[]>;
  updateSale(seq: number, patch: Partial<Pick<StoredSale, 'status' | 'errorCode'>>): Promise<void>;
  /** Forgets this till's registration and its sales, once the server holds what it needs. */
  retire(): Promise<void>;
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
    const open = indexedDB.open(name, 2);
    open.onupgradeneeded = (e) => {
      if (e.oldVersion < 1) {
        open.result.createObjectStore('device');
        open.result.createObjectStore('sales', { keyPath: 'seq' });
      }
      open.result.createObjectStore('meta');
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

    async updateDevice(patch) {
      const tx = db.transaction('device', 'readwrite');
      const devices = tx.objectStore('device');
      const current = (await wrap(devices.get('main'))) as DeviceRecord | undefined;
      if (!current) {
        tx.abort();
        throw new Error('DEVICE_NOT_REGISTERED');
      }
      devices.put({ ...current, ...patch }, 'main');
      await done(tx);
    },

    async getMeta<T>(key: string) {
      const row = await wrap(db.transaction('meta').objectStore('meta').get(key));
      return (row as T | undefined) ?? null;
    },

    async setMeta(key, value) {
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put(value, key);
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

    async retire() {
      const tx = db.transaction(['device', 'sales', 'meta'], 'readwrite');
      tx.objectStore('device').clear();
      tx.objectStore('sales').clear();
      // All else is about the old registration (parked carts, the catalog's age); the paper
      // size is about the printer.
      const meta = tx.objectStore('meta');
      const keys = await wrap(meta.getAllKeys());
      for (const key of keys) if (key !== 'print') meta.delete(key);
      await done(tx);
    },
  };
}
