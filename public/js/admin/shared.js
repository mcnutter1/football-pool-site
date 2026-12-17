// State shared across admin modules (kept separate from the entry module to avoid duplicate instances).
import { $, api, boot, html, money, sheet, toast, fmtDate } from '../core.js';

export const T = boot.tenant.slug;
export const ROOT = `${boot.base}/admin`;
export const ctx = { me: null, info: null };

let router = () => {};
export const setRouter = (fn) => { router = fn; };

export function navigate(path, { replace = false } = {}) {
  const url = path.startsWith(ROOT) ? path : `${ROOT}${path}`;
  history[replace ? 'replaceState' : 'pushState']({}, '', url);
  router();
}
export const view = () => $('#view');
export const setView = (h) => { view().innerHTML = String(h); window.scrollTo(0, 0); };

const PERIODS = [['q1', '1st Quarter'], ['q2', 'Halftime'], ['q3', '3rd Quarter'], ['final', 'Final']];

/** Mirrors server potInfo(): live dollar preview of quarter payouts while editing. */
export function payoutPreview({ priceCents, cells, sold, mode, poolPct, basis, periods, games = 1 }) {
  const n = Math.max(1, games);
  const calc = (count) => {
    const each = mode === 'fixed' ? PERIODS.reduce((a, [k]) => a + (periods[k] || 0), 0) : null;
    const pool = mode === 'fixed' ? each * n : Math.floor(((basis === 'full' ? cells : count) * priceCents * poolPct) / 100);
    const gamePool = mode === 'fixed' ? each : Math.floor(pool / n);
    const active = PERIODS.filter(([k]) => (periods[k] || 0) > 0);
    let used = 0;
    const amounts = active.map(([k, label], i) => {
      const amt = mode === 'fixed' ? periods[k] : i === active.length - 1 ? gamePool - used : Math.floor((gamePool * periods[k]) / 100);
      used += amt;
      return [label, amt];
    });
    return { pool, amounts, gross: count * priceCents };
  };
  const now = calc(sold);
  const full = calc(cells);
  const showFull = mode !== 'fixed' && basis === 'sold' && sold < cells;
  const sum = mode === 'fixed' ? null : PERIODS.reduce((a, [k]) => a + (periods[k] || 0), 0);
  return html`<div class="notice ${sum != null && sum !== 100 ? 'warn' : 'info'}" style="margin-top:.25rem">
    <b>Payout preview</b>${n > 1 ? html` — <b>${n} games</b> share one board; prizes below are paid <b>for each game</b>` : ''}${sum != null && sum !== 100 ? html` — quarter percentages add up to ${sum}%, they must total 100%` : ''}
    <table class="table" style="margin-top:.5rem;background:transparent"><thead><tr><th></th><th>${mode === 'fixed' ? 'Prize' : basis === 'full' ? 'Prize (full board)' : `Now (${sold} sold)`}</th>${showFull ? html`<th>If all ${cells} sell</th>` : ''}</tr></thead>
      <tbody>${now.amounts.map(([label, amt], i) => html`<tr><td>${label}${n > 1 ? ' (each game)' : ''}</td><td><b>${money(amt)}</b></td>${showFull ? html`<td>${money(full.amounts[i][1])}</td>` : ''}</tr>`)}
        <tr><td><b>Total prizes${n > 1 ? ` (all ${n} games)` : ''}</b></td><td><b>${money(now.pool)}</b></td>${showFull ? html`<td>${money(full.pool)}</td>` : ''}</tr>
        <tr><td>Team keeps</td><td>${money(Math.max(0, now.gross - now.pool))}</td>${showFull ? html`<td>${money(Math.max(0, full.gross - full.pool))}</td>` : ''}</tr></tbody></table>
    ${mode !== 'fixed' && basis === 'full' && full.pool > now.gross ? html`<p class="small" style="margin:.4rem 0 0">⚠️ Prizes are paid as if all ${cells} squares sell — with ${sold} sold, the team would cover ${money(full.pool - now.gross)} beyond what's collected.</p>` : ''}
  </div>`;
}
/** Replace #view with a clean node so delegated listeners from the previous page don't pile up. */
export function freshView() {
  const old = view();
  const el = old.cloneNode(false);
  old.replaceWith(el);
  return el;
}

const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

const MAIL_ICON = { clicked: '🖱', opened: '👀', delivered: '📬', sent: '📤', auto: '🤖', bounced: '⛔', complained: '🚫', failed: '⚠️', logged: '📝', delayed: '⏳', queued: '⏳' };
/** Small status pill for an email summary's status. */
export const mailBadge = (s) => html`<span class="mail-badge k-${s.key}">${MAIL_ICON[s.key] || '✉️'} ${s.label}</span>`;

const EVENT_LABEL = {
  open: 'Opened', click: 'Link followed', click_confirmed: 'Click confirmed in a browser', delivered: 'Delivered to the mail server',
  bounced: 'Bounced', complained: 'Marked as spam', delayed: 'Delivery delayed',
};

/** Full view of one sent email: headers, delivery/open status, tracking events and an exact copy of the message. */
export async function emailSheet(id) {
  const s = sheet({ title: '✉️ Email', wide: true, body: html`<div class="page-loading" style="min-height:200px"><div class="spinner"></div></div>` });
  s.el.classList.add('email-sheet');
  let d;
  try { d = await api(`/admin/t/${T}/emails/${id}`); } catch (err) { s.setBody(html`<p class="notice warn">${err.message}</p>`); return; }
  const e = d.email;
  const when = (iso) => (iso ? fmtDate(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '');
  const bad = ['bounced', 'complained', 'failed'].includes(e.status.key);
  const steps = [
    ['Sent', e.sentAt || (e.status.key === 'logged' ? e.createdAt : null), e.status.key !== 'failed'],
    ['Delivered', e.deliveredAt, Boolean(e.deliveredAt)],
    ['Opened', e.openedAt, Boolean(e.openedAt)],
  ];
  const isOwner = ['owner', 'platform'].includes(ctx.info?.role);
  s.setTitle(`✉️ ${e.subject}`);
  s.setBody(html`<div class="stack">
    <div class="mail-head"><span class="chip">${e.kindLabel}</span>${mailBadge(e.status)}${e.tracked ? '' : html`<span class="chip" title="Sent before tracking was available">Not tracked</span>`}</div>
    <ol class="mail-steps ${bad ? 'is-bad' : ''}">${steps.map(([l, at, done]) => html`<li class="${done ? 'done' : ''}"><b>${l}</b><small>${done && at ? when(at) : done ? '✓' : '—'}</small></li>`)}
      ${bad ? html`<li class="bad"><b>${e.status.label}</b><small>${e.bounceType || ''}</small></li>` : ''}</ol>
    ${e.autoOpens && !e.openedAt ? html`<p class="notice info small" style="margin:0">🤖 ${e.autoOpens} automatic open${e.autoOpens === 1 ? '' : 's'} (privacy proxy or security scanner) — not counted as read.</p>` : ''}
    <dl class="kv mail-kv"><dt>To</dt><dd>${e.to}</dd><dt>From</dt><dd>${e.from || '—'}</dd><dt>Reply-to</dt><dd>${e.replyTo || html`<span class="muted">Not set — replies went to the From address</span>`}</dd>
      <dt>Sent</dt><dd>${when(e.sentAt || e.createdAt)}${e.sentBy ? html` <span class="muted">by ${e.sentBy}</span>` : html` <span class="muted">automatically</span>`}</dd>
      ${d.contest ? html`<dt>Pool</dt><dd><a href="${ROOT}/contests/${d.contest.id}?tab=activity" data-link data-close-sheet>${d.contest.title}</a></dd>` : ''}
      ${d.order ? html`<dt>Entry</dt><dd>${isOwner ? html`<a href="${ROOT}/contributors?order=${d.order.id}" data-link data-close-sheet>${d.order.name}</a>` : d.order.name} <span class="mono small muted">${d.order.reference}</span></dd>` : ''}
      <dt>Opens</dt><dd>${e.opens} by a person${e.autoOpens ? html` · <span class="muted">${e.autoOpens} automatic</span>` : ''} · ${e.clicks} click${e.clicks === 1 ? '' : 's'}</dd>
      ${e.error ? html`<dt>Error</dt><dd style="color:var(--danger)">${e.error}</dd>` : ''}</dl>
    <div class="seg mail-tabs" role="tablist"><button type="button" data-mail-tab="html" aria-pressed="true">Email</button><button type="button" data-mail-tab="text" aria-pressed="false">Plain text</button>
      <button type="button" data-mail-tab="events" aria-pressed="false">Tracking <span>${d.events.length}</span></button></div>
    <div data-mail-pane="html"><div class="remind-preview"><div class="rp-bar"><span class="rp-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="rp-subject">${e.subject}</span></div>
      <iframe title="Copy of the email as sent" sandbox="" referrerpolicy="no-referrer"></iframe></div>
      <p class="small muted" style="margin:.4rem 0 0">${e.rebuilt ? 'Rebuilt from the saved details — this email was sent before full copies were kept, so small details may differ.' : 'Exact copy of what was sent.'} Viewing it here never counts as an open.</p></div>
    <pre class="mail-text" data-mail-pane="text" hidden>${e.text}</pre>
    <div data-mail-pane="events" hidden>${d.events.length ? html`<ol class="mail-events">${d.events.slice().reverse().map((x) => html`<li class="${x.machine ? 'is-auto' : ''}">
        <div class="me-top"><b>${EVENT_LABEL[x.type] || x.type}</b>${x.type === 'open' || x.type.startsWith('click') ? html`<span class="mail-badge ${x.machine ? 'k-auto' : 'k-opened'}">${x.machine ? '🤖 Automatic' : '🙋 Person'}</span>` : ''}<time>${when(x.created_at)}</time></div>
        ${x.reason ? html`<div class="small">${x.reason}</div>` : ''}
        ${x.url ? html`<div class="small mono ellipsis">↗ ${x.url}</div>` : ''}
        ${x.detail?.recipients?.length ? html`<div class="small">${x.detail.recipients.map((r) => `${r.email}: ${r.diagnostic || r.status || ''}`).join(' · ')}</div>` : ''}
        ${x.user_agent || x.ip ? html`<div class="small muted ellipsis" title="${x.user_agent || ''}">${x.ip || ''}${x.ip && x.user_agent ? ' · ' : ''}${x.user_agent || ''}</div>` : ''}</li>`)}</ol>`
      : html`<p class="muted small">${e.tracked ? 'No delivery or open events yet.' : 'This email was sent before tracking was turned on.'}</p>`}
      <p class="small muted" style="margin:.6rem 0 0">Opens are detected with a tiny image; automatic fetches by Apple Mail Privacy Protection, Gmail/Outlook security scanners and bots are labelled 🤖 and ignored. Clicks only count once a real browser confirms them.</p></div>
  </div>`);
  const frame = s.el.querySelector('iframe');
  frame.srcdoc = e.html || `<pre style="font-family:system-ui,sans-serif;white-space:pre-wrap;padding:16px">${e.text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre>`;
  s.el.addEventListener('click', (ev) => {
    const tab = ev.target.closest('[data-mail-tab]');
    if (tab) {
      s.el.querySelectorAll('[data-mail-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b === tab)));
      s.el.querySelectorAll('[data-mail-pane]').forEach((p) => { p.hidden = p.dataset.mailPane !== tab.dataset.mailTab; });
    }
    if (ev.target.closest('[data-close-sheet]')) s.close();
  });
}

/** Choose standard/final reminder, preview the branded email and send it via SES. */
export function reminderSheet({ contestId, order, summary, onSent }) {
  const url = `/admin/t/${T}/c/${contestId}/orders/${order.id}/remind`;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const def = new Date(Date.now() + 48 * 3600e3);
  def.setMinutes(0, 0, 0);
  const s = sheet({
    title: 'Send payment reminder',
    wide: true,
    body: html`<form class="remind-form" novalidate>
      <div class="remind-to"><span class="avatar">${(order.full_name || '?').slice(0, 1).toUpperCase()}</span>
        <span><b>${order.full_name}</b><small>${order.email}</small><small>${summary}</small></span></div>
      ${order.reminded_at ? html`<p class="remind-last">✉️ Reminded ${order.reminder_count > 1 ? `${order.reminder_count} times · last ` : ''}${fmtDate(order.reminded_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${order.reminder_kind === 'final' ? ' (final notice)' : ''}</p>` : ''}
      <fieldset class="remind-kinds"><legend class="sr-only">Reminder type</legend>
        <label class="remind-kind"><input type="radio" name="kind" value="standard" ${order.reminder_kind === 'standard' ? '' : 'checked'}>
          <span class="rk-ico" aria-hidden="true">🔔</span><span><b>Standard reminder</b><small>A friendly nudge with the amount due and how to pay.</small></span></label>
        <label class="remind-kind is-final"><input type="radio" name="kind" value="final" ${order.reminder_kind === 'standard' ? 'checked' : ''}>
          <span class="rk-ico" aria-hidden="true">⏰</span><span><b>Final reminder</b><small>Says their spot will be released if it isn't paid by a deadline.</small></span></label>
      </fieldset>
      <label class="field remind-release" hidden><span>Release if unpaid by</span><input type="datetime-local" name="releaseAt" value="${toLocalInput(def)}" min="${toLocalInput(new Date())}">
        <span class="hint">Shown in the email. Nothing is released automatically — release the spot yourself if they don't pay.</span></label>
      ${ctx.info?.emailEnabled === false ? html`<p class="notice warn small">Email sending isn't set up yet, so this reminder will be logged but not delivered.</p>` : ''}
      <div class="remind-preview"><div class="rp-bar"><span class="rp-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="rp-subject">Loading preview…</span></div>
        <iframe title="Email preview" sandbox="" referrerpolicy="no-referrer"></iframe></div>
      <p class="error-text" data-error role="alert"></p>
      <div class="sheet-foot"><button class="btn grow" type="button" data-cancel>Cancel</button><button class="btn btn-primary grow" type="submit" data-send>✉️ Send reminder</button></div>
    </form>`,
  });
  const f = s.el.querySelector('form');
  const rel = f.querySelector('.remind-release');
  const frame = f.querySelector('iframe');
  const err = f.querySelector('[data-error]');
  const send = f.querySelector('[data-send]');
  const body = () => {
    const kind = f.querySelector('[name=kind]:checked').value;
    return { kind, tz, ...(kind === 'final' && f.releaseAt.value ? { releaseAt: new Date(f.releaseAt.value).toISOString() } : {}) };
  };
  let seq = 0;
  let timer = null;
  const preview = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const n = ++seq;
      try {
        const r = await api(url, { method: 'POST', body: { ...body(), preview: true } });
        if (n !== seq) return;
        f.querySelector('.rp-subject').textContent = r.subject;
        frame.srcdoc = r.html;
        err.textContent = '';
      } catch (e) { if (n === seq) err.textContent = e.message; }
    }, 200);
  };
  const sync = () => {
    const final = body().kind === 'final';
    rel.hidden = !final;
    send.classList.toggle('btn-danger', final);
    send.classList.toggle('btn-primary', !final);
    send.textContent = final ? '⏰ Send final reminder' : '✉️ Send reminder';
    preview();
  };
  f.addEventListener('change', sync);
  f.querySelector('[data-cancel]').addEventListener('click', () => s.close());
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    send.disabled = true;
    try {
      const r = await api(url, { method: 'POST', body: body() });
      s.close();
      toast(r.logged ? 'Reminder logged (email sending is not configured)' : `Reminder sent to ${order.email}`, 'ok');
      onSent?.();
    } catch (e2) { err.textContent = e2.message; send.disabled = false; }
  });
  sync();
}
