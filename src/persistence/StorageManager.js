const PREFIX = 'mr-house:';

export class StorageManager {
  get(key) {
    try { return JSON.parse(localStorage.getItem(PREFIX + key)); }
    catch { return null; }
  }
  set(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); }
    catch (error) { console.warn('Could not save', key, error); }
  }
  remove(key) { localStorage.removeItem(PREFIX + key); }
}
