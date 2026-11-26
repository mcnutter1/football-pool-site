// Pool alerts (web push): permission, subscription and preferences UI.
import { api, html, sheet, toast } from './core.js';

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function keyBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

export class Alerts {
  constructor({ apiBase, contest, getWatch, onState }) {
    Object.assign(this, { apiBase, contest, getWatch, onState });
    this.sub = null;
    this.subscribed = false;
    this.prefs = { start: true, results: 'all', final: true };
  }

  async init() {
    try {
      this.sub = await currentSubscription();
      if (this.sub) {
        const r = await api(`${this.apiBase}/push?endpoint=${encodeURIComponent(this.sub.endpoint)}`);
        this.subscribed = r.subscribed;
        this.prefs = r.prefs;
      }
    } catch { /* alerts are optional */ }
    this.onState?.(this.subscribed);
  }

  async save() {
    await api(`${this.apiBase}/push`, { method: 'POST', body: { subscription: this.sub.toJSON(), prefs: this.prefs, watch: this.getWatch() } });
    this.subscribed = true;
    this.onState?.(true);
  }

  async enable() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked — allow them for this site in your browser settings.' : 'Notifications were not allowed.');
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    this.sub = await reg.pushManager.getSubscription();
    if (!this.sub) {
      const { publicKey } = await api('/push/key');
      this.sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    }
    await this.save();
  }

  async disable() {
    if (this.sub) await api(`${this.apiBase}/push/unsubscribe`, { method: 'POST', body: { endpoint: this.sub.endpoint } }).catch(() => {});
    this.subscribed = false;
    this.onState?.(false);
  }

  /** Keep the server's copy of watched squares in sync so watched wins can alert. */
  syncWatch() {
    if (!this.subscribed || !this.sub) return;
    clearTimeout(this.watchTimer);
    this.watchTimer = setTimeout(() => this.save().catch(() => {}), 800);
  }

  body() {
    const sq = this.contest.type === 'squares';
    if (!supported() || (isIos() && !isStandalone())) {
      return html`<div class="alerts-help">
        ${isIos() ? html`<p><b>On iPhone or iPad, alerts work once this pool is on your Home Screen:</b></p>
          <ol><li>Tap the <b>Share</b> button <span aria-hidden="true">⬆️</span> in Safari.</li><li>Choose <b>Add to Home Screen</b>.</li><li>Open the pool from the new icon and tap <b>🔔 Alerts</b> again.</li></ol>`
          : html`<p>This browser doesn't support notifications. Try Chrome, Edge, Firefox or Safari.</p>`}
      </div>`;
    }
    if (Notification.permission === 'denied') {
      return html`<p class="notice warn small">Notifications are blocked for this site. Allow them in your browser's site settings, then come back here.</p>`;
    }
    const p = this.prefs;
    return html`<form class="alerts-form" data-alerts-form>
      <p class="small muted" style="margin-top:0">${this.subscribed ? '🔔 Alerts are on for this device.' : 'Get a notification on this device when something happens in this pool.'}</p>
      <label class="alert-opt"><input type="checkbox" name="start" ${p.start ? 'checked' : ''}><span><b>Kickoff</b><small>When ${this.contest.type === 'squares' ? 'each game' : 'a game'} starts</small></span></label>
      ${sq ? html`<fieldset class="alert-opt-group"><legend><b>Quarter winners</b><small>Each time a quarter ends and a square wins</small></legend>
        ${[['all', 'Every winner', 'Who won and how much'], ['mine', 'Only my & watched squares', 'Your squares (★) and squares you watch (👁)'], ['off', 'Off', '']].map(([v, l, d]) => html`<label class="alert-radio"><input type="radio" name="results" value="${v}" ${p.results === v ? 'checked' : ''}><span>${l}${d ? html`<small>${d}</small>` : ''}</span></label>`)}
      </fieldset>` : ''}
      <label class="alert-opt"><input type="checkbox" name="final" ${p.final ? 'checked' : ''}><span><b>Final results</b><small>When the pool is final${sq ? ', including your total winnings' : ''}</small></span></label>
      <div class="sheet-foot" style="flex-wrap:wrap">
        ${this.subscribed
          ? html`<button class="btn btn-primary grow" type="submit">Save</button><button class="btn grow" type="button" data-alerts-test>Send a test</button><button class="btn btn-ghost grow" type="button" data-alerts-off>Turn off</button>`
          : html`<button class="btn btn-primary btn-lg grow" type="submit">🔔 Turn on alerts</button>`}
      </div>
    </form>`;
  }

  open() {
    const s = sheet({ title: '🔔 Pool alerts', body: this.body() });
    const rerender = () => s.setBody(this.body());
    s.el.addEventListener('submit', async (e) => {
      const f = e.target.closest('[data-alerts-form]');
      if (!f) return;
      e.preventDefault();
      const btn = f.querySelector('[type=submit]');
      btn.disabled = true;
      this.prefs = { start: f.start.checked, results: f.results?.value || 'off', final: f.final.checked };
      try {
        if (this.subscribed) await this.save(); else await this.enable();
        toast(this.subscribed ? '🔔 Alerts saved' : 'Alerts are on', 'ok');
        rerender();
      } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
    });
    s.el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-alerts-off]')) { await this.disable(); toast('Alerts turned off'); rerender(); }
      if (e.target.closest('[data-alerts-test]')) {
        try { await api(`${this.apiBase}/push/test`, { method: 'POST', body: { endpoint: this.sub.endpoint } }); toast('Test sent — check your notifications', 'ok'); } catch (err) { toast(err.message, 'err'); }
      }
    });
  }
}
