export class StorageManager {
  async get(key) {
    try { return JSON.parse(localStorage.getItem(`mr-house:${key}`)); }
    catch { return null; }
  }
  async set(key, value) {
    localStorage.setItem(`mr-house:${key}`, JSON.stringify(value));
  }
  async remove(key) { localStorage.removeItem(`mr-house:${key}`); }
}