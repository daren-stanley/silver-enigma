/**
 * Models you add from your own device ("My models"). The files are kept in
 * this browser's IndexedDB on this device only; nothing is uploaded.
 */
const DB = 'mr-house';
const STORE = 'models';
const SOUNDS = 'sounds'; // pose sounds (version 2)
const ITEMS = 'items';   // props companions hold (version 3)

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of [STORE, SOUNDS, ITEMS]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run(mode, fn, storeName = STORE) {
  return open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const result = fn(tx.objectStore(storeName));
    tx.oncomplete = () => { db.close(); resolve(result?.result ?? result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('Storage was refused (is the headset storage full?)')); };
  }));
}

export const LocalModelStore = {
  available: typeof indexedDB !== 'undefined',
  /** record: { id, name, model: Blob, mask?: Blob, added } */
  put: record => run('readwrite', store => store.put(record)),
  all: () => run('readonly', store => store.getAll()),
  remove: id => run('readwrite', store => store.delete(id)),
  /** Ask the browser not to clear these files when space runs low. */
  persist: () => navigator.storage?.persist?.().catch(() => false)
};

/** Sound files played with saved poses: { id: pose key, name, file: Blob }. Also on this device only. */
export const SoundStore = {
  available: typeof indexedDB !== 'undefined',
  put: record => run('readwrite', store => store.put(record), SOUNDS),
  all: () => run('readonly', store => store.getAll(), SOUNDS),
  remove: id => run('readwrite', store => store.delete(id), SOUNDS)
};

/** Items you added for companions to hold: { id, name, file: Blob, grip, added }. On this device only. */
export const ItemStore = {
  available: typeof indexedDB !== 'undefined',
  put: record => run('readwrite', store => store.put(record), ITEMS),
  all: () => run('readonly', store => store.getAll(), ITEMS),
  remove: id => run('readwrite', store => store.delete(id), ITEMS)
};
