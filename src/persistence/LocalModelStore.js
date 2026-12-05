/**
 * Models you add from your own device ("My models"). The files are kept in
 * this browser's IndexedDB on this device only; nothing is uploaded.
 */
const DB = 'mr-house';
const STORE = 'models';

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run(mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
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
