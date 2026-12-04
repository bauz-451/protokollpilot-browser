/** Minimaler Zugriff auf IndexedDB. Hier liegen nur verschlüsselte Daten. */
const DB_NAME = "protokollpilot-browser";
const DB_VERSION = 1;
export const META = "meta";
export const BLOBS = "blobs";

let opening: Promise<IDBDatabase> | null = null;

export function openIdb(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
        if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { opening = null; reject(request.error); };
    });
  }
  return opening;
}

function done<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbGet<T>(store: string, key: string): Promise<T | undefined> {
  const db = await openIdb();
  return done(db.transaction(store).objectStore(store).get(key)) as Promise<T | undefined>;
}

export async function idbPut(store: string, key: string, value: unknown) {
  const db = await openIdb();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value, key);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
}

export async function idbDelete(store: string, keys: string[]) {
  const db = await openIdb();
  const tx = db.transaction(store, "readwrite");
  for (const key of keys) tx.objectStore(store).delete(key);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
}

export async function idbKeys(store: string, prefix = ""): Promise<string[]> {
  const db = await openIdb();
  const range = prefix ? IDBKeyRange.bound(prefix, prefix + "￿") : undefined;
  return (await done(db.transaction(store).objectStore(store).getAllKeys(range))) as string[];
}

export async function idbEntries(store: string): Promise<[string, unknown][]> {
  const keys = await idbKeys(store);
  const db = await openIdb();
  const values = await done(db.transaction(store).objectStore(store).getAll());
  return keys.map((key, i) => [key, values[i]]);
}

export async function idbClear() {
  const db = await openIdb();
  const tx = db.transaction([META, BLOBS], "readwrite");
  tx.objectStore(META).clear();
  tx.objectStore(BLOBS).clear();
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
