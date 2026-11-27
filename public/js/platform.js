// Platform admin console: every team, account, contributor and the shared inbox.
import { $, api, html, loadMe, toast, on, fmtDate, money, sheet, confirmDialog } from './core.js';

const app = $('#app');
const TABS = [['overview', '📊 Overview'], ['teams', '🏟 Teams'], ['users', '👤 Accounts'], ['contributors', '📇 Contributors'], ['inbox', '✉️ Inbox']];
const st = { tab: 'overview', q: '', data: {}, me: null, archived: false };

const tabFromHash = () => (TABS.some(([k]) => `#${k}` === location.hash) ? location.hash.slice(1) : 'overview');
const csvCell = (v) => { const s = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
const download = (name, rows) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
const match = (...fields) => !st.q || fields.join(' ').toLowerCase().includes(st.q.toLowerCase());
const URLS = { overview: '/platform/overview', teams: '/platform/tenants', users: '/platform/users', contributors: '/platform/contributors' };

function frame(body) {
  const unread = st.data.overview?.inbox?.unread || 0;
  app.innerHTML = String(html`<div class="platform">
    <header class="platform-head"><div><h1>Platform admin</h1><p class="muted small">Signed in as ${st.me.user.email}</p></div>
      <a class="btn btn-sm" href="/login">My team sites</a></header>
    <nav class="ptabs" role="tablist">${TABS.map(([k, l]) => html`<a role="tab" href="#${k}" aria-selected="${st.tab === k}">${l}${k === 'inbox' && unread ? html` <span class="count">${unread}</span>` : ''}</a>`)}</nav>
    <main id="main">${body}</main></div>`);
}

const search = (ph, extra = '') => html`<div class="filters"><input class="input" type="search" placeholder="${ph}" value="${st.q}" data-q style="flex:1 1 16rem">${extra}</div>`;

function overview() {
  const o = st.data.overview;
  return html`<div class="kpis">
      <div class="kpi"><span>Teams</span><b>${o.tenants.n}</b><small>${o.tenants.suspended || 0} suspended</small></div>
      <div class="kpi"><span>Accounts</span><b>${o.users.n}</b><small>${o.users.admins || 0} platform admins · ${o.users.disabled || 0} disabled</small></div>
      <div class="kpi"><span>Pools</span><b>${o.pools.n}</b><small>${o.pools.open || 0} open · ${o.pools.final || 0} final</small></div>
      <div class="kpi"><span>Collected</span><b style="color:var(--ok)">${money(o.money.paid)}</b><small>${money(o.money.unpaid)} unpaid</small></div>
    </div>
    <div class="card"><h3 class="card-title">✉️ Inbox · ${o.inboundAddress}</h3>
      <p>${o.inbox.n ? html`<b>${o.inbox.unread || 0}</b> unread of ${o.inbox.n} messages. <a href="#inbox">Open inbox →</a>` : html`No messages yet. <a href="#inbox">Open inbox →</a>`}</p></div>`;
}

function teams() {
  const list = st.data.teams.tenants.filter((t) => match(t.name, t.slug, t.owners));
  return html`${search('Search teams, slugs or owners')}
    <div class="card"><div class="table-wrap"><table class="table cards"><thead><tr><th>Team</th><th>Owners</th><th>Pools</th><th>Collected</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((t) => html`<tr>
      <td data-label="Team"><b>${t.name}</b><div class="small muted">${t.slug} · since ${fmtDate(t.created_at, { dateStyle: 'medium' })}</div></td>
      <td data-label="Owners" class="small">${t.owners || '—'}</td>
      <td data-label="Pools">${t.contests} <span class="small muted">(${t.open_contests} open)</span></td>
      <td data-label="Collected">${money(t.collected_cents)}</td>
      <td data-label="Status"><span class="chip ${t.status === 'active' ? 'chip-open' : 'chip-draft'}">${t.status}</span></td>
      <td class="actions-cell"><button class="btn btn-xs" data-team="${t.id}">Manage</button> <a class="btn btn-xs" href="${t.adminUrl}" target="_blank" rel="noopener">Admin ↗</a></td>
    </tr>`)}</tbody></table></div>${list.length ? '' : html`<p class="muted">No teams match.</p>`}</div>`;
}

async function teamSheet(id) {
  let d;
  try { d = await api(`/platform/tenants/${id}`); } catch (err) { toast(err.message, 'err'); return; }
  const t = d.tenant;
  const active = t.status === 'active';
  const s = sheet({
    title: t.name, wide: true,
    body: html`<div class="stack">
      <div class="row" style="gap:.4rem;flex-wrap:wrap"><a class="btn btn-sm" href="${t.publicUrl}" target="_blank" rel="noopener">Public site ↗</a><a class="btn btn-sm" href="${t.adminUrl}" target="_blank" rel="noopener">Team admin ↗</a>
        <button class="btn btn-sm ${active ? 'btn-danger' : 'btn-primary'}" data-status="${active ? 'suspended' : 'active'}">${active ? 'Suspend team' : 'Reactivate team'}</button></div>
      ${active ? '' : html`<p class="notice warn small">Suspended — the public site and pools are offline and team admins can't manage it.</p>`}
      <form class="stack" data-team-form style="gap:.5rem"><label class="field"><span>Team name</span><input name="name" value="${t.name}" maxlength="80" required></label>
        <label class="field"><span>Tagline</span><input name="tagline" value="${t.tagline || ''}" maxlength="80"></label>
        <div><button class="btn btn-primary btn-sm" type="submit">Save</button></div></form>
      <div><h4>Admins (${d.members.length})</h4><ul class="small">${d.members.map((m) => html`<li><b>${m.name}</b> · ${m.email} · ${m.role}${m.disabled_at ? ' · disabled' : ''}</li>`)}</ul></div>
      <div><h4>Pools (${d.contests.length})</h4>${d.contests.length ? html`<ul class="small">${d.contests.map((c) => html`<li><a href="${c.adminUrl}" target="_blank" rel="noopener">${c.title}</a> · ${c.type} · ${c.status}${c.is_demo ? ' · demo' : ''}</li>`)}</ul>` : html`<p class="small muted">None yet.</p>`}</div>
      <div><div class="row between"><h4 style="margin:0">Contributors (${d.contributors.length})</h4>${d.contributors.length ? html`<button class="btn btn-xs" data-export-team>⬇ CSV</button>` : ''}</div>
        ${d.contributors.length ? html`<div class="table-wrap"><table class="table small"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Spent</th><th>Won</th></tr></thead><tbody>
          ${d.contributors.slice(0, 50).map((p) => html`<tr><td>${p.name}</td><td>${p.email || '—'}</td><td>${p.phone || '—'}</td><td>${money(p.spentCents)}</td><td>${p.wonCents ? money(p.wonCents) : '—'}</td></tr>`)}</tbody></table></div>` : html`<p class="small muted">None yet.</p>`}</div>
      <details><summary class="small" style="cursor:pointer;font-weight:700">Recent activity</summary><ul class="small">${d.log.map((a) => html`<li>${fmtDate(a.created_at, { dateStyle: 'short', timeStyle: 'short' })} · ${a.action.replace(/_/g, ' ')} · ${a.actor}</li>`)}</ul></details>
    </div>`,
  });
  s.el.querySelector('[data-team-form]').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api(`/platform/tenants/${id}`, { method: 'PATCH', body: { name: e.target.name.value, tagline: e.target.tagline.value } }); toast('Saved', 'ok'); s.close(); refresh(); } catch (err) { toast(err.message, 'err'); }
  });
  s.el.querySelector('[data-status]').addEventListener('click', async (e) => {
    const status = e.currentTarget.dataset.status;
    if (status === 'suspended' && !(await confirmDialog({ title: `Suspend ${t.name}?`, message: 'Their public site, pools and admin will be unavailable until reactivated.', confirmText: 'Suspend', danger: true }))) return;
    try { await api(`/platform/tenants/${id}`, { method: 'PATCH', body: { status } }); toast(status === 'active' ? 'Reactivated' : 'Suspended', 'ok'); s.close(); refresh(); } catch (err) { toast(err.message, 'err'); }
  });
  s.el.querySelector('[data-export-team]')?.addEventListener('click', () => download(`${t.slug}-contributors.csv`, [['Name', 'Email', 'Phone', 'Pools', 'Spent', 'Unpaid', 'Winnings', 'Last entry'],
    ...d.contributors.map((p) => [p.name, p.email, p.phone, p.pools, (p.spentCents / 100).toFixed(2), (p.owedCents / 100).toFixed(2), (p.wonCents / 100).toFixed(2), p.lastSeen.slice(0, 10)])]));
}

function users() {
  const list = st.data.users.users.filter((u) => match(u.name, u.email, u.teams));
  return html`${search('Search name, email or team')}
    <div class="card"><div class="table-wrap"><table class="table cards"><thead><tr><th>Account</th><th>Teams</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((u) => html`<tr>
      <td data-label="Account"><b>${u.name}</b>${u.isPlatformAdmin ? html` <span class="chip chip-open">Platform admin</span>` : ''}<div class="small muted">${u.email}</div></td>
      <td data-label="Teams" class="small">${u.teams || '—'}</td>
      <td data-label="Last sign-in" class="small">${u.last_login_at ? fmtDate(u.last_login_at, { dateStyle: 'medium' }) : '—'}</td>
      <td data-label="Status">${u.disabled_at ? html`<span class="chip chip-draft">Disabled</span>` : u.email_verified_at ? html`<span class="chip chip-open">Active</span>` : html`<span class="chip">Unconfirmed</span>`}</td>
      <td class="actions-cell"><button class="btn btn-xs" data-user="${u.id}">Manage</button></td></tr>`)}
    </tbody></table></div>${list.length ? '' : html`<p class="muted">No accounts match.</p>`}</div>`;
}

function userSheet(id) {
  const u = st.data.users.users.find((x) => x.id === id);
  const self = u.id === st.me.user.id;
  const s = sheet({
    title: u.name,
    body: html`<div class="stack">
      <p class="small muted" style="margin:0">${u.email} · joined ${fmtDate(u.created_at, { dateStyle: 'medium' })}${u.teams ? ` · ${u.teams}` : ''}</p>
      <form class="row" data-user-form style="gap:.4rem"><input class="input" name="name" value="${u.name}" maxlength="80" style="flex:1" aria-label="Name"><button class="btn btn-sm btn-primary">Rename</button></form>
      <div class="stack" style="gap:.5rem">
        ${u.envAdmin ? html`<p class="small muted">Platform admin via server configuration (PLATFORM_ADMIN_EMAILS).</p>`
          : self && u.isPlatformAdmin ? '' : html`<button class="btn" data-act="admin">${u.isPlatformAdmin ? 'Remove platform admin' : '⭐ Make platform admin'}</button>`}
        ${u.email_verified_at ? '' : html`<button class="btn" data-act="verify">✓ Mark email confirmed</button>`}
        <button class="btn" data-act="reset">✉️ Email a password reset link</button>
        ${self ? '' : html`<button class="btn ${u.disabled_at ? 'btn-primary' : 'btn-danger'}" data-act="disable">${u.disabled_at ? 'Re-enable account' : 'Disable account'}</button>`}
      </div></div>`,
  });
  const patch = async (body, msg) => {
    try { await api(`/platform/users/${id}`, { method: 'PATCH', body }); toast(msg, 'ok'); s.close(); refresh(); } catch (err) { toast(err.message, 'err'); }
  };
  s.el.querySelector('[data-user-form]').addEventListener('submit', (e) => { e.preventDefault(); patch({ name: e.target.name.value }, 'Renamed'); });
  s.el.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'admin') {
      if (!u.isPlatformAdmin && !(await confirmDialog({ title: 'Grant platform admin?', message: `${u.email} will be able to see and manage every team, account and the inbox.`, confirmText: 'Grant access' }))) return;
      patch({ platformAdmin: !u.isPlatformAdmin }, u.isPlatformAdmin ? 'Platform admin removed' : 'Platform admin granted');
    }
    if (act === 'verify') patch({ verifyEmail: true }, 'Email marked confirmed');
    if (act === 'reset') patch({ sendReset: true }, 'Reset link sent');
    if (act === 'disable') {
      if (!u.disabled_at && !(await confirmDialog({ title: 'Disable account?', message: 'They will be signed out everywhere and unable to sign in.', confirmText: 'Disable', danger: true }))) return;
      patch({ disabled: !u.disabled_at }, u.disabled_at ? 'Account re-enabled' : 'Account disabled');
    }
  });
}

function contributors() {
  const list = st.data.contributors.contributors.filter((p) => match(p.name, p.email, p.phone, p.team));
  return html`${search('Search name, email, phone or team', html`<button class="btn" data-export-all>⬇ Export CSV</button>`)}
    <div class="card"><div class="table-wrap"><table class="table cards"><thead><tr><th>Name</th><th>Team</th><th>Email</th><th>Phone</th><th>Spent</th><th>Won</th></tr></thead><tbody>
    ${list.slice(0, 500).map((p) => html`<tr><td data-label="Name"><b>${p.name}</b></td><td data-label="Team" class="small">${p.team}</td>
      <td data-label="Email">${p.email || '—'}</td><td data-label="Phone">${p.phone || '—'}</td>
      <td data-label="Spent">${money(p.spentCents)}${p.owedCents ? html`<div class="small muted">${money(p.owedCents)} unpaid</div>` : ''}</td><td data-label="Won">${p.wonCents ? money(p.wonCents) : '—'}</td></tr>`)}
    </tbody></table></div>${list.length > 500 ? html`<p class="small muted">Showing 500 of ${list.length} — export for the full list.</p>` : ''}${list.length ? '' : html`<p class="muted">No contributors match.</p>`}</div>`;
}

function inbox() {
  const d = st.data.inbox;
  return html`<div class="row between" style="margin-bottom:.75rem;flex-wrap:wrap;gap:.5rem"><p class="muted" style="margin:0">Mail sent to <b>${d.address}</b> lands here. Platform admins get an email alert for each new message.</p>
      <div class="row" style="gap:.4rem"><button class="btn btn-sm" data-archived>${st.archived ? '← Inbox' : 'Archived'}</button><button class="btn btn-sm btn-primary" data-compose>✏️ New email</button></div></div>
    <div class="card">${d.messages.length ? html`<div class="inbox-list">${d.messages.map((m) => html`<button class="inbox-item ${m.read_at ? '' : 'unread'}" data-msg="${m.id}">
        <span class="ib-from">${m.from_name || m.from_addr}${m.spam === 'FAIL' || m.virus === 'FAIL' ? html` <span class="chip chip-draft">⚠ ${m.virus === 'FAIL' ? 'virus' : 'spam'}</span>` : ''}</span>
        <span class="ib-subject">${m.subject}${m.replied_at ? html` <span class="chip">Replied</span>` : ''}<small>${m.preview || ''}</small></span>
        <time class="small muted">${fmtDate(m.received_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></button>`)}</div>`
      : html`<p class="muted">${st.archived ? 'No archived messages.' : 'No messages yet.'}</p>`}</div>`;
}

function composeSheet({ to = '', subject = '', inboundId = null, quote = '' } = {}) {
  const s = sheet({
    title: inboundId ? 'Reply' : 'New email', wide: true,
    body: html`<form class="stack" data-compose-form>
      <p class="small muted" style="margin:0">Sent from <b>${st.data.inbox?.address || st.data.overview?.inboundAddress || 'the platform address'}</b> via Amazon SES. Replies come back to this inbox.</p>
      <label class="field"><span>To</span><input name="to" type="email" value="${to}" required></label>
      <label class="field"><span>Subject</span><input name="subject" value="${subject}" maxlength="200" required></label>
      <label class="field"><span>Message</span><textarea name="text" rows="10" required>${quote}</textarea></label>
      <div class="sheet-foot"><button class="btn btn-primary btn-block" type="submit">Send</button></div></form>`,
  });
  const f = s.el.querySelector('[data-compose-form]');
  if (quote) setTimeout(() => { f.text.focus(); f.text.setSelectionRange(0, 0); }, 60);
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await api('/platform/mail', { method: 'POST', body: { to: f.to.value, subject: f.subject.value, text: f.text.value, inboundId } });
      toast('Sent', 'ok'); s.close(); refresh();
    } catch (err) { btn.disabled = false; toast(err.message, 'err'); }
  });
}

async function messageSheet(id) {
  let d;
  try { d = await api(`/platform/inbox/${id}`); } catch (err) { toast(err.message, 'err'); return; }
  const { message: m, replies } = d;
  const s = sheet({
    title: m.subject || '(no subject)', wide: true,
    body: html`<div class="stack">
      <dl class="kv"><dt>From</dt><dd>${m.from_name ? `${m.from_name} <${m.from_addr}>` : m.from_addr}</dd><dt>To</dt><dd>${m.to_addr}</dd><dt>Received</dt><dd>${fmtDate(m.received_at)}</dd>
        ${m.spam || m.virus ? html`<dt>Checks</dt><dd>Spam: ${m.spam || '—'} · Virus: ${m.virus || '—'}</dd>` : ''}</dl>
      ${m.virus === 'FAIL' ? html`<p class="notice warn small">This message was flagged as containing a virus. Don't open links from it.</p>` : ''}
      <pre class="mail-body">${m.body_text || (m.hasHtml ? '(HTML-only message — no text version)' : '(empty message)')}</pre>
      ${replies.length ? html`<div><h4>Replies</h4>${replies.map((r) => html`<div class="mail-reply"><div class="small muted">${fmtDate(r.created_at)} · ${r.sent_by} → ${r.to_email} · ${r.status}</div><pre class="mail-body">${r.body_text}</pre></div>`)}</div>` : ''}
      <div class="sheet-foot" style="flex-wrap:wrap"><button class="btn btn-primary grow" data-reply>↩ Reply</button>
        <button class="btn grow" data-unread>Mark unread</button><button class="btn grow" data-archive>${m.archived_at ? 'Unarchive' : 'Archive'}</button></div></div>`,
  });
  const patch = async (body) => { try { await api(`/platform/inbox/${id}`, { method: 'PATCH', body }); s.close(); refresh(); } catch (err) { toast(err.message, 'err'); } };
  s.el.querySelector('[data-reply]').addEventListener('click', () => {
    s.close();
    const quoted = (m.body_text || '').split('\n').map((l) => `> ${l}`).join('\n').slice(0, 4000);
    composeSheet({ to: m.from_addr, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, inboundId: m.id, quote: `\n\nOn ${fmtDate(m.received_at)}, ${m.from_addr} wrote:\n${quoted}` });
  });
  s.el.querySelector('[data-unread]').addEventListener('click', () => patch({ read: false }));
  s.el.querySelector('[data-archive]').addEventListener('click', () => patch({ archived: !m.archived_at }));
  refresh();
}

async function refresh() {
  st.tab = tabFromHash();
  try {
    const [main, ov] = await Promise.all([
      st.tab === 'inbox' ? api(`/platform/inbox${st.archived ? '?archived=1' : ''}`) : api(URLS[st.tab]),
      st.tab === 'overview' ? null : api(URLS.overview),
    ]);
    st.data[st.tab] = main;
    st.data.overview = ov || main;
  } catch (err) { toast(err.message, 'err'); return; }
  render();
}

const render = () => frame({ overview, teams, users, contributors, inbox }[st.tab]());

async function init() {
  st.me = await loadMe();
  if (!st.me.user) return location.assign('/login?next=/platform');
  if (!st.me.user.isPlatformAdmin) { app.innerHTML = '<main class="auth-wrap"><div class="auth-card"><h1>Not authorized</h1><p>This area is for platform administrators.</p></div></main>'; return; }
  window.addEventListener('hashchange', () => { st.q = ''; refresh(); });
  on(app, 'input', '[data-q]', (_e, el) => {
    st.q = el.value;
    const pos = el.selectionStart;
    render();
    const n = $('[data-q]');
    n.focus();
    n.setSelectionRange(pos, pos);
  });
  on(app, 'click', '[data-team]', (_e, b) => teamSheet(Number(b.dataset.team)));
  on(app, 'click', '[data-user]', (_e, b) => userSheet(Number(b.dataset.user)));
  on(app, 'click', '[data-msg]', (_e, b) => messageSheet(Number(b.dataset.msg)));
  on(app, 'click', '[data-compose]', () => composeSheet());
  on(app, 'click', '[data-archived]', () => { st.archived = !st.archived; refresh(); });
  on(app, 'click', '[data-export-all]', () => download('teampoolhub-contributors.csv', [['Team', 'Name', 'Email', 'Phone', 'Pools', 'Spent', 'Unpaid', 'Winnings', 'First entry', 'Last entry'],
    ...st.data.contributors.contributors.map((p) => [p.team, p.name, p.email, p.phone, p.pools, (p.spentCents / 100).toFixed(2), (p.owedCents / 100).toFixed(2), (p.wonCents / 100).toFixed(2), p.firstSeen.slice(0, 10), p.lastSeen.slice(0, 10)])]));
  refresh();
}
init();
