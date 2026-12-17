// Admin SPA: layout, router, dashboard, branding, team, account.
import { $, api, boot, html, loadMe, money, on, safeUrl, sheet, statusChip, toast, confirmDialog, fmtDate, teamBadge, gameStateLabel } from '../core.js';
import { T, ROOT, ctx, navigate, view, setView, setRouter, freshView, reminderSheet, emailSheet, mailBadge } from './shared.js';

const app = $('#app');

const NAV = [
  ['/', '🏈', 'Pools'],
  ['/contests/new', '＋', 'New pool'],
  ['/branding', '🎨', 'Branding'],
  ['/team', '👥', 'Team'],
];

function layout() {
  const t = ctx.info.tenant;
  const logo = safeUrl(t.branding.logo);
  app.innerHTML = String(html`<div class="admin">
    <aside class="admin-side">
      <a class="brand" href="${ROOT}" data-link>${logo ? html`<img src="${logo}" alt="">` : ''}<span style="min-width:0"><b>${t.name}</b><small>Pool admin</small></span></a>
      <div class="site-switch"><button class="site-switch-btn" data-action="sites" aria-haspopup="true" aria-expanded="false" title="Switch team site">⇄<span class="hide-mobile"> Switch team</span></button></div>
      <nav class="admin-nav" aria-label="Admin">
        ${NAV.map(([p, i, l]) => html`<a href="${ROOT}${p === '/' ? '' : p}" data-link data-nav="${p}"><span class="ico">${i}</span>${l}</a>`)}
        ${['owner', 'platform'].includes(ctx.info.role) ? html`<a href="${ROOT}/contributors" data-link data-nav="/contributors"><span class="ico">📇</span>Contributors</a>` : ''}
        ${boot.sandbox ? html`<a href="${ROOT}/sandbox" data-link data-nav="/sandbox"><span class="ico">🧪</span>Sandbox tools</a>` : ''}
        <a href="${ROOT}/account" data-link data-nav="/account"><span class="ico">👤</span>Account</a>
        <a href="${boot.base || '/'}" target="_blank" rel="noopener"><span class="ico">↗</span>View public site</a>
      </nav>
      <div class="side-foot user-menu">
        <button aria-haspopup="true" aria-expanded="false" data-action="menu" title="${ctx.me.user.email}">${(ctx.me.user.name || '?').slice(0, 1).toUpperCase()}</button>
        <span class="small hide-mobile" style="opacity:.8;overflow:hidden;text-overflow:ellipsis">${ctx.me.user.name}</span>
      </div>
    </aside>
    <main id="view" class="admin-main"></main>
    <nav class="admin-mobile-nav" aria-label="Admin">
      ${NAV.map(([p, i, l]) => html`<a href="${ROOT}${p === '/' ? '' : p}" data-link data-nav="${p}"><span class="ico">${i}</span><span class="lbl">${l}</span></a>`)}
      <button type="button" data-action="more" data-nav="/more" aria-haspopup="dialog"><span class="ico">☰</span><span class="lbl">More</span></button>
    </nav>
  </div>`);
}

function moreSheet() {
  const isOwner = ['owner', 'platform'].includes(ctx.info.role);
  const others = ctx.me.tenants.filter((t) => t.slug !== T);
  const s = sheet({
    title: 'More',
    body: html`<div class="more-user"><span class="avatar">${(ctx.me.user.name || '?').slice(0, 1).toUpperCase()}</span><span><b>${ctx.me.user.name}</b><small>${ctx.me.user.email}</small></span></div>
      <nav class="more-list" aria-label="More">
        ${boot.sandbox ? html`<a href="${ROOT}/sandbox" data-link><span class="ico">🧪</span>Sandbox tools<small>Sell out, simulate games, captured email</small></a>` : ''}
        ${isOwner ? html`<a href="${ROOT}/contributors" data-link autofocus><span class="ico">📇</span>Contributors<small>Everyone who has entered your pools</small></a>` : ''}
        <a href="${ROOT}/account" data-link ${isOwner ? '' : 'autofocus'}><span class="ico">👤</span>Account & password</a>
        <a href="${boot.base || '/'}" target="_blank" rel="noopener"><span class="ico">↗</span>View public site</a>
        ${ctx.me.user.isPlatformAdmin ? html`<a href="${boot.apex}platform"><span class="ico">🛡</span>Platform admin</a>` : ''}
      </nav>
      ${others.length ? html`<div class="more-label">Switch team site</div><nav class="more-list">${others.map((t) => html`<a href="${t.adminUrl}"><span class="ico">⇄</span>${t.name}<small>${t.slug}.${boot.baseDomain} · ${t.role}</small></a>`)}</nav>` : ''}
      <nav class="more-list"><a href="${boot.apex}login?choose=1"><span class="ico">＋</span>Create another team site</a>
        <button type="button" data-action="logout"><span class="ico">⏻</span>Sign out</button></nav>`,
  });
  s.el.addEventListener('click', (e) => { if (e.target.closest('a[data-link]')) s.close(); });
}

function sitesMenu(btn) {
  const existing = document.querySelector('.menu');
  if (existing) { existing.remove(); return; }
  const m = document.createElement('div');
  m.className = 'menu site-menu';
  m.innerHTML = String(html`<div class="who">Your team sites</div>
    ${ctx.me.tenants.map((t) => html`<a href="${t.adminUrl}" class="${t.slug === T ? 'current' : ''}">${t.slug === T ? '✓ ' : ''}${t.name}<small>${t.slug}.${boot.baseDomain} · ${t.role}</small></a>`)}
    <hr><a href="${boot.apex}login?choose=1">＋ Create another team site</a>`);
  btn.parentElement.appendChild(m);
  btn.setAttribute('aria-expanded', 'true');
  setTimeout(() => document.addEventListener('click', function close(e) { if (!m.contains(e.target) && !btn.contains(e.target)) { m.remove(); btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', close); } }), 0);
}

function userMenu(btn) {
  const existing = document.querySelector('.menu');
  if (existing) { existing.remove(); btn.setAttribute('aria-expanded', 'false'); return; }
  const m = document.createElement('div');
  m.className = 'menu';
  m.style.cssText = window.innerWidth >= 960 ? 'left:0;right:auto;bottom:calc(100% + 8px);top:auto' : '';
  m.innerHTML = String(html`<div class="who">${ctx.me.user.name}<br>${ctx.me.user.email}</div><hr>
    <a href="${ROOT}/account" data-link>Account & password</a>
    <a href="${boot.base || '/'}" target="_blank" rel="noopener">View public site ↗</a>
    ${ctx.me.user.isPlatformAdmin ? html`<a href="${boot.apex}platform">Platform admin</a>` : ''}
    <hr><button data-action="logout">Sign out</button>`);
  btn.parentElement.appendChild(m);
  btn.setAttribute('aria-expanded', 'true');
  setTimeout(() => document.addEventListener('click', function close(e) { if (!m.contains(e.target) && e.target !== btn) { m.remove(); document.removeEventListener('click', close); } }), 0);
}

// ---------------- Dashboard ----------------
async function dashboard() {
  setView(html`<div class="page-loading"><div class="spinner"></div></div>`);
  const [{ contests }, unpaid, prizes] = await Promise.all([api(`/admin/t/${T}/contests`), api(`/admin/t/${T}/unpaid`).catch(() => ({ orders: [] })), api(`/admin/t/${T}/payouts`).catch(() => ({ payouts: [] }))]);
  const live = contests.filter((c) => c.status !== 'archived');
  const sold = live.reduce((a, c) => a + c.stats.sold, 0);
  const collected = live.reduce((a, c) => a + c.stats.collectedCents, 0);
  const outstanding = live.reduce((a, c) => a + c.stats.outstandingCents, 0);
  const t = ctx.info.tenant;
  const welcome = new URLSearchParams(location.search).get('welcome') || !contests.length;
  setView(html`
    ${welcome ? html`<div class="welcome"><h2>Welcome to TeamPoolHub! 🎉</h2>
      <p>Your site is live at <b>${t.publicUrl.replace(/^https?:\/\//, '')}</b>. Here's how to get rolling:</p>
      <ul class="checklist" style="margin:.75rem 0 1rem">
        <li class="${t.branding.logo ? 'done' : ''}">Add your logo & team colors</li>
        <li class="${contests.some((c) => !c.isDemo) ? 'done' : ''}">Create your first pool</li>
        <li class="${contests.some((c) => c.isDemo) ? 'done' : ''}">Test it with a simulated demo game</li>
        <li class="${contests.some((c) => c.status === 'open' && !c.isDemo) ? 'done' : ''}">Open it and share the link</li>
      </ul>
      <div class="row"><a class="btn" href="${ROOT}/contests/new" data-link>Create a pool</a><a class="btn btn-ghost" href="${ROOT}/branding" data-link>Set up branding</a></div></div>` : ''}
    ${payoutCard(prizes.payouts)}
    ${unpaidCard(unpaid.orders)}
    <div class="page-head"><div><h1>Pools</h1><p class="muted" style="margin:0">${t.name}</p></div>
      <div class="actions"><a class="btn btn-primary" href="${ROOT}/contests/new" data-link>＋ New pool</a></div></div>
    <div class="kpis">
      <div class="kpi"><span>Open pools</span><b>${live.filter((c) => c.status === 'open').length}</b><small>${live.length} total</small></div>
      <div class="kpi"><span>Entries sold</span><b>${sold}</b><small>squares + entries</small></div>
      <div class="kpi"><span>Collected</span><b style="color:var(--ok)">${money(collected)}</b><small>marked paid</small></div>
      <div class="kpi"><span>Outstanding</span><b style="color:var(--warn)">${money(outstanding)}</b><small>reserved, unpaid</small></div>
    </div>
    ${contests.length ? html`<div class="contest-rows">${contests.map((c) => {
      const g = c.games[0];
      const pct = c.stats.total ? Math.round((c.stats.sold / c.stats.total) * 100) : null;
      return html`<a class="contest-row" href="${ROOT}/contests/${c.id}" data-link>
        <div style="min-width:0"><div class="row" style="gap:.4rem;margin-bottom:.25rem">${statusChip(c.status, c.isDemo)}<span class="chip">${c.type === 'squares' ? `Squares ${c.settings.grid}×${c.settings.grid}` : c.settings.scoring === 'confidence' ? "Confidence pick'em" : "Pick'em"}</span></div>
          <h3>${c.title}</h3>
          <div class="meta">${g ? html`<span class="row" style="gap:.3rem">${c.games.length > 1 ? `${c.games.length} games` : html`${teamBadge(g.away)} ${g.away.abbr} @ ${g.home.abbr} ${teamBadge(g.home)}`}</span><span>${gameStateLabel(g)}</span>` : html`<span>No game linked</span>`}
            <span>/${c.slug}</span></div></div>
        <div style="text-align:right"><b style="font-family:var(--font-head);font-size:1.4rem">${c.stats.sold}${c.stats.total ? html`<span class="muted" style="font-size:.9rem">/${c.stats.total}</span>` : ''}</b><div class="small muted">${money(c.stats.collectedCents)} paid</div></div>
        ${pct != null ? html`<div class="progress"><i style="width:${pct}%"></i></div>` : ''}
      </a>`;
    })}</div>` : html`<div class="empty card"><div class="big">🏈</div><h2>No pools yet</h2><p>Create a squares board or pick'em in a couple of minutes.</p><a class="btn btn-primary" href="${ROOT}/contests/new" data-link>Create your first pool</a></div>`}
  `);
}

const PAYOUT_TODO = {
  chosen: (p) => `👉 Answered: ${p.reply} — pay and mark paid`,
  donate: () => '💛 Wants to donate it back — confirm',
  pending: (p) => (p.email ? 'Not handled yet — ask how they want to be paid' : 'Not handled yet — no email, text them a link'),
  requested: (p) => `⏳ Asked ${fmtDate(p.requestedAt, { month: 'short', day: 'numeric' })} — waiting for a reply`,
};
function payoutCard(list) {
  if (!list.length) return '';
  const total = list.reduce((a, p) => a + p.amountCents, 0);
  const show = list.slice(0, 8);
  return html`<div class="card todo-card po-todo"><div class="row between" style="align-items:center;margin-bottom:.5rem">
      <h3 class="card-title" style="margin:0">🏆 To do: prize payouts <span class="chip">${list.length}</span></h3><span class="small muted">${money(total)} to settle</span></div>
    <div class="todo-list">${show.map((p) => {
      const href = `${ROOT}/contests/${p.contestId}?tab=payouts&payout=${encodeURIComponent(p.key)}`;
      return html`<div class="todo-item">
        <a class="ti-main" href="${href}" data-link><b>${p.winner}</b><small class="ellipsis">${p.contest} · ${p.label}</small><small>${PAYOUT_TODO[p.status](p)}</small></a>
        <b class="ti-amt">${money(p.amountCents)}</b>
        <div class="ti-actions"><a class="btn btn-sm ${p.status === 'requested' ? '' : 'btn-primary'}" href="${href}" data-link>${p.status === 'requested' ? 'View' : '💸 Handle'}</a></div>
      </div>`;
    })}</div>
    ${list.length > show.length ? html`<p class="small muted" style="margin:.6rem 0 0">+ ${list.length - show.length} more in each pool's Winners & payouts tab.</p>` : ''}
  </div>`;
}

function unpaidCard(orders) {
  todoOrders = orders;
  if (!orders.length) return '';
  const total = orders.reduce((a, o) => a + o.due_cents, 0);
  const show = orders.slice(0, 8);
  const ago = (iso) => { const h = Math.round((Date.now() - new Date(iso)) / 36e5); return h < 1 ? 'just now' : h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`; };
  return html`<div class="card todo-card"><div class="row between" style="align-items:center;margin-bottom:.5rem">
      <h3 class="card-title" style="margin:0">💰 To do: confirm payments <span class="chip">${orders.length}</span></h3><span class="small muted">${money(total)} outstanding</span></div>
    <div class="todo-list">${show.map((o) => html`<div class="todo-item" data-todo="${o.id}">
      <a class="ti-main" href="${ROOT}/contests/${o.contest_id}?tab=entries&order=${o.id}" data-link><b>${o.full_name}</b><small class="ellipsis">${o.title}</small>
        <small>${o.type === 'squares' ? `Square${o.items > 1 ? 's' : ''} #${o.squares}` : `${o.items} entr${o.items > 1 ? 'ies' : 'y'}`} · ${o.payment_method === 'venmo' ? 'Venmo' : o.payment_method === 'cash' ? 'Cash' : 'Other'} · ${ago(o.created_at)}</small>
        ${o.reminded_at ? html`<small class="remind-tag ${o.reminder_kind === 'final' ? 'is-final' : ''}">${o.reminder_kind === 'final' ? '⏰ Final notice sent' : '🔔 Reminded'} ${ago(o.reminded_at)}</small>` : ''}</a>
      <b class="ti-amt">${money(o.due_cents)}</b>
      <div class="ti-actions"><button class="btn btn-sm btn-primary" data-mark-paid="${o.id}" data-contest="${o.contest_id}">✓ Paid</button>
        ${o.email ? html`<button class="btn btn-sm" data-todo-remind="${o.id}" title="Email ${o.full_name} a payment reminder">✉️ Remind</button>` : ''}
        <a class="btn btn-sm btn-ghost" href="${ROOT}/contests/${o.contest_id}?tab=entries&order=${o.id}" data-link>Details</a></div>
    </div>`)}</div>
    ${orders.length > show.length ? html`<p class="small muted" style="margin:.6rem 0 0">+ ${orders.length - show.length} more — open a pool's Entries tab to see them all.</p>` : ''}
  </div>`;
}

let todoOrders = [];
on(document, 'click', '[data-todo-remind]', (_e, b) => {
  const o = todoOrders.find((x) => x.id === Number(b.dataset.todoRemind));
  if (!o) return;
  const what = o.type === 'squares' ? `Square${o.items > 1 ? 's' : ''} #${String(o.squares).split(', ').join(', #')}` : `${o.items} entr${o.items > 1 ? 'ies' : 'y'}`;
  reminderSheet({ contestId: o.contest_id, order: o, summary: `${o.title} · ${what} · ${money(o.due_cents)} due`, onSent: () => { if (location.pathname.replace(/\/$/, '') === ROOT) route(); } });
});

on(document, 'click', '[data-mark-paid]', async (_e, b) => {
  b.disabled = true;
  try {
    await api(`/admin/t/${T}/c/${b.dataset.contest}/payment`, { method: 'POST', body: { status: 'paid', orderId: Number(b.dataset.markPaid) } });
    const row = b.closest('[data-todo]');
    row?.classList.add('done');
    toast('Marked paid — the board turns green', 'ok');
    setTimeout(() => { if (location.pathname.replace(/\/$/, '') === ROOT) route(); }, 700);
  } catch (err) { toast(err.message, 'err'); b.disabled = false; }
});

// ---------------- Contributors (owners only) ----------------
async function contributors() {
  setView(html`<div class="page-loading"><div class="spinner"></div></div>`);
  let list;
  try { ({ contributors: list } = await api(`/admin/t/${T}/contributors`)); } catch (err) {
    setView(html`<div class="page-head"><h1>Contributors</h1></div><p class="notice warn">${err.status === 403 ? 'Only team owners can see contributors.' : err.message}</p>`);
    return;
  }
  const st = { q: '', sort: 'spent' };
  const totals = list.reduce((a, p) => ({ spent: a.spent + p.spentCents, won: a.won + p.wonCents, owed: a.owed + p.owedCents }), { spent: 0, won: 0, owed: 0 });
  const rows = () => {
    const q = st.q.toLowerCase();
    const f = list.filter((p) => !q || `${p.name} ${p.email} ${p.phone}`.toLowerCase().includes(q));
    const by = { spent: (a, b) => b.spentCents - a.spentCents, won: (a, b) => b.wonCents - a.wonCents, name: (a, b) => a.name.localeCompare(b.name), recent: (a, b) => b.lastSeen.localeCompare(a.lastSeen) }[st.sort];
    return f.sort(by);
  };
  const tableHtml = () => {
    const r = rows();
    return r.length ? html`<div class="table-wrap"><table class="table cards contrib-table"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Pools</th><th>Spent</th><th>Winnings</th><th>Last entry</th><th></th></tr></thead><tbody>
      ${r.map((p) => html`<tr class="contrib-row" data-contrib="${list.indexOf(p)}" tabindex="0" role="button" aria-label="Details for ${p.name}"><td data-label="Name"><b>${p.name}</b>${p.sharedWith.length ? html`<div class="small muted">🔗 Same ${p.email ? 'email' : 'phone'} as ${p.sharedWith.join(', ')}</div>` : ''}</td>
        <td data-label="Email">${p.email || html`<span class="muted">—</span>`}${p.emails.sent ? html`<div class="small muted">✉️ ${p.emails.sent} sent · ${p.emails.opened} opened${p.emails.bounced ? html` · <span style="color:var(--danger)">⛔ bounced</span>` : ''}</div>` : ''}</td>
        <td data-label="Phone">${p.phone || html`<span class="muted">—</span>`}</td>
        <td data-label="Pools">${p.pools} <span class="small muted">(${p.items} ${p.orders[0]?.type === 'pickem' ? `entr${p.items === 1 ? 'y' : 'ies'}` : `square${p.items === 1 ? '' : 's'}`})</span></td>
        <td data-label="Spent"><b>${money(p.spentCents)}</b>${p.owedCents ? html`<div class="small muted">${money(p.owedCents)} unpaid</div>` : ''}</td>
        <td data-label="Winnings">${p.wonCents ? html`<b style="color:var(--ok)">${money(p.wonCents)}</b>` : html`<span class="muted">—</span>`}</td>
        <td data-label="Last entry" class="small">${fmtDate(p.lastSeen, { dateStyle: 'medium' })}</td><td class="actions-cell"><span class="act-go" aria-hidden="true">›</span></td></tr>`)}
    </tbody></table></div>` : html`<p class="muted">No contributors match.</p>`;
  };
  const detail = (p) => {
    const tab = { cur: 'timeline' };
    const whenFull = (iso) => fmtDate(iso, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    const actor = (a) => (a === 'public' ? 'by them' : a === 'system' ? 'automatically' : a ? `by ${a}` : '');
    const ordersHtml = () => html`<div class="contrib-orders">${p.orders.map((o) => html`<a class="co-item ${o.released ? 'is-released' : o.owedCents ? 'is-unpaid' : 'is-paid'}" href="${ROOT}/contests/${o.contestId}?tab=entries${o.released ? '' : `&order=${o.id}`}" data-link>
          <div class="co-top"><b class="ellipsis">${o.contest}</b><b>${money(o.paidCents + o.owedCents)}</b></div>
          <div class="small">${o.released ? html`<span class="muted">Released</span>` : o.type === 'squares' ? html`Square${o.items === 1 ? '' : 's'} <b>#${o.squares.split(', ').join(', #')}</b>` : o.entries}${o.player ? html` · 🧢 ${o.player}` : ''}</div>
          <div class="small muted">${fmtDate(o.createdAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${o.method === 'venmo' ? 'Venmo' : o.method === 'cash' ? 'Cash' : 'Other'} · <span class="mono">${o.reference}</span>
            ${o.released ? '' : o.owedCents && o.paidCents ? html` · <span class="pay-badge unpaid">${money(o.owedCents)} unpaid</span>` : o.owedCents ? html` · <span class="pay-badge unpaid">Unpaid</span>` : html` · <span class="pay-badge paid">Paid</span>`}</div>
          ${o.won ? html`<div class="small" style="color:var(--ok);font-weight:700">🏆 Won ${o.won} · ${money(o.wonCents)}</div>` : ''}</a>`)}</div>`;
    const timelineHtml = (h) => (h.timeline.length ? html`<ol class="ptl">${h.timeline.map((t, i) => {
      const go = t.emailId ? ' · View email ›' : t.type === 'win' ? ' · Open payouts ›' : ' · Details ›';
      const inner = html`<span class="ptl-top"><b>${t.label}</b>${t.email ? mailBadge(t.email.status) : ''}<time>${whenFull(t.at)}</time></span>
          ${t.summary ? html`<span class="ptl-sum">${t.summary}</span>` : ''}
          <small>${t.contest || ''}${t.type === 'activity' && actor(t.actor) ? ` · ${actor(t.actor)}` : ''}${t.ip ? html` · <span class="mono">${t.ip}</span>` : ''}${go}</small>`;
      const body = t.emailId ? html`<button type="button" class="ptl-body" data-email="${t.emailId}">${inner}</button>`
        : t.type === 'win' ? html`<a class="ptl-body" href="${ROOT}/contests/${t.contestId}?tab=payouts" data-link>${inner}</a>`
          : html`<button type="button" class="ptl-body" data-tl="${i}">${inner}</button>`;
      return html`<li class="ptl-item t-${t.type}"><span class="ptl-ico" aria-hidden="true">${t.icon}</span>${body}</li>`;
    })}</ol>` : html`<p class="muted small">No activity recorded yet.</p>`);
    const methodLbl = (m) => (m === 'venmo' ? 'Venmo' : m === 'cash' ? 'Cash' : m ? 'Other' : '');
    const activitySheet = (t) => {
      const d = t.details || {};
      const row = (k, v) => (v || v === 0 ? html`<dt>${k}</dt><dd>${v}</dd>` : '');
      const squares = Array.isArray(d.squares) ? `#${d.squares.map((x) => x + 1).join(', #')}` : t.item?.squares?.length ? `#${t.item.squares.join(', #')}` : '';
      const amount = d.amountCents != null ? d.amountCents : t.item?.amountCents;
      const changes = d.before && d.after ? Object.keys(d.after).filter((k) => (d.before[k] ?? '') !== (d.after[k] ?? '')) : [];
      const a = sheet({
        title: `${t.icon} ${t.label}`,
        body: html`<div class="stack">
          <dl class="kv">${row('When', whenFull(t.at))}${row('By', t.actor === 'public' ? `${p.name} (public page)` : t.actor === 'system' ? 'TeamPoolHub (automatic)' : t.actor)}
            ${row('IP address', t.ip ? html`<span class="mono small">${t.ip}</span>` : '')}${row('Pool', t.contest)}${row('Reference', html`<span class="mono">${t.reference}</span>`)}
            ${row('Squares', squares)}${row('Entry', d.entryName)}${row('Amount', amount != null ? money(amount) : '')}${row('Payment method', methodLbl(d.method || t.method))}
            ${row('Player supported', t.player ? html`🧢 ${t.player}` : html`<span class="muted">None chosen</span>`)}
            ${t.action === 'manual_reservation' ? row('Payment', d.paid ? 'Recorded as paid' : 'Unpaid') : ''}${row('Tiebreaker', d.tiebreaker)}${row('Reason', d.reason)}
            ${t.action === 'payment_reminder' ? row('Reminder', d.kind === 'final' ? 'Final notice' : 'Standard') : ''}${row('Release date', d.releaseAt ? whenFull(d.releaseAt) : '')}</dl>
          ${changes.length ? html`<div class="change-list">${changes.map((k) => html`<div class="change"><b>${k[0].toUpperCase() + k.slice(1)}</b><span class="from">${d.before[k] || '—'}</span><span class="arrow">→</span><span class="to">${d.after[k] || '—'}</span></div>`)}</div>` : ''}
          <div class="sheet-foot"><a class="btn btn-primary grow" href="${ROOT}/contests/${t.contestId}?tab=entries${t.released ? '' : `&order=${t.orderId}`}" data-link>Open in ${t.contest} ›</a></div>
        </div>`,
      });
      a.el.addEventListener('click', (e) => { if (e.target.closest('a[data-link]')) { a.close(); s.close(); } });
    };
    const emailsHtml = (h) => (h.emails.length ? html`<div class="mail-list">${h.emails.map((e) => html`<button type="button" class="mail-row" data-email="${e.id}">
        <span class="mr-main"><b class="ellipsis">${e.subject}</b><small>${e.kindLabel}${e.contest ? ` · ${e.contest}` : ''} · ${whenFull(e.createdAt)}${e.sentBy ? ` · by ${e.sentBy}` : ''}</small></span>
        ${mailBadge(e.status)}<span class="act-go" aria-hidden="true">›</span></button>`)}</div>` : html`<p class="muted small">No emails sent to ${p.name} yet${p.email ? '' : ' — there is no email address on file'}.</p>`);
    const s = sheet({
      title: p.name, wide: true,
      body: html`<div class="stack">
        <dl class="kv"><dt>Email</dt><dd style="overflow-wrap:anywhere">${p.email ? html`<a href="mailto:${p.email}">${p.email}</a>` : html`<span class="muted">None on file</span>`} <button type="button" class="link-btn small" data-edit-email>✏️ ${p.email ? 'Edit' : 'Add'}</button></dd>${p.phone ? html`<dt>Phone</dt><dd><a href="tel:${p.phone.replace(/[^\d+]/g, '')}">${p.phone}</a></dd>` : ''}
          <dt>Paid</dt><dd style="color:var(--ok)">${money(p.spentCents)}</dd>${p.owedCents ? html`<dt>Unpaid</dt><dd style="color:var(--warn)">${money(p.owedCents)}</dd>` : ''}${p.wonCents ? html`<dt>Winnings</dt><dd>${money(p.wonCents)}</dd>` : ''}
          <dt>First entry</dt><dd>${fmtDate(p.firstSeen, { dateStyle: 'medium' })}</dd>
          <dt>Emails</dt><dd>${p.emails.sent} sent · ${p.emails.opened} opened${p.emails.bounced ? html` · <span style="color:var(--danger)">${p.emails.bounced} bounced</span>` : ''}</dd>
          <dt>Devices</dt><dd data-devices>…</dd></dl>
        ${p.sharedWith.length ? html`<p class="notice info small" style="margin:0">🔗 This ${p.email ? 'email' : 'phone'} was also used for: <b>${p.sharedWith.join(', ')}</b>. They're listed separately so each person's squares and totals stay accurate.</p>` : ''}
        <div class="seg" role="tablist"><button type="button" data-ptab="timeline" aria-pressed="true">Timeline</button><button type="button" data-ptab="orders" aria-pressed="false">Entries <span>${p.orders.length}</span></button>
          <button type="button" data-ptab="emails" aria-pressed="false">Emails <span>${p.emails.sent}</span></button></div>
        <div data-ppane><div class="page-loading" style="min-height:120px"><div class="spinner"></div></div></div>
      </div>`,
    });
    s.el.classList.add('contrib-sheet');
    const pane = s.el.querySelector('[data-ppane]');
    let hist = null;
    const paint = () => {
      s.el.querySelectorAll('[data-ptab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ptab === tab.cur)));
      if (tab.cur === 'orders') pane.innerHTML = String(ordersHtml());
      else if (!hist) pane.innerHTML = String(html`<div class="page-loading" style="min-height:120px"><div class="spinner"></div></div>`);
      else pane.innerHTML = String(tab.cur === 'emails' ? emailsHtml(hist) : timelineHtml(hist));
    };
    api(`/admin/t/${T}/contributors/${p.id}/history`).then((h) => {
      hist = h;
      s.el.querySelector('[data-devices]').textContent = `${h.devices} linked device${h.devices === 1 ? '' : 's'}`;
      paint();
    }).catch((err) => { pane.innerHTML = String(html`<p class="notice warn">${err.message}</p>`); });
    s.el.addEventListener('click', async (e) => {
      if (e.target.closest('a[data-link]')) { s.close(); return; }
      if (e.target.closest('[data-edit-email]')) {
        const r = await confirmDialog({ title: `Email for ${p.name}`, message: `Updates the email on all ${p.orders.length} of their entr${p.orders.length === 1 ? 'y' : 'ies'}. Future receipts, reminders and prize emails go here.`, confirmText: 'Save email', input: { label: 'Email', value: p.email, placeholder: 'name@example.com' } });
        if (!r) return;
        try {
          await api(`/admin/t/${T}/contributors/${p.id}`, { method: 'PATCH', body: { email: r.value } });
          toast('Email updated', 'ok');
          s.close();
          navigate(`/contributors?order=${p.id}`, { replace: true });
        } catch (err) { toast(err.message, 'err'); }
        return;
      }
      const t = e.target.closest('[data-ptab]');
      if (t) { tab.cur = t.dataset.ptab; paint(); return; }
      const em = e.target.closest('[data-email]');
      if (em) emailSheet(Number(em.dataset.email));
      const tl = e.target.closest('[data-tl]');
      if (tl && hist) activitySheet(hist.timeline[Number(tl.dataset.tl)]);
    });
  };
  setView(html`<div class="page-head"><div><h1>Contributors</h1><p class="muted" style="margin:0">Everyone who has entered your pools — owners only.</p></div>
      <div class="actions"><button class="btn" data-action="export-contrib">⬇ Export CSV</button></div></div>
    <div class="kpis">
      <div class="kpi"><span>Contributors</span><b>${list.length}</b><small>${list.filter((p) => p.email).length} with email</small></div>
      <div class="kpi"><span>Total spent</span><b style="color:var(--ok)">${money(totals.spent)}</b><small>paid entries</small></div>
      <div class="kpi"><span>Unpaid</span><b style="color:var(--warn)">${money(totals.owed)}</b><small>still owed</small></div>
      <div class="kpi"><span>Paid out</span><b>${money(totals.won)}</b><small>winnings</small></div>
    </div>
    <div class="card">
      <div class="filters"><input class="input" type="search" placeholder="Search name, email or phone" data-contrib-q style="flex:1 1 14rem">
        <select class="input" data-contrib-sort style="width:auto"><option value="spent">Top spenders</option><option value="won">Top winners</option><option value="recent">Most recent</option><option value="name">Name A–Z</option></select></div>
      <div id="contrib-table">${tableHtml()}</div>
      <p class="small muted" style="margin:.75rem 0 0">Each person is listed by name + email (or phone). When one email or phone is used for several people, each still gets their own row, marked 🔗. Tap anyone to see all their entries. Use this list respectfully — only contact people about your team's pools.</p>
    </div>`);
  const redraw = () => { $('#contrib-table').innerHTML = String(tableHtml()); };
  const deep = Number(new URLSearchParams(location.search).get('order'));
  const target = deep && list.find((p) => p.orders.some((o) => o.id === deep));
  if (target) detail(target);
  else if (deep) toast('That person was not found — the entry may be a demo or was removed', 'err');
  on(view(), 'click', '[data-contrib]', (_e, el) => detail(list[Number(el.dataset.contrib)]));
  on(view(), 'keydown', '[data-contrib]', (e, el) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); detail(list[Number(el.dataset.contrib)]); } });
  on(view(), 'input', '[data-contrib-q]', (_e, el) => { st.q = el.value; redraw(); });
  on(view(), 'change', '[data-contrib-sort]', (_e, el) => { st.sort = el.value; redraw(); });
  on(view(), 'click', '[data-action=export-contrib]', () => {
    const cell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
    const lines = [['Name', 'Email', 'Phone', 'Pools', 'Entries', 'Spent', 'Unpaid', 'Winnings', 'First entry', 'Last entry', 'Shares contact with']]
      .concat(rows().map((p) => [p.name, p.email, p.phone, p.pools, p.items, (p.spentCents / 100).toFixed(2), (p.owedCents / 100).toFixed(2), (p.wonCents / 100).toFixed(2), p.firstSeen.slice(0, 10), p.lastSeen.slice(0, 10), p.sharedWith.join('; ')]));
    const blob = new Blob([lines.map((l) => l.map(cell).join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${T}-contributors.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

// ---------------- Branding ----------------
async function branding() {
  const info = ctx.info;
  const t = info.tenant;
  const b = { ...t.branding };
  const colorField = (key, label) => html`<label class="color-field"><input type="color" name="${key}" value="${b[key]}"><span>${label}<small data-hex="${key}">${b[key]}</small></span></label>`;
  setView(html`<div class="page-head"><h1>Branding</h1><div class="actions"><a class="btn" href="${t.publicUrl}" target="_blank" rel="noopener">View site ↗</a></div></div>
    <div class="brand-layout">
      <form class="card" id="brand-form" novalidate>
        <h3 class="card-title">Team identity</h3>
        <label class="field"><span>Team / organization name</span><input name="name" value="${t.name}" required maxlength="80"></label>
        <label class="field"><span>Tagline</span><input name="tagline" value="${t.tagline}" maxlength="80" placeholder="Travel Baseball"></label>
        <div class="field"><span class="label">Logo</span>
          <div class="logo-drop">${b.logo ? html`<img src="${safeUrl(b.logo)}" alt="">` : html`<div class="muted small" style="width:96px;text-align:center">No logo</div>`}
            <div class="stack" style="flex:1"><label class="btn btn-sm file-btn">${b.logo ? 'Replace logo' : 'Upload logo'}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-upload="logo"></label>
              <span class="hint">PNG with transparency works best. Max 3 MB. Shown as-is — never stretched.</span>
              ${b.logo ? html`<button type="button" class="link-btn small" data-action="remove-logo">Remove logo</button>` : ''}</div></div></div>
        <label class="field"><span>Logo alt text</span><input name="logo_alt" value="${b.logo_alt || ''}" maxlength="120" placeholder="${t.name} logo"></label>
        <h3 class="card-title" style="margin-top:1.25rem">Colors</h3>
        <div class="presets" style="margin-bottom:.9rem">${info.presets.map((p) => html`<button type="button" class="preset" data-preset="${JSON.stringify(p)}"><i style="background:linear-gradient(135deg,${p.dark} 50%,${p.primary} 50%)"></i>${p.name}</button>`)}</div>
        <div class="color-row">${colorField('primary', 'Primary (buttons)')}${colorField('dark', 'Header')}${colorField('charcoal', 'Secondary')}${colorField('accent', 'Accent')}${colorField('background', 'Page background')}${colorField('selected', 'Selected square')}</div>
        <h3 class="card-title" style="margin-top:1.25rem">Typography & header</h3>
        <div class="grid-2">
          <label class="field"><span>Heading font</span><select name="heading_font">${info.headingFonts.map((f) => html`<option ${f === b.heading_font ? 'selected' : ''}>${f}</option>`)}</select></label>
          <label class="field"><span>Body font</span><select name="body_font">${info.bodyFonts.map((f) => html`<option ${f === b.body_font ? 'selected' : ''}>${f}</option>`)}</select></label>
        </div>
        <div class="field"><span class="label">Header style</span><div class="radio-cards">
          ${[['dark', 'Dark'], ['brand', 'Team color'], ['light', 'Light']].map(([v, l]) => html`<label class="radio-card"><input type="radio" name="hero_style" value="${v}" ${b.hero_style === v ? 'checked' : ''}>${l}</label>`)}</div></div>
        <p class="error-text" data-error></p>
        <button class="btn btn-primary btn-lg brand-save" type="submit">Save branding</button>
      </form>
      <div class="pv-wrap"><h3 class="card-title">Live preview</h3><div id="pv"></div>
        <p class="small muted" style="margin-top:.75rem">Square colors for Reserved (yellow outline) and Paid (green outline) are fixed so everyone can read the board at a glance.</p></div>
    </div>`);
  const form = $('#brand-form');
  const preview = () => {
    const d = Object.fromEntries(new FormData(form));
    $('#pv').innerHTML = String(html`<div class="brand-preview" style="--pv-primary:${d.primary};--pv-dark:${d.dark};--pv-bg:${d.background};--pv-head:'${d.heading_font}',Oswald,sans-serif;--pv-body:'${d.body_font}',Inter,sans-serif">
      <div class="pv-head" style="${d.hero_style === 'brand' ? `background:${d.primary};border-color:${d.dark}` : d.hero_style === 'light' ? 'background:#fff;color:#111' : ''}">${b.logo ? html`<img src="${safeUrl(b.logo)}" alt="">` : ''}<div><div class="pv-team">${d.name}</div><div class="pv-title">Super Bowl Pool</div></div></div>
      <div class="pv-body"><div class="pv-grid">${Array.from({ length: 12 }, (_, i) => html`<i style="${[`background:#D1D5DB;border-color:#9CA3AF`, `background:${d.selected};border-color:${d.selected}`, 'background:#111;border-color:#FACC15', 'background:#111;border-color:#22C55E'][i % 4]}"></i>`)}</div>
        <span><span class="pv-btn">Reserve 2 squares · $20</span></span>
        <span style="color:${d.accent};font-weight:800">Accent color</span></div></div>`);
    for (const el of form.querySelectorAll('[data-hex]')) el.textContent = d[el.dataset.hex];
  };
  // Load chosen Google Fonts for the preview.
  const loadFont = (f) => { const id = `gf-${f.replace(/\s/g, '')}`; if (!document.getElementById(id)) { const l = document.createElement('link'); l.id = id; l.rel = 'stylesheet'; l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f).replace(/%20/g, '+')}:wght@400;700&display=swap`; document.head.appendChild(l); } };
  form.addEventListener('input', (e) => { if (e.target.tagName === 'SELECT') loadFont(e.target.value); preview(); });
  form.addEventListener('change', preview);
  on(form, 'click', '[data-preset]', (_e, el) => {
    const p = JSON.parse(el.dataset.preset);
    for (const k of ['primary', 'dark', 'charcoal', 'accent']) form[k].value = p[k];
    preview();
  });
  on(form, 'change', '[data-upload=logo]', async (_e, input) => {
    const fd = new FormData();
    fd.append('file', input.files[0]);
    try {
      const r = await api(`/admin/t/${T}/logo`, { method: 'POST', form: fd });
      ctx.info.tenant.branding.logo = r.logo;
      toast('Logo uploaded', 'ok');
      layout(); highlightNav(); branding();
    } catch (err) { toast(err.message, 'err'); }
  });
  on(form, 'click', '[data-action=remove-logo]', async () => {
    if (!(await confirmDialog({ title: 'Remove logo?', message: 'Your header will show just the team name.', confirmText: 'Remove', danger: true }))) return;
    await api(`/admin/t/${T}/logo`, { method: 'DELETE' });
    ctx.info.tenant.branding.logo = null;
    layout(); highlightNav(); branding();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    try {
      const r = await api(`/admin/t/${T}`, { method: 'PATCH', body: { name: d.name, tagline: d.tagline, branding: { primary: d.primary, dark: d.dark, charcoal: d.charcoal, accent: d.accent, background: d.background, selected: d.selected, heading_font: d.heading_font, body_font: d.body_font, hero_style: d.hero_style, logo_alt: d.logo_alt } } });
      Object.assign(ctx.info.tenant, { name: d.name, tagline: d.tagline, branding: r.branding });
      toast('Branding saved — reloading with your new look', 'ok');
      setTimeout(() => location.reload(), 700);
    } catch (err) { form.querySelector('[data-error]').textContent = err.message; }
  });
  preview();
}

// ---------------- Team ----------------
const poolsKey = () => `tph:team-pools:${T}`;
// null = every pool (including ones created later); otherwise an explicit list of contest ids.
function savedPools() {
  try { const v = JSON.parse(localStorage.getItem(poolsKey())); return Array.isArray(v) ? v.map(Number) : null; } catch { return null; }
}
const zeroStats = (p) => ({ ...p, entries: 0, squares: 0, picks: 0, raisedCents: 0, pendingCents: 0 });
async function loadPlayers(ids) {
  const r = await api(`/admin/t/${T}/players?archived=1${ids?.length ? `&contests=${ids.join(',')}` : ''}`);
  return ids && !ids.length ? r.players.map(zeroStats) : r.players;
}

async function team() {
  const saved = savedPools();
  const [data, { contests }, allPlayers] = await Promise.all([api(`/admin/t/${T}/members`), api(`/admin/t/${T}/contests`), loadPlayers(saved)]);
  const pools = contests.filter((c) => !c.isDemo);
  let picked = saved && saved.filter((id) => pools.some((c) => c.id === id));
  if (picked && picked.length === pools.length) picked = null;
  let players = allPlayers.filter((p) => !p.archived_at);
  const archived = allPlayers.filter((p) => p.archived_at);
  const isOwner = ctx.info.role === 'owner' || ctx.info.role === 'platform';
  const editing = Number(new URLSearchParams(location.search).get('edit')) || null;
  const poolType = (c) => (c.type === 'squares' ? `Squares ${c.settings.grid}×${c.settings.grid}` : "Pick'em");
  const playerRows = () => (players.length ? html`<ul class="people-list">
        ${players.map((p) => (editing === p.id
          ? html`<li class="is-editing"><form class="player-form" data-edit-player="${p.id}" novalidate>
              <input class="input" name="number" value="${p.number}" placeholder="#" maxlength="4" inputmode="numeric" aria-label="Number">
              <input class="input" name="firstName" value="${p.first_name}" placeholder="First" required maxlength="40" aria-label="First name">
              <input class="input" name="lastName" value="${p.last_name}" placeholder="Last" maxlength="40" aria-label="Last name">
              <span class="pf-actions"><a class="btn btn-sm" href="${ROOT}/team" data-link>Cancel</a><button class="btn btn-sm btn-primary" type="submit">Save</button></span></form></li>`
          : html`<li><span class="jersey">${p.number || '–'}</span>
              <span class="pl-main"><b>${p.first_name} ${p.last_name}</b><small><b class="m-only" style="color:var(--ok)">${money(p.raisedCents)} · </b>${p.squares} square${p.squares === 1 ? '' : 's'}${p.picks ? ` · ${p.picks} pick'em` : ''}${p.pendingCents ? ` · ${money(p.pendingCents)} unpaid` : ''}</small></span>
              <b class="pl-raised">${money(p.raisedCents)}</b>
              <span class="pl-actions"><a class="icon-btn" href="${ROOT}/team?edit=${p.id}#players" data-link aria-label="Edit ${p.first_name}" title="Edit">✏️</a><button class="icon-btn" data-remove-player="${p.id}" data-name="${p.first_name} ${p.last_name}" aria-label="Remove ${p.first_name}" title="Remove">🗑</button></span></li>`))}
      </ul>` : html`<p class="notice small">No players yet. Add your roster below.</p>`);
  const totals = () => {
    const sum = (k) => players.reduce((a, p) => a + (p[k] || 0), 0);
    return html`<span><b style="color:var(--ok)">${money(sum('raisedCents'))}</b> raised</span><span>${sum('squares')} squares</span>${sum('picks') ? html`<span>${sum('picks')} pick'em</span>` : ''}${sum('pendingCents') ? html`<span style="color:var(--warn)">${money(sum('pendingCents'))} unpaid</span>` : ''}`;
  };
  setView(html`<div class="page-head"><h1>Team</h1></div>
    <div class="card" id="players"><div class="players-head"><h3 class="card-title">🧢 Players <span class="chip">${players.length}</span></h3>
      ${pools.length ? html`<div class="ms" id="pool-filter">
        <button type="button" class="ms-btn" aria-haspopup="true" aria-expanded="false" aria-controls="pool-filter-panel">
          <span class="ms-pre">Stats for</span><span class="ms-label"></span><span class="ms-caret" aria-hidden="true"></span></button>
        <div class="ms-panel" id="pool-filter-panel" role="group" aria-label="Pools to include in player stats" hidden>
          <label class="ms-opt ms-all"><input type="checkbox" data-ms-all><span class="ms-box" aria-hidden="true"></span>
            <span class="ms-text"><b>All pools</b><small>${pools.length} pool${pools.length === 1 ? '' : 's'}</small></span></label>
          <div class="ms-list">${pools.map((c) => html`<label class="ms-opt"><input type="checkbox" value="${c.id}"><span class="ms-box" aria-hidden="true"></span>
            <span class="ms-text"><b>${c.title}</b><small>${poolType(c)} · ${c.status}</small></span></label>`)}</div>
          <div class="ms-foot"><button type="button" class="btn btn-sm btn-ghost" data-ms-none>Clear</button><button type="button" class="btn btn-sm btn-primary" data-ms-done>Done</button></div>
        </div></div>` : ''}</div>
      <div class="team-totals" id="team-totals" aria-live="polite">${totals()}</div>
      <p class="small muted">Families pick from this list when they enter a pool, so every entry is credited to the right player. Removing a player hides them from new entries — past results keep their name and number.</p>
      <div id="player-rows">${playerRows()}</div>
      <form class="player-form add" id="add-player" novalidate>
        <input class="input" name="number" placeholder="#" maxlength="4" inputmode="numeric" aria-label="Number">
        <input class="input" name="firstName" placeholder="First name" required maxlength="40" aria-label="First name">
        <input class="input" name="lastName" placeholder="Last name" maxlength="40" aria-label="Last name">
        <span class="pf-actions"><button class="btn btn-primary btn-sm" type="submit">＋ Add player</button></span></form>
      <details style="margin-top:.75rem"><summary class="small" style="cursor:pointer;font-weight:700">Paste a whole roster</summary>
        <form id="bulk-players" novalidate style="margin-top:.5rem"><textarea class="input" name="list" rows="6" placeholder="One player per line, e.g.\n12 Jake Smith\n7 Ava Martinez\nLeo Chen"></textarea>
          <button class="btn btn-sm" type="submit" style="margin-top:.5rem">Add all</button></form></details>
      ${archived.length ? html`<details style="margin-top:.75rem"><summary class="small muted" style="cursor:pointer">Removed players (${archived.length})</summary>
        <ul class="small">${archived.map((p) => html`<li>${p.number ? `#${p.number} ` : ''}${p.first_name} ${p.last_name} <button class="link-btn small" data-restore-player="${p.id}">Restore</button></li>`)}</ul></details>` : ''}
    </div>
    <div class="card"><h3 class="card-title">Admins <span class="chip">${data.members.length}</span></h3>
      <ul class="people-list">
      ${data.members.map((m) => html`<li><span class="avatar">${(m.name || '?').slice(0, 1).toUpperCase()}</span>
        <span class="pl-main"><b>${m.name}${m.id === data.me ? html` <span class="chip">You</span>` : ''}</b><small class="ellipsis">${m.email}</small><small><b class="m-only">${m.role === 'owner' ? 'Owner' : 'Admin'} · </b>${m.last_login_at ? `Last sign-in ${fmtDate(m.last_login_at, { month: 'short', day: 'numeric' })}` : 'Never signed in'}</small></span>
        <span class="chip ${m.role === 'owner' ? 'chip-owner' : ''}">${m.role === 'owner' ? 'Owner' : 'Admin'}</span>
        <span class="pl-actions">${isOwner || m.id === data.me ? html`<button class="icon-btn" data-edit-member="${m.id}" aria-label="Edit ${m.name}" title="Edit">✏️</button>` : ''}${isOwner && m.id !== data.me ? html`<button class="icon-btn" data-remove="${m.id}" aria-label="Remove ${m.name}" title="Remove">🗑</button>` : ''}</span></li>`)}
      </ul>
      <p class="small muted" style="margin:.6rem 0 0"><b>Owner</b> — everything, including team settings, branding and admins. <b>Admin</b> — manage pools, entries and payments.
</p>
      ${data.invites.length ? html`<h4 style="margin-top:1rem">Pending invites</h4><ul>${data.invites.map((i) => html`<li>${i.email} (${i.role}) · expires ${fmtDate(i.expires_at, { dateStyle: 'medium' })} ${isOwner ? html`<button class="link-btn small" data-revoke="${i.id}">Revoke</button>` : ''}</li>`)}</ul>` : ''}
    </div>
    ${isOwner ? html`<form class="card" id="invite-form" novalidate><h3 class="card-title">Invite a parent or coach</h3>
      <div class="grid-2"><label class="field"><span>Email</span><input name="email" type="email" required></label>
        <label class="field"><span>Role</span><select name="role"><option value="admin">Admin — manage pools & payments</option><option value="owner">Owner — also manage team</option></select></label></div>
      <p class="error-text" data-error></p><div data-link-out></div>
      <button class="btn btn-primary" type="submit">Send invite</button></form>` : html`<p class="muted">Only owners can invite other admins.</p>`}`);
  on(view(), 'click', '[data-remove]', async (_e, b) => {
    if (!(await confirmDialog({ title: 'Remove admin?', message: 'They will lose access to this site immediately.', confirmText: 'Remove', danger: true }))) return;
    try { await api(`/admin/t/${T}/members/${b.dataset.remove}`, { method: 'DELETE' }); route(); } catch (err) { toast(err.message, 'err'); }
  });
  on(view(), 'click', '[data-edit-member]', (_e, b) => {
    const m = data.members.find((x) => x.id === Number(b.dataset.editMember));
    if (!m) return;
    const s = sheet({
      title: m.id === data.me ? 'Edit your profile' : `Edit ${m.name}`,
      body: html`<form class="stack" novalidate data-member-form>
        <label class="field"><span>Name</span><input name="name" value="${m.name}" maxlength="80" required autofocus></label>
        <label class="field"><span>Email</span><input value="${m.email}" disabled><span class="hint">Email is their sign-in. To use a different email, invite the new address and remove this one.</span></label>
        ${isOwner ? html`<fieldset class="field" style="border:0;padding:0;margin:0"><span class="label">Access level</span>
          <div class="radio-cards">${[['admin', 'Admin', 'Manage pools, entries & payments'], ['owner', 'Owner', 'Everything, plus team settings, branding & admins']].map(([v, l, d]) => html`<label class="radio-card"><input type="radio" name="role" value="${v}" ${m.role === v ? 'checked' : ''}>${l}<small>${d}</small></label>`)}</div></fieldset>` : ''}
        <p class="error-text" data-error role="alert"></p>
        <div class="sheet-foot"><button class="btn grow" type="button" data-close-sheet>Cancel</button><button class="btn btn-primary grow" type="submit">Save</button></div>
      </form>`,
    });
    s.el.querySelector('[data-close-sheet]').addEventListener('click', () => s.close());
    s.el.querySelector('[data-member-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = { name: f.name.value.trim() };
      if (f.role) body.role = f.querySelector('[name=role]:checked')?.value;
      if (body.role === 'admin' && m.role === 'owner' && m.id === data.me
        && !(await confirmDialog({ title: 'Give up owner access?', message: 'You will no longer be able to manage team settings or admins.', confirmText: 'Change my access', danger: true }))) return;
      try {
        await api(`/admin/t/${T}/members/${m.id}`, { method: 'PATCH', body });
        s.close();
        toast('Saved', 'ok');
        if (m.id === data.me) await loadMe().catch(() => {});
        route();
      } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
    });
  });
  on(view(), 'click', '[data-revoke]', async (_e, b) => { await api(`/admin/t/${T}/invites/${b.dataset.revoke}`, { method: 'DELETE' }); route(); });
  const playerBody = (f) => ({ number: f.number.value, firstName: f.firstName.value, lastName: f.lastName.value });
  $('#add-player').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api(`/admin/t/${T}/players`, { method: 'POST', body: playerBody(e.target) }); toast('Player added', 'ok'); await route(); $('#add-player [name=number]')?.focus(); } catch (err) { toast(err.message, 'err'); }
  });
  $('#bulk-players').addEventListener('submit', async (e) => {
    e.preventDefault();
    const list = e.target.list.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = /^#?([0-9A-Za-z]{1,4})[\s,.-]+(.+)$/.exec(l);
      const hasNum = m && /\d/.test(m[1]);
      const name = (hasNum ? m[2] : l).replace(/^[,\s]+/, '').split(/\s+/);
      return { number: hasNum ? m[1] : '', firstName: name[0], lastName: name.slice(1).join(' ') };
    });
    if (!list.length) return;
    try { const r = await api(`/admin/t/${T}/players`, { method: 'POST', body: { players: list } }); toast(`Added ${r.added} players`, 'ok'); route(); } catch (err) { toast(err.message, 'err'); }
  });
  on(view(), 'submit', '[data-edit-player]', async (e, f) => {
    e.preventDefault();
    try { await api(`/admin/t/${T}/players/${f.dataset.editPlayer}`, { method: 'PATCH', body: playerBody(f) }); toast('Player updated', 'ok'); navigate('/team', { replace: true }); } catch (err) { toast(err.message, 'err'); }
  });
  on(view(), 'click', '[data-remove-player]', async (_e, b) => {
    if (!(await confirmDialog({ title: `Remove ${b.dataset.name}?`, message: 'They will no longer appear in the player list for new entries. Existing entries and past results keep their name and number.', confirmText: 'Remove', danger: true }))) return;
    await api(`/admin/t/${T}/players/${b.dataset.removePlayer}`, { method: 'DELETE' });
    toast('Player removed', 'ok');
    route();
  });
  on(view(), 'click', '[data-restore-player]', async (_e, b) => { await api(`/admin/t/${T}/players/${b.dataset.restorePlayer}/restore`, { method: 'POST' }); route(); });
  const ms = $('#pool-filter');
  if (ms) {
    const btn = $('.ms-btn', ms);
    const panel = $('.ms-panel', ms);
    const boxes = [...ms.querySelectorAll('.ms-list input')];
    const allBox = $('[data-ms-all]', ms);
    let seq = 0;
    const sync = () => {
      const sel = picked ? new Set(picked) : null;
      boxes.forEach((b) => { b.checked = !sel || sel.has(Number(b.value)); });
      allBox.checked = !sel;
      allBox.indeterminate = !!sel && sel.size > 0;
      const one = sel?.size === 1 && pools.find((c) => sel.has(c.id));
      $('.ms-label', ms).textContent = !sel ? 'All pools' : !sel.size ? 'No pools' : one ? one.title : `${sel.size} of ${pools.length} pools`;
      ms.classList.toggle('is-filtered', !!sel);
    };
    const apply = async () => {
      sync();
      if (picked) localStorage.setItem(poolsKey(), JSON.stringify(picked)); else localStorage.removeItem(poolsKey());
      const n = ++seq;
      ms.classList.add('is-loading');
      try {
        const list = await loadPlayers(picked);
        if (n !== seq) return;
        players = list.filter((p) => !p.archived_at);
        $('#player-rows').innerHTML = String(playerRows());
        $('#team-totals').innerHTML = String(totals());
      } catch (err) { toast(err.message, 'err'); } finally { if (n === seq) ms.classList.remove('is-loading'); }
    };
    const open = (v) => {
      panel.hidden = !v;
      btn.setAttribute('aria-expanded', String(v));
      if (v) (boxes.find((b) => b.checked) || allBox).focus();
    };
    btn.addEventListener('click', () => open(panel.hidden));
    allBox.addEventListener('change', () => { picked = allBox.checked ? null : []; apply(); });
    boxes.forEach((b) => b.addEventListener('change', () => {
      const ids = boxes.filter((x) => x.checked).map((x) => Number(x.value));
      picked = ids.length === pools.length ? null : ids;
      apply();
    }));
    $('[data-ms-none]', ms).addEventListener('click', () => { picked = []; apply(); });
    $('[data-ms-done]', ms).addEventListener('click', () => { open(false); btn.focus(); });
    ms.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { e.stopPropagation(); open(false); btn.focus(); } });
    const outside = (e) => {
      if (!document.body.contains(ms)) { document.removeEventListener('click', outside); return; }
      if (!panel.hidden && !ms.contains(e.target)) open(false);
    };
    document.addEventListener('click', outside);
    sync();
  }
  if (editing) document.querySelector(`[data-edit-player="${editing}"] [name=firstName]`)?.focus();
  $('#invite-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const r = await api(`/admin/t/${T}/members`, { method: 'POST', body: { email: f.email.value, role: f.role.value } });
      if (r.link) {
        f.querySelector('[data-link-out]').innerHTML = String(html`<div class="notice info small" style="margin-bottom:.75rem">Email isn't configured yet — share this invite link directly:<div class="copy-field" style="margin-top:.4rem"><input class="input" readonly value="${r.link}"><button type="button" class="btn btn-sm" data-copy="${r.link}">Copy</button></div></div>`);
      } else { toast(r.added ? 'Admin added' : 'Invite sent', 'ok'); route(); }
    } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
  });
}

// ---------------- Account ----------------
function account() {
  const u = ctx.me.user;
  setView(html`<div class="page-head"><h1>Account</h1></div>
    <div class="grid-2" style="align-items:start;gap:1rem">
      <form class="card" id="profile" novalidate><h3 class="card-title">Profile</h3>
        <label class="field"><span>Name</span><input name="name" value="${u.name}" required></label>
        <label class="field"><span>Email</span><input name="email" type="email" value="${u.email}" required>
          ${!u.emailVerified ? html`<span class="hint">Not confirmed yet. <button type="button" class="link-btn" data-action="resend">Resend confirmation</button></span>` : ''}</label>
        <p class="error-text" data-error></p><button class="btn btn-primary" type="submit">Save</button></form>
      <form class="card" id="pw" novalidate><h3 class="card-title">Change password</h3>
        <label class="field"><span>Current password</span><input name="current" type="password" autocomplete="current-password" required></label>
        <label class="field"><span>New password</span><input name="next" type="password" autocomplete="new-password" minlength="8" required></label>
        <p class="error-text" data-error></p><button class="btn btn-primary" type="submit">Update password</button></form>
    </div>`);
  $('#profile').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await api('/auth/profile', { method: 'PATCH', body: { name: f.name.value, email: f.email.value } }); toast('Saved', 'ok'); ctx.me = await loadMe(); } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
  });
  $('#pw').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await api('/auth/password', { method: 'POST', body: { current: f.current.value, next: f.next.value } }); toast('Password updated', 'ok'); f.reset(); } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
  });
  on(view(), 'click', '[data-action=resend]', async () => { await api('/auth/resend-verification', { method: 'POST' }); toast('Confirmation email sent', 'ok'); });
}

// ---------------- Router ----------------
function highlightNav() {
  const p = location.pathname.slice(ROOT.length) || '/';
  for (const a of document.querySelectorAll('[data-nav]')) {
    const n = a.dataset.nav;
    const active = n === '/' ? p === '/' || /^\/contests\/\d+/.test(p) : n === '/more' ? ['/contributors', '/account', '/sandbox'].some((x) => p.startsWith(x)) : p.startsWith(n);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

async function route() {
  const p = location.pathname.slice(ROOT.length) || '/';
  highlightNav();
  document.querySelector('.menu')?.remove();
  freshView();
  try {
    if (p === '/' || p === '') return await dashboard();
    if (p === '/contests/new') return (await import('./wizard.js')).wizard();
    const m = /^\/contests\/(\d+)/.exec(p);
    if (m) return (await import('./contest.js')).contestPage(Number(m[1]));
    if (p === '/branding') return await branding();
    if (p === '/team') return await team();
    if (p === '/contributors') return await contributors();
    if (p === '/account') return account();
    if (p === '/sandbox' && boot.sandbox) {
      setView(html`<div data-sbx-root><div class="page-loading"><div class="spinner"></div></div></div>`);
      const { mountSandbox } = await import('../sandbox/panel.js');
      return await mountSandbox(view().querySelector('[data-sbx-root]'), {
        tenant: T, me: ctx.me,
        header: html`<div class="page-head"><div><h1>🧪 Sandbox tools</h1><p class="muted" style="margin:0">Test ${ctx.info.tenant.name} like the real thing — sell out pools and run simulated games.</p></div></div>`,
      });
    }
    setView(html`<div class="empty"><h2>Page not found</h2><a class="btn" href="${ROOT}" data-link>Back to pools</a></div>`);
  } catch (err) {
    setView(html`<div class="notice danger">${err.message}</div>`);
  }
}

async function init() {
  ctx.me = await loadMe();
  if (!ctx.me.user) return location.assign(`${boot.base}/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  try {
    ctx.info = await api(`/admin/t/${T}`);
  } catch (err) {
    app.innerHTML = String(html`<main class="auth-wrap"><div class="auth-card"><h1>No access</h1><p class="center">${err.message}</p>
      <p class="center"><a class="btn" href="${boot.base}/login?logout=1">Sign in as someone else</a></p></div></main>`);
    return;
  }
  layout();
  on(document, 'click', 'a[data-link]', (e, a) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    e.preventDefault();
    navigate(a.getAttribute('href'));
  });
  on(document, 'click', '[data-action=menu]', (_e, b) => userMenu(b));
  on(document, 'click', '[data-action=more]', () => moreSheet());
  on(document, 'click', '[data-action=sites]', (_e, b) => sitesMenu(b));
  on(document, 'click', '[data-action=logout]', async () => { await api('/auth/logout', { method: 'POST' }); location.assign(`${boot.base}/login`); });
  on(document, 'click', '[data-copy]', async (_e, b) => { await navigator.clipboard?.writeText(b.dataset.copy); toast('Copied!', 'ok'); });
  window.addEventListener('popstate', route);
  setRouter(route);
  route();
}
init();
