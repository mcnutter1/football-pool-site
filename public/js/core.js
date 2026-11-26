// Shared browser utilities (no build step; native ES modules).
export const boot = JSON.parse(document.getElementById('boot')?.textContent || '{}');

class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
export const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
const toHtml = (v) => (v == null || v === false ? '' : v instanceof Safe ? v.s : Array.isArray(v) ? v.map(toHtml).join('') : esc(v));
/** Tagged template that escapes every interpolation unless it is already-safe html``. Always quote attributes. */
export function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += toHtml(v) + strings[i + 1]; });
  return new Safe(out);
}
export const raw = (s) => new Safe(String(s));
export const safeUrl = (u) => (typeof u === 'string' && (/^https:\/\//i.test(u) || /^\/(?!\/)/.test(u)) ? u : '');

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function on(root, type, selector, fn) {
  root.addEventListener(type, (e) => {
    const t = e.target.closest(selector);
    if (t && root.contains(t)) fn(e, t);
  });
}

let csrf = null;
export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data || {}; }
}
export async function api(path, { method = 'GET', body, form } = {}) {
  const headers = { Accept: 'application/json' };
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'Network problem — check your connection and try again.');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data);
  return data;
}
export async function loadMe() {
  const me = await api('/auth/me');
  csrf = me.csrf;
  return me;
}
export const setCsrf = (t) => { csrf = t; };

export function toast(msg, type = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, type === 'err' ? 5200 : 3200);
}

export const money = (c) => {
  const n = Number(c || 0) / 100;
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: n % 1 ? 2 : 0 });
};
export function fmtDate(iso, opts = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) {
  if (!iso) return 'TBD';
  return new Date(iso).toLocaleString(undefined, opts);
}
export const uid = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Math.random().toString(36).slice(2) + Date.now().toString(36));

export function formToObject(form) {
  const o = {};
  for (const [k, v] of new FormData(form).entries()) o[k] = typeof v === 'string' ? v.trim() : v;
  return o;
}

let openSheets = 0;
/** Bottom sheet on mobile, centered modal on desktop. */
export function sheet({ title, body, wide = false, onClose, label }) {
  const back = document.createElement('div');
  back.className = 'sheet-backdrop';
  back.innerHTML = String(html`<div class="sheet ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${label || title}">
    <div class="sheet-head"><h2>${title}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <div class="sheet-body">${body}</div></div>`);
  const prevFocus = document.activeElement;
  document.body.appendChild(back);
  document.body.style.overflow = 'hidden';
  openSheets++;
  const el = back.querySelector('.sheet');
  const close = () => {
    if (!back.isConnected) return;
    back.remove();
    openSheets--;
    if (!openSheets) document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
    prevFocus?.focus?.();
    onClose?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  back.querySelector('[data-close]').addEventListener('click', close);
  setTimeout(() => (el.querySelector('[autofocus]') || el.querySelector('input,select,textarea,button:not([data-close])'))?.focus({ preventScroll: true }), 50);
  return { el, close, setBody(h) { el.querySelector('.sheet-body').innerHTML = String(h); }, setTitle(t) { el.querySelector('.sheet-head h2').textContent = t; } };
}

export function confirmDialog({ title, message, confirmText = 'Confirm', danger = false, requireCheck = null, input = null }) {
  return new Promise((resolve) => {
    let done = false;
    const s = sheet({
      title,
      body: html`<div class="stack">
        <p>${message}</p>
        ${input ? html`<label class="field"><span>${input.label}</span><input name="val" value="${input.value || ''}" placeholder="${input.placeholder || ''}"></label>` : ''}
        ${requireCheck ? html`<label class="check"><input type="checkbox" name="ack"> <span>${requireCheck}</span></label>` : ''}
        <div class="row" style="justify-content:flex-end"><button class="btn btn-ghost" data-no>Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes ${requireCheck ? 'disabled' : ''}>${confirmText}</button></div>
      </div>`,
      onClose: () => { if (!done) resolve(false); },
    });
    const yes = s.el.querySelector('[data-yes]');
    s.el.querySelector('[name=ack]')?.addEventListener('change', (e) => { yes.disabled = !e.target.checked; });
    s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
    yes.addEventListener('click', () => {
      done = true;
      const val = s.el.querySelector('[name=val]')?.value;
      s.close();
      resolve(input ? { value: val } : true);
    });
  });
}

/** Live revision feed: SSE with automatic polling fallback. Calls onChange(revision) when the server revision advances. */
export function liveFeed(eventsUrl, pollFn, onChange) {
  let es = null;
  let pollTimer = null;
  let lastMsg = Date.now();
  const startPolling = () => {
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      if (document.hidden) return;
      try { await pollFn(); } catch { /* ignore */ }
    }, 4000);
  };
  const stopPolling = () => { clearInterval(pollTimer); pollTimer = null; };
  const connect = () => {
    if (!('EventSource' in window)) return startPolling();
    es = new EventSource(eventsUrl);
    es.addEventListener('rev', (e) => {
      lastMsg = Date.now();
      stopPolling();
      try { onChange(JSON.parse(e.data).revision); } catch { /* ignore */ }
    });
    es.addEventListener('open', () => { lastMsg = Date.now(); stopPolling(); pollFn().catch(() => {}); });
    es.addEventListener('error', () => { startPolling(); });
  };
  connect();
  // Watchdog: if the stream goes quiet (proxies), poll as a safety net.
  setInterval(() => { if (Date.now() - lastMsg > 60000) startPolling(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollFn().catch(() => {}); });
  return { close() { es?.close(); stopPolling(); } };
}

const TBD_TEAM = /\b(tbd|tba|champion|champions|winner|afc|nfc|home team|away team)\b/i;
/** True once a game has real teams (not a TBD playoff/Super Bowl placeholder). */
export function teamsDecided(g) {
  if (!g || g.autolink) return false;
  const ok = (t) => t && (t.name || t.abbr) && !TBD_TEAM.test(`${t.name || ''} ${t.abbr || ''}`);
  return ok(g.home) && ok(g.away);
}

/** Axis titles: the real team names when known, otherwise the organizer's labels. */
export function axisLabels(c, g) {
  if (!teamsDecided(g)) return { top: c.topLabel, left: c.leftLabel, topAbbr: c.topLabel.split(' ')[0], leftAbbr: c.leftLabel.split(' ')[0], decided: false };
  const [top, left] = c.topSide === 'home' ? [g.home, g.away] : [g.away, g.home];
  return { top: top.name || top.abbr, left: left.name || left.abbr, topAbbr: top.abbr || top.name, leftAbbr: left.abbr || left.name, decided: true };
}

export function teamBadge(team, cls = '') {
  const logo = safeUrl(team?.logo);
  return logo
    ? html`<img class="${cls}" src="${logo}" alt="" loading="lazy" width="40" height="40">`
    : html`<span class="tlogo ${cls}" style="${team?.color ? `background:${/^#[0-9a-f]{6}$/i.test(team.color) ? team.color : '#334155'};color:#fff` : ''}">${(team?.abbr || '?').slice(0, 4)}</span>`;
}

export function statusChip(status, isDemo) {
  const label = { draft: 'Draft', open: 'Open', closed: 'Closed', final: 'Final', archived: 'Archived' }[status] || status;
  return html`${isDemo ? html`<span class="chip chip-demo">Demo</span>` : ''}<span class="chip chip-${status}">${label}</span>`;
}

export function gameStateLabel(g) {
  if (!g) return '';
  if (g.state === 'pre') return fmtDate(g.startTime);
  if (g.state === 'half') return 'Halftime';
  if (g.state === 'post') return g.detail || 'Final';
  if (g.state === 'canceled') return 'Canceled';
  return g.detail || `Q${g.period} ${g.clock}`;
}

export function siteHeader(tenant, { title, sub, actions = '' } = {}) {
  const b = tenant.branding || {};
  const logo = safeUrl(b.logo);
  return html`<header class="site-header hero-${b.hero_style || 'dark'}">
    <div class="inner">
      ${logo ? html`<a href="${boot.base || '/'}"><img class="logo" src="${logo}" alt="${b.logo_alt || `${tenant.name} logo`}"></a>` : ''}
      <div class="titles">
        <div class="team">${tenant.name}${tenant.tagline ? html` <span style="opacity:.7">· ${tenant.tagline}</span>` : ''}</div>
        ${title ? html`<div class="event">${title}</div>` : ''}
        ${sub ? html`<div class="sub">${sub}</div>` : ''}
      </div>
      <div class="head-actions no-print">${actions}</div>
    </div>
  </header>`;
}

export const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
