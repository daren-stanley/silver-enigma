/**
 * Offline + install (page side of dist/sw.js, written by tools/offline-plugin.js).
 *
 * - Registers the service worker (production builds only; `?nosw` skips it), so
 *   every file of the build is saved and the app opens with no connection.
 * - Looks for a new build at start, when the page comes back to the front and
 *   every 30 min while online. A new build downloads in the background and waits:
 *   `onUpdate({ version, apply })` shows the "Update ready" bar; `apply()` switches
 *   to it and reloads. Nothing switches by itself (no reload in the middle of MR).
 * - Asks the browser to keep this site's storage (My models, poses, sounds) even
 *   when space runs low (`navigator.storage.persist`).
 *
 * `state` for the page / tests: 'off' | 'installing' | 'ready' | 'update'.
 */
const CHECK_EVERY = 30 * 60 * 1000;

export class Offline {
  constructor({ onState = () => {}, onUpdate = () => {} } = {}) {
    this.onState = onState;
    this.onUpdate = onUpdate;
    this.state = 'off';
    this.persisted = null;
    this.registration = null;
    this.update = null; // { version, build, apply } once a new build is waiting
  }

  async start() {
    this._persist();
    if (!('serviceWorker' in navigator) || !import.meta.env.PROD || /[?&]nosw\b/.test(location.search)) return this;
    try {
      this._setState('installing');
      const base = import.meta.env.BASE_URL;
      this.registration = await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
      const reg = this.registration;
      if (reg.waiting && navigator.serviceWorker.controller) this._found(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          // installed while another build controls the page = an update; first install = offline ready.
          if (worker.state === 'installed' && navigator.serviceWorker.controller) this._found(worker);
        });
      });
      navigator.serviceWorker.ready.then(() => { if (this.state === 'installing') this._setState('ready'); });
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.check(); });
      setInterval(() => this.check(), CHECK_EVERY);
    } catch (error) {
      console.warn('[mr-house] offline copy not available:', error);
      this._setState('off');
    }
    return this;
  }

  /** Ask the server for a newer sw.js (no-op offline). */
  async check() {
    if (!this.registration || !navigator.onLine) return;
    try { await this.registration.update(); } catch { /* offline or server down: try later */ }
  }

  async _found(worker) {
    const info = await new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve({}), 2000);
      channel.port1.onmessage = event => { clearTimeout(timer); resolve(event.data ?? {}); };
      worker.postMessage('version', [channel.port2]);
    });
    this.update = {
      version: info.version ?? '', build: info.build ?? '',
      apply: () => {
        navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
        worker.postMessage('skipWaiting');
      }
    };
    this._setState('update');
    this.onUpdate(this.update);
  }

  async _persist() {
    try {
      if (!navigator.storage?.persist) return;
      this.persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
    } catch { this.persisted = false; }
  }

  _setState(state) { this.state = state; this.onState(state); }
}
