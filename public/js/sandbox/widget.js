// Sandbox-only: a "SANDBOX" dock on every page plus a feedback panel that captures the screen, open dialog,
// a picked element, recent API calls and JS errors so each report can be acted on without a back-and-forth.
import { api, boot, html, loadMe } from '../core.js';

const MAX_LOG = 15;
const requests = [];
const errors = [];
const push = (list, item) => { list.push(item); if (list.length > MAX_LOG) list.shift(); };
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const stamp = () => new Date().toISOString().slice(11, 19);

// ---- passive capture ----
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const method = String(init.method || input?.method || 'GET').toUpperCase();
  const log = url.origin === location.origin && url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/sandbox/feedback');
  const t0 = performance.now();
  try {
    const res = await realFetch(input, init);
    if (log) push(requests, { at: stamp(), method, path: clip(url.pathname + url.search, 200), status: res.status, ms: Math.round(performance.now() - t0) });
    return res;
  } catch (err) {
    if (log) push(requests, { at: stamp(), method, path: clip(url.pathname + url.search, 200), status: 'network-error', ms: Math.round(performance.now() - t0) });
    throw err;
  }
};
window.addEventListener('error', (e) => push(errors, { at: stamp(), msg: clip(`${e.message} @ ${(e.filename || '').replace(location.origin, '')}:${e.lineno}:${e.colno}`, 400) }));
window.addEventListener('unhandledrejection', (e) => push(errors, { at: stamp(), msg: clip(`Unhandled rejection: ${e.reason?.stack || e.reason}`, 400) }));
const realError = console.error.bind(console);
console.error = (...args) => {
  push(errors, { at: stamp(), msg: clip(`console.error: ${args.map((a) => (a instanceof Error ? a.stack : typeof a === 'object' ? JSON.stringify(a) : a)).join(' ')}`, 400) });
  realError(...args);
};

// ---- what is on screen ----
const ours = (el) => el?.closest?.('.sbx-dock, .sbx-panel, .sbx-pick');
// Team pages may live on <team>.sandbox.<domain>; the console is always on the sandbox apex.
const CONSOLE = `${String(boot.apex || '/').replace(/\/$/, '')}/sandbox`;

function topDialog() {
  const el = [...document.querySelectorAll('.sheet-backdrop .sheet, [role="dialog"]:not(.sbx-panel)')].filter((d) => d.isConnected && d.offsetParent !== null).pop();
  return el ? { el, title: clip(el.getAttribute('aria-label') || el.querySelector('h2, h3')?.textContent || 'Dialog', 120) } : null;
}

function screenLabel() {
  const parts = [boot.page || document.body.className.split(' ').filter(Boolean)[0] || 'page'];
  if (boot.tenant?.slug) parts.push(`team ${boot.tenant.slug}`);
  if (boot.contestSlug) parts.push(`pool ${boot.contestSlug}`);
  const q = new URLSearchParams(location.search);
  if (q.get('tab')) parts.push(`tab=${q.get('tab')}`);
  if (location.hash) parts.push(location.hash);
  const tab = document.querySelector('#app [role="tab"][aria-selected="true"], #app .tabs .active, #app [aria-current="page"]');
  if (tab) parts.push(`active "${clip(tab.textContent, 40)}"`);
  const h = document.querySelector('#app h1, #app h2');
  if (h) parts.push(`heading "${clip(h.textContent, 60)}"`);
  return clip(parts.join(' · '), 200);
}

function selectorOf(el) {
  const parts = [];
  for (let n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 7; n = n.parentElement) {
    let s = n.tagName.toLowerCase();
    if (n.id) { parts.unshift(`${s}#${n.id}`); break; }
    const cls = [...n.classList].filter((c) => !/^(is-|flash)/.test(c)).slice(0, 3);
    if (cls.length) s += `.${cls.join('.')}`;
    const data = [...n.attributes].find((a) => a.name.startsWith('data-') || a.name === 'name' || a.name === 'aria-label');
    if (data) s += `[${data.name}${data.value && data.value.length <= 30 ? `="${data.value}"` : ''}]`;
    parts.unshift(s);
  }
  return parts.join(' > ');
}

function describe(el) {
  const r = el.getBoundingClientRect();
  return {
    selector: selectorOf(el), tag: el.tagName.toLowerCase(),
    text: clip(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('alt') || '', 200),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
  };
}

const visibleText = (root) => String(root?.innerText || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3000);

// ---- UI ----
let me = null;
let panel = null;
let picked = null;
let dialog = null;

const dock = document.createElement('div');
dock.className = 'sbx-dock';
document.body.appendChild(dock);
function renderDock() {
  dock.innerHTML = String(html`<span class="sbx-tag" title="Isolated sandbox — separate database, email is captured, nothing here is real">SANDBOX</span>
    ${me?.user && boot.page !== 'sandbox' && (boot.tenant || me.user.isPlatformAdmin) ? html`<a class="sbx-btn" href="${boot.tenant ? `${boot.base || ''}/admin/sandbox` : CONSOLE}" title="Sandbox tools">⚙︎</a>` : ''}
    <button class="sbx-btn sbx-fb" type="button" title="Leave feedback about this screen">💬</button>`);
}
renderDock();
loadMe().then((m) => { me = m; renderDock(); }).catch(() => {});

dock.addEventListener('click', (e) => { if (e.target.closest('.sbx-fb')) openPanel(); });
// Opening from the dock must not dismiss a dialog underneath.
dock.addEventListener('mousedown', (e) => e.stopPropagation());

function openPanel() {
  dialog = topDialog();
  if (panel) { panel.remove(); panel = null; }
  panel = document.createElement('section');
  panel.className = 'sbx-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Sandbox feedback');
  document.body.appendChild(panel);
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); } });
  panel.addEventListener('mousedown', (e) => e.stopPropagation());
  renderPanel();
}

function closePanel() { panel?.remove(); panel = null; picked = null; }

function renderPanel(sent = null) {
  if (!panel) return;
  const signedIn = Boolean(me?.user);
  panel.innerHTML = String(html`<div class="sbx-head"><b>💬 Sandbox feedback</b><button class="icon-btn" type="button" data-sbx-close aria-label="Close">✕</button></div>
    ${sent ? html`<div class="notice ok small">Saved as #${sent}. Thanks!${me?.user?.isPlatformAdmin ? html` <a href="${CONSOLE}#feedback">View all</a>` : ''}</div>` : ''}
    ${!signedIn ? html`<p class="small">Sign in to the sandbox to leave feedback.</p><a class="btn btn-primary btn-sm" href="/login?next=${encodeURIComponent(location.pathname + location.search)}">Sign in</a>` : html`
    <form class="stack" data-sbx-form>
      <div class="sbx-ctx small">
        <div><span class="muted">Screen</span> ${screenLabel()}</div>
        ${dialog ? html`<div><span class="muted">Dialog</span> “${dialog.title}”</div>` : ''}
        <div><span class="muted">Element</span> ${picked ? html`<code>${clip(picked.selector, 90)}</code> <button class="link-btn" type="button" data-sbx-unpick>clear</button>` : html`<button class="link-btn" type="button" data-sbx-pick>📍 Point at it</button>`}</div>
      </div>
      <div class="row" style="gap:.5rem">
        <label class="field" style="flex:1"><span>Type</span><select class="input" name="kind">
          <option value="bug">🐞 Bug</option><option value="ux">🧭 Confusing / UX</option><option value="copy">✏️ Wording</option><option value="idea">💡 Idea</option><option value="praise">👍 Works well</option></select></label>
        <label class="field" style="flex:1"><span>Severity</span><select class="input" name="severity">
          <option value="low">Low</option><option value="normal" selected>Normal</option><option value="high">High</option><option value="blocker">Blocker</option></select></label>
      </div>
      <label class="field"><span>What happened / what should change?</span><textarea class="input" name="message" rows="4" maxlength="4000" required placeholder="e.g. After reserving 3 squares the total still showed 2."></textarea></label>
      <label class="check small"><input type="checkbox" name="text" checked> Include the text on this screen</label>
      <div class="row" style="justify-content:flex-end"><button class="btn btn-primary btn-sm" type="submit">Send feedback</button></div>
    </form>`}`);
  panel.querySelector('[data-sbx-close]').addEventListener('click', closePanel);
  panel.querySelector('[data-sbx-pick]')?.addEventListener('click', startPick);
  panel.querySelector('[data-sbx-unpick]')?.addEventListener('click', () => { picked = null; renderPanel(); });
  panel.querySelector('[data-sbx-form]')?.addEventListener('submit', submit);
  setTimeout(() => panel?.querySelector('textarea')?.focus(), 30);
}

async function submit(e) {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('[type=submit]');
  btn.disabled = true;
  const root = dialog?.el?.isConnected ? dialog.el : document.querySelector('#main') || document.querySelector('#app');
  try {
    const { id } = await api('/sandbox/feedback', {
      method: 'POST',
      body: {
        kind: f.kind.value, severity: f.severity.value, message: f.message.value,
        pageUrl: location.href.slice(0, 500), screen: screenLabel(), modal: dialog?.title || '', element: picked,
        context: {
          title: document.title, ua: navigator.userAgent, touch: matchMedia('(pointer: coarse)').matches, scrollY: Math.round(scrollY),
          viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
          boot: { page: boot.page, tenant: boot.tenant?.slug, contest: boot.contestSlug, version: boot.version },
          requests: [...requests], errors: [...errors], visibleText: f.text.checked ? visibleText(root) : '',
        },
      },
    });
    picked = null;
    renderPanel(id);
  } catch (err) {
    btn.disabled = false;
    const n = document.createElement('p');
    n.className = 'small';
    n.style.color = 'var(--danger, #b91c1c)';
    n.textContent = err.message;
    f.appendChild(n);
  }
}

// ---- element picker ----
// Touch events stay untouched: cancelling them would suppress the click we pick on.
const BLOCKED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup'];
function startPick() {
  const keep = { kind: panel.querySelector('[name=kind]')?.value, severity: panel.querySelector('[name=severity]')?.value, message: panel.querySelector('[name=message]')?.value };
  panel.style.display = 'none';
  const box = document.createElement('div');
  box.className = 'sbx-pick';
  const hint = document.createElement('div');
  hint.className = 'sbx-pick sbx-pick-hint';
  hint.textContent = 'Tap the thing you mean · Esc to cancel';
  document.body.append(box, hint);
  const block = (e) => { if (!ours(e.target)) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } };
  const move = (e) => {
    if (ours(e.target)) return;
    const r = e.target.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  const done = (el) => {
    for (const t of BLOCKED) document.removeEventListener(t, block, true);
    document.removeEventListener('pointermove', move, true);
    document.removeEventListener('click', choose, true);
    document.removeEventListener('keydown', esc, true);
    box.remove();
    hint.remove();
    if (el) picked = describe(el);
    if (!panel) return;
    panel.style.display = '';
    renderPanel();
    if (keep.kind) panel.querySelector('[name=kind]').value = keep.kind;
    if (keep.severity) panel.querySelector('[name=severity]').value = keep.severity;
    if (keep.message) panel.querySelector('[name=message]').value = keep.message;
  };
  const choose = (e) => { if (ours(e.target)) return; block(e); done(e.target); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(null); } };
  for (const t of BLOCKED) document.addEventListener(t, block, true);
  document.addEventListener('pointermove', move, true);
  document.addEventListener('click', choose, true);
  document.addEventListener('keydown', esc, true);
}
