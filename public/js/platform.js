// Platform admin console: every team, account, contributor and the shared inbox.
import { $, api, html, raw, loadMe, toast, on, fmtDate, money, sheet, confirmDialog } from './core.js';

const app = $('#app');
const TABS = [['overview', '📊 Overview'], ['teams', '🏟 Teams'], ['users', '👤 Accounts'], ['contributors', '📇 Contributors'], ['inbox', '✉️ Inbox'], ['settings', '⚙️ Settings']];
const st = { tab: 'overview', q: '', data: {}, me: null, archived: false, open: new Set(['ses']) };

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
  const sandbox = st.data.overview?.sandbox;
  app.innerHTML = String(html`<div class="platform">
    <header class="platform-head"><div><h1>Platform admin</h1><p class="muted small">Signed in as ${st.me.user.email}</p></div>
      <div class="row" style="gap:.5rem">${sandbox ? html`<button class="btn btn-sm" data-sandbox>🧪 ${sandbox === 'self' ? 'Sandbox console' : 'Open sandbox'}</button>` : ''}<a class="btn btn-sm" href="/login">My team sites</a></div></header>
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

// ---------------- Settings ----------------
const bytes = (n) => (n == null ? '—' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const domainOf = () => location.hostname.replace(/^www\./, '');
const codeBlock = (title, code) => html`<div class="code-block"><div class="cb-head"><span>${title}</span><button type="button" class="btn btn-xs" data-copy-code>Copy</button></div><pre>${code}</pre></div>`;
const sourceTag = (f) => (f.source === 'saved' ? html`<span class="chip chip-open">Saved here</span>` : f.source === 'env' ? html`<span class="chip">From server env</span>` : html`<span class="chip chip-draft">Not set</span>`);

function field(section, key, f, opts = {}) {
  const id = `${section}-${key}`;
  const clear = f.source === 'saved' ? html`<button type="button" class="link-btn small" data-clear="${section}:${key}">Reset</button>` : '';
  if (f.type === 'bool') {
    return html`<label class="check setting-row"><input type="checkbox" name="${key}" ${f.value ? 'checked' : ''}> <span><b>${f.label}</b>${opts.hint ? html`<small>${opts.hint}</small>` : ''}</span></label>`;
  }
  const secret = f.type === 'secret';
  const isKey = key === 'access_key_id';
  const value = secret || isKey ? '' : f.type === 'list' ? f.value.join(', ') : f.value ?? '';
  const ph = secret ? (f.isSet ? `${f.hint} — leave blank to keep` : 'Paste secret access key') : isKey ? (f.isSet ? `${f.value} — leave blank to keep` : 'AKIA…') : opts.placeholder || '';
  return html`<label class="field" for="${id}"><span class="row between" style="gap:.4rem"><span>${f.label}</span><span class="row" style="gap:.35rem">${sourceTag(f)}${clear}</span></span>
    <input id="${id}" name="${key}" value="${value}" placeholder="${ph}" ${secret ? raw('type="password" autocomplete="new-password"') : raw('autocomplete="off"')} ${f.type === 'int' ? raw('inputmode="numeric"') : ''} spellcheck="false">
    ${opts.hint ? html`<span class="hint">${opts.hint}</span>` : ''}</label>`;
}

function sesPolicies(s) {
  const region = s.fields.region.value || 'us-east-1';
  const dom = domainOf();
  return {
    send: JSON.stringify({
      Version: '2012-10-17',
      Statement: [{
        Sid: 'TeamPoolHubSendEmail', Effect: 'Allow', Action: ['ses:SendEmail', 'ses:SendRawEmail'],
        Resource: [`arn:aws:ses:${region}:<ACCOUNT_ID>:identity/${dom}`, `arn:aws:ses:${region}:<ACCOUNT_ID>:configuration-set/*`],
        Condition: { StringLike: { 'ses:FromAddress': `*@${dom}` } },
      }],
    }, null, 2),
    topic: JSON.stringify({
      Version: '2012-10-17',
      Statement: [{
        Sid: 'AllowSESPublish', Effect: 'Allow', Principal: { Service: 'ses.amazonaws.com' }, Action: 'SNS:Publish',
        Resource: `arn:aws:sns:${region}:<ACCOUNT_ID>:teampoolhub-inbound`, Condition: { StringEquals: { 'AWS:SourceAccount': '<ACCOUNT_ID>' } },
      }],
    }, null, 2),
  };
}

function s3Policy(s) {
  const bucket = s.fields.bucket.value || '<BUCKET>';
  const prefix = (s.fields.prefix.value || '').replace(/^\/+/, '');
  return JSON.stringify({
    Version: '2012-10-17',
    Statement: [{ Sid: 'TeamPoolHubBackups', Effect: 'Allow', Action: ['s3:PutObject', 's3:GetObject'], Resource: `arn:aws:s3:::${bucket}/${prefix}*` }],
  }, null, 2);
}

function settings() {
  const d = st.data.settings;
  const ses = d.ses;
  const s3 = d.s3;
  const P = sesPolicies(ses);
  const dom = domainOf();
  const region = ses.fields.region.value || 'us-east-1';
  const last = d.backups.find((b) => b.status === 'ok');
  const sec = (key, icon, title, status, body) => html`<details class="card settings-sec" data-sec="${key}" ${st.open.has(key) ? 'open' : ''}>
    <summary><span class="ss-ico">${icon}</span><span class="ss-title"><b>${title}</b><small>${status}</small></span><span class="ss-chev" aria-hidden="true">›</span></summary>
    <div class="ss-body">${body}</div></details>`;
  return html`<p class="muted small" style="margin-top:0">Platform-wide AWS settings. Secrets are encrypted in the database with a key kept only on the server (<span class="mono">${d.keyFile}</span>) and are never shown again after saving. Values marked <b>From server env</b> come from <span class="mono">/etc/teampoolhub/teampoolhub.env</span> until you save them here.</p>
    ${sec('ses', '✉️', 'Email — Amazon SES', ses.enabled ? `Sending from ${ses.fields.from_email.value} · ${region}${ses.fields.inbound_topic_arns.isSet ? ' · inbox receiving on' : ' · inbox receiving not set up'}` : 'Not configured — emails are only logged', html`
      <form class="settings-form" data-settings="ses" novalidate>
        <div class="grid-2">${field('ses', 'region', ses.fields.region, { placeholder: 'us-east-1' })}${field('ses', 'from_email', ses.fields.from_email, { placeholder: `TeamPoolHub <no-reply@${dom}>`, hint: 'Must be on a domain verified in SES.' })}</div>
        <div class="grid-2">${field('ses', 'access_key_id', ses.fields.access_key_id)}${field('ses', 'secret_access_key', ses.fields.secret_access_key)}</div>
        <div class="grid-2">${field('ses', 'legal_email', ses.fields.legal_email, { placeholder: `privacy@${dom}`, hint: 'Shown on the Privacy Policy; replies from the inbox come from here.' })}
          ${field('ses', 'inbound_topic_arns', ses.fields.inbound_topic_arns, { placeholder: `arn:aws:sns:${region}:123456789012:teampoolhub-inbound`, hint: 'Only SNS messages from these topics are accepted (inbox and delivery events).' })}</div>
        <div class="grid-2">${field('ses', 'configuration_set', ses.fields.configuration_set, { placeholder: 'teampoolhub-events', hint: 'Optional. Sends through this SES configuration set so delivery, bounce and complaint events reach TeamPoolHub.' })}</div>
        <div class="row" style="gap:.5rem"><button class="btn btn-primary" type="submit">Save email settings</button><button type="button" class="btn" data-test="ses" ${ses.enabled ? '' : 'disabled'}>Send test email to me</button></div>
      </form>
      <details class="sub"><summary>IAM policy — sending</summary>
        <p class="small">Create an IAM user (e.g. <span class="mono">teampoolhub-ses</span>) with <b>only</b> this policy, then create an access key for it. Replace <span class="mono">&lt;ACCOUNT_ID&gt;</span> with your 12-digit AWS account ID.</p>
        ${codeBlock('teampoolhub-ses-send.json', P.send)}</details>
      <details class="sub"><summary>Setup — sending email</summary><ol class="steps small">
        <li>AWS console → <b>Amazon SES</b> (region <b>${region}</b>) → <b>Identities</b> → <b>Create identity</b> → Domain <span class="mono">${dom}</span>. Turn on <b>Easy DKIM</b> and publish the 3 CNAME records (Route 53 can add them automatically).</li>
        <li>Optional but recommended: set a <b>custom MAIL FROM</b> domain (e.g. <span class="mono">mail.${dom}</span>) and add the MX + SPF records it shows, so mail passes DMARC alignment.</li>
        <li>Add a DMARC record: TXT <span class="mono">_dmarc.${dom}</span> → <span class="mono">v=DMARC1; p=quarantine; rua=mailto:${ses.fields.legal_email.value || `privacy@${dom}`}</span></li>
        <li>New accounts start in the SES <b>sandbox</b> (can only send to verified addresses). Under <b>Account dashboard</b>, choose <b>Request production access</b> — describe transactional mail (receipts, sign-in links, alerts).</li>
        <li>IAM → <b>Users</b> → <b>Create user</b> <span class="mono">teampoolhub-ses</span> (no console access) → attach the policy above → <b>Security credentials</b> → <b>Create access key</b> (“Application running outside AWS”). Paste the key ID and secret here and save.</li>
        <li>Click <b>Send test email to me</b>. Check the message arrives and isn't in spam.</li></ol></details>
      <details class="sub"><summary>SNS topic access policy — receiving</summary>
        <p class="small">SES adds this automatically when you pick the topic in a receipt rule. If you create the topic by hand, use it as the topic's access policy.</p>
        ${codeBlock('teampoolhub-inbound-topic-policy.json', P.topic)}</details>
      <details class="sub"><summary>Setup — receiving mail at ${ses.fields.legal_email.value || `privacy@${dom}`}</summary><ol class="steps small">
        <li>Receiving is only available in some regions (us-east-1, us-west-2, eu-west-1 and a few others). Use one of those for the steps below.</li>
        <li><b>Route 53</b> → hosted zone <span class="mono">${dom}</span> → create an <b>MX</b> record on the root: <span class="mono">10 inbound-smtp.${region}.amazonaws.com</span>. ⚠ This routes <b>all</b> mail for ${dom} to SES — don't do this if the domain already receives mail elsewhere.</li>
        <li><b>SNS</b> → <b>Topics</b> → <b>Create topic</b> (Standard) named <span class="mono">teampoolhub-inbound</span>. Copy its ARN into <b>Inbound SNS topic ARNs</b> above and <b>save first</b>.</li>
        <li>In the topic → <b>Create subscription</b> → Protocol <b>HTTPS</b> → Endpoint <span class="mono">${ses.inboundUrl}</span>. It confirms itself within a few seconds (status becomes “Confirmed”).</li>
        <li><b>SES</b> → <b>Email receiving</b> → <b>Create rule set</b> → <b>Set as active</b> → <b>Create rule</b>: recipient <span class="mono">${ses.fields.legal_email.value || `privacy@${dom}`}</span>, enable <b>spam and virus scanning</b>, action <b>Publish to Amazon SNS topic</b> → <span class="mono">teampoolhub-inbound</span>, encoding <b>UTF-8</b>.</li>
        <li>Send an email to the inbox address from a personal account — it should appear under <a href="#inbox">Inbox</a> and every platform admin gets an alert. Messages over 150 KB (large attachments) are bounced by SES's SNS action.</li></ol></details>
      <details class="sub"><summary>Setup — delivery, bounce &amp; complaint tracking</summary><ol class="steps small">
        <li>Opens and link clicks are tracked by TeamPoolHub itself — no AWS setup needed. Automatic opens (Apple Mail Privacy Protection, mail-server security scanners) are recorded separately and never counted as "Opened".</li>
        <li><b>SNS</b> → <b>Create topic</b> (Standard) <span class="mono">teampoolhub-events</span> → subscription <b>HTTPS</b> → <span class="mono">${ses.inboundUrl}</span>. Add the topic ARN to <b>Inbound SNS topic ARNs</b> above and save.</li>
        <li><b>SES</b> → <b>Configuration sets</b> → <b>Create set</b> <span class="mono">teampoolhub-events</span> → <b>Event destinations</b> → <b>Add destination</b>: events <b>Deliveries, Hard bounces, Complaints, Delivery delays, Rejects</b> (leave Opens/Clicks off) → destination <b>Amazon SNS</b> → <span class="mono">teampoolhub-events</span>.</li>
        <li>Enter the configuration set name above and save. The sending IAM policy already allows configuration sets.</li></ol></details>
    `)}
    ${sec('s3', '🗄', 'Backups — Amazon S3', s3.enabled ? `${s3.fields.bucket.value} · ${s3.fields.schedule_enabled.value ? `daily at ${String(s3.fields.schedule_hour.value).padStart(2, '0')}:00 UTC` : 'daily backups off'} · ${last ? `last backup ${fmtDate(last.started_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'no backups yet'}` : 'Not configured', html`
      <form class="settings-form" data-settings="s3" novalidate>
        <div class="grid-2">${field('s3', 'bucket', s3.fields.bucket, { placeholder: `${dom.replace(/\./g, '-')}-backups` })}${field('s3', 'region', s3.fields.region, { placeholder: 'us-east-1' })}</div>
        <div class="grid-2">${field('s3', 'access_key_id', s3.fields.access_key_id)}${field('s3', 'secret_access_key', s3.fields.secret_access_key)}</div>
        <div class="grid-2">${field('s3', 'prefix', s3.fields.prefix, { placeholder: 'teampoolhub/', hint: 'Backups go to <prefix>db/YYYY/MM/…' })}${field('s3', 'schedule_hour', s3.fields.schedule_hour, { hint: `0–23 UTC. 7 = ${new Date(Date.UTC(2026, 0, 1, 7)).toLocaleTimeString([], { hour: 'numeric' })} your time.` })}</div>
        ${field('s3', 'schedule_enabled', s3.fields.schedule_enabled, { hint: 'Takes a snapshot once a day. Platform admins are emailed if a scheduled backup fails.' })}
        <div class="row" style="gap:.5rem;flex-wrap:wrap"><button class="btn btn-primary" type="submit">Save backup settings</button><button type="button" class="btn" data-test="s3" ${s3.enabled ? '' : 'disabled'}>Test bucket access</button><button type="button" class="btn" data-backup-now ${s3.enabled ? '' : 'disabled'}>⬆ Back up now</button></div>
      </form>
      <h4 style="margin:1.1rem 0 .4rem">Recent backups</h4>
      ${d.backups.length ? html`<ul class="backup-list">${d.backups.map((b) => html`<li class="is-${b.status}">
          <span class="bl-ico">${b.status === 'ok' ? '✅' : b.status === 'running' ? '⏳' : '⚠️'}</span>
          <span class="bl-main"><b>${fmtDate(b.started_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</b>
            <small>${b.trigger === 'scheduled' ? 'Daily' : `Manual · ${b.actor || ''}`} · ${b.status === 'ok' ? bytes(b.bytes) : b.status}${b.error ? ` — ${b.error}` : ''}</small>
            ${b.s3_key ? html`<small class="mono ellipsis">${b.s3_key}</small>` : ''}</span>
          ${b.status === 'ok' ? html`<a class="btn btn-xs" href="/api/platform/backups/${b.id}/download" download>⬇</a>` : ''}</li>`)}</ul>` : html`<p class="small muted">No S3 backups yet.</p>`}
      <details class="sub"><summary>IAM policy</summary>
        <p class="small">Attach to a dedicated IAM user (e.g. <span class="mono">teampoolhub-backup</span>). It can only write and read backups under the prefix — it <b>cannot delete or list</b>, so a leaked key can't wipe your history.</p>
        ${codeBlock('teampoolhub-s3-backup.json', s3Policy(s3))}</details>
      <details class="sub"><summary>Setup</summary><ol class="steps small">
        <li>AWS console → <b>S3</b> → <b>Create bucket</b>, e.g. <span class="mono">${s3.fields.bucket.value || `${dom.replace(/\./g, '-')}-backups`}</span>, in the same region as the server. Keep <b>Block all public access</b> ON, turn <b>Bucket Versioning</b> ON, default encryption <b>SSE-S3</b>.</li>
        <li>Bucket → <b>Management</b> → <b>Create lifecycle rule</b> (prefix <span class="mono">${s3.fields.prefix.value || 'teampoolhub/'}db/</span>): transition to <b>Glacier Instant Retrieval</b> after 30 days, <b>expire</b> current versions after 365 days, and permanently delete noncurrent versions after 30 days. This handles retention — the app never deletes backups.</li>
        <li>Optional: enable <b>Object Lock</b> (only at bucket creation) in Governance mode for tamper-proof backups.</li>
        <li>IAM → <b>Users</b> → <b>Create user</b> <span class="mono">teampoolhub-backup</span> → attach the policy above (Create policy → JSON) → <b>Create access key</b>. Paste the bucket, region and keys here and save.</li>
        <li>Click <b>Test bucket access</b>, then <b>Back up now</b>, and turn on <b>Daily backup</b>.</li></ol></details>
      <details class="sub"><summary>How to restore</summary><ol class="steps small">
        <li>Download a backup above (or from the S3 console) and unzip it: <span class="mono">gunzip teampoolhub-….db.gz</span></li>
        <li>On the server: <span class="mono">sudo systemctl stop teampoolhub</span></li>
        <li>Keep the current DB aside, then copy the backup in place: <span class="mono">sudo mv /var/lib/teampoolhub/teampoolhub.db{,.old}; sudo rm -f /var/lib/teampoolhub/teampoolhub.db-wal /var/lib/teampoolhub/teampoolhub.db-shm; sudo install -o teampoolhub -g teampoolhub -m 600 teampoolhub-….db /var/lib/teampoolhub/teampoolhub.db</span></li>
        <li><span class="mono">sudo systemctl start teampoolhub</span> and check the site. Saved AWS secrets only decrypt with the same server's <span class="mono">${d.keyFile}</span> — on a new server, re-enter them here.</li>
        <li>Uploaded logos and Venmo QR images live in <span class="mono">/var/lib/teampoolhub/uploads</span> and are not in the database backup.</li></ol></details>
    `)}`;
}

async function refresh() {
  st.tab = tabFromHash();
  try {
    const [main, ov] = await Promise.all([
      st.tab === 'inbox' ? api(`/platform/inbox${st.archived ? '?archived=1' : ''}`)
        : st.tab === 'settings' ? Promise.all([api('/platform/settings'), api('/platform/backups')]).then(([s, b]) => ({ ...s, backups: b.backups }))
          : api(URLS[st.tab]),
      st.tab === 'overview' ? null : api(URLS.overview),
    ]);
    st.data[st.tab] = main;
    st.data.overview = ov || main;
  } catch (err) { toast(err.message, 'err'); return; }
  render();
}

const render = () => frame({ overview, teams, users, contributors, inbox, settings }[st.tab]());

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
  on(app, 'click', '[data-sandbox]', async (_e, b) => {
    b.classList.add('is-busy');
    try { location.assign((await api('/platform/sandbox/launch', { method: 'POST' })).url); } catch (err) { toast(err.message, 'err'); b.classList.remove('is-busy'); }
  });
  on(app, 'click', '[data-user]', (_e, b) => userSheet(Number(b.dataset.user)));
  on(app, 'click', '[data-msg]', (_e, b) => messageSheet(Number(b.dataset.msg)));
  on(app, 'click', '[data-compose]', () => composeSheet());
  on(app, 'click', '[data-archived]', () => { st.archived = !st.archived; refresh(); });
  app.addEventListener('toggle', (e) => { const s = e.target.closest?.('[data-sec]'); if (s === e.target) { if (s.open) st.open.add(s.dataset.sec); else st.open.delete(s.dataset.sec); } }, true);
  on(app, 'submit', '[data-settings]', async (e, f) => {
    e.preventDefault();
    const body = {};
    for (const el of f.elements) if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try { await api(`/platform/settings/${f.dataset.settings}`, { method: 'PUT', body }); toast('Settings saved', 'ok'); await refresh(); } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
  });
  on(app, 'click', '[data-clear]', async (_e, b) => {
    const [section, key] = b.dataset.clear.split(':');
    if (!(await confirmDialog({ title: 'Reset this setting?', message: 'The saved value is removed and the server env value (if any) is used instead.', confirmText: 'Reset' }))) return;
    try { await api(`/platform/settings/${section}`, { method: 'PUT', body: { clear: [key] } }); toast('Reset', 'ok'); refresh(); } catch (err) { toast(err.message, 'err'); }
  });
  on(app, 'click', '[data-test]', async (_e, b) => {
    b.disabled = true;
    const label = b.textContent;
    b.textContent = 'Testing…';
    try {
      const r = await api(`/platform/settings/${b.dataset.test}/test`, { method: 'POST' });
      toast(b.dataset.test === 'ses' ? `Test email sent to ${r.to}` : `Bucket OK — wrote ${r.key}`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
    b.disabled = false;
    b.textContent = label;
  });
  on(app, 'click', '[data-backup-now]', async (_e, b) => {
    b.disabled = true;
    b.textContent = 'Backing up…';
    try { const r = await api('/platform/backups', { method: 'POST' }); toast(`Backup uploaded (${bytes(r.backup.bytes)})`, 'ok'); } catch (err) { toast(err.message, 'err'); }
    refresh();
  });
  on(app, 'click', '[data-copy-code]', async (_e, b) => {
    await navigator.clipboard?.writeText(b.closest('.code-block').querySelector('pre').textContent);
    toast('Copied', 'ok');
  });
  on(app, 'click', '[data-export-all]', () => download('teampoolhub-contributors.csv', [['Team', 'Name', 'Email', 'Phone', 'Pools', 'Spent', 'Unpaid', 'Winnings', 'First entry', 'Last entry'],
    ...st.data.contributors.contributors.map((p) => [p.team, p.name, p.email, p.phone, p.pools, (p.spentCents / 100).toFixed(2), (p.owedCents / 100).toFixed(2), (p.wonCents / 100).toFixed(2), p.firstSeen.slice(0, 10), p.lastSeen.slice(0, 10)])]));
  refresh();
}
init();
