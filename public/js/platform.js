// Platform (super admin) console.
import { $, api, html, loadMe, toast, on, fmtDate } from './core.js';

const app = $('#app');

async function init() {
  const me = await loadMe();
  if (!me.user) return location.assign('/login?next=/platform');
  if (!me.user.isPlatformAdmin) { app.innerHTML = '<main class="auth-wrap"><div class="auth-card"><h1>Not authorized</h1></div></main>'; return; }
  const { tenants } = await api('/platform/tenants');
  app.innerHTML = String(html`<main id="main" class="home-wrap" style="background:#fff;border-radius:20px;margin:1rem auto">
    <div class="page-head"><h1>Platform · Tenants</h1><div class="actions"><a class="btn btn-sm" href="/login">My sites</a></div></div>
    <div class="table-wrap"><table class="table cards"><thead><tr><th>Site</th><th>Owners</th><th>Pools</th><th>Created</th><th>Status</th><th></th></tr></thead>
    <tbody>${tenants.map((t) => html`<tr>
      <td data-label="Site"><b>${t.name}</b><div class="small muted">${t.slug}</div></td>
      <td data-label="Owners" class="small">${t.owners || '—'}</td>
      <td data-label="Pools">${t.contests}</td>
      <td data-label="Created" class="small">${fmtDate(t.created_at, { dateStyle: 'medium' })}</td>
      <td data-label="Status"><span class="chip ${t.status === 'active' ? 'chip-open' : 'chip-draft'}">${t.status}</span></td>
      <td class="actions-cell"><a class="btn btn-xs" href="${t.adminUrl}">Open admin</a>
        <button class="btn btn-xs ${t.status === 'active' ? 'btn-danger' : 'btn-success'}" data-toggle="${t.id}" data-status="${t.status === 'active' ? 'suspended' : 'active'}">${t.status === 'active' ? 'Suspend' : 'Activate'}</button></td>
    </tr>`)}</tbody></table></div></main>`);
  on(app, 'click', '[data-toggle]', async (_e, b) => {
    await api(`/platform/tenants/${b.dataset.toggle}`, { method: 'PATCH', body: { status: b.dataset.status } });
    toast('Updated', 'ok');
    init();
  });
}
init();
