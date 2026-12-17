// Sandbox tools: scenarios, sell-outs, the game simulator, captured email and tester feedback.
// Mounted full-page at /sandbox (all teams) and inside each team admin at /admin/sandbox (that team only).
import { api, boot, confirmDialog, fmtDate, html, on, sheet, toast } from '../core.js';

const inSandbox = (u) => {
  try {
    const { protocol, hostname } = new URL(u, location.href);
    return /^https?:$/.test(protocol) && (hostname === boot.baseDomain || hostname.endsWith(`.${boot.baseDomain}`));
  } catch { return false; }
};
// Tester-supplied URLs are only linked when they point inside this sandbox.
const sandboxHref = (u) => (inSandbox(u) ? u : '#');

const LENGTHS = [[0.5, '30 sec'], [1, '1 min'], [3, '3 min'], [5, '5 min'], [10, '10 min'], [30, '30 min'], [60, '1 hour'], [180, '3 hours (real time)']];
const KIND_ICON = { bug: '🐞', ux: '🧭', copy: '✏️', idea: '💡', praise: '👍' };

/** Renders the sandbox tools into `root`. `tenant` (slug) scopes pools and new scenarios to one team. */
export async function mountSandbox(root, { tenant = null, me, header = '' } = {}) {
  const st = { status: null, fbStatus: 'open', feedback: [], emails: [], length: 3, timer: null };
  const isAdmin = Boolean(me.user.isPlatformAdmin);
  const q = (sel) => root.querySelector(sel);
  const statusUrl = `/sandbox/status${tenant ? `?tenant=${encodeURIComponent(tenant)}` : ''}`;
  const external = tenant ? '' : html` target="_blank" rel="noopener"`;
  const lengthSelect = (name) => html`<select class="input sbx-len" name="${name}" aria-label="Game length">
    ${LENGTHS.map(([m, l]) => html`<option value="${m}" ${st.length === m ? 'selected' : ''}>${l}</option>`)}</select>`;

  st.status = await api(statusUrl);
  root.innerHTML = String(html`<div class="sbx-tools stack">
    ${header}
    <div class="notice info small">🧪 Isolated sandbox — its own database and data. Email is captured below, never sent. Signed in as ${me.user.email}.
      <span class="row" style="gap:.4rem;margin-top:.5rem"><button class="btn btn-xs" data-seed>🌱 Add sample pools</button>${isAdmin ? html`<button class="btn btn-xs btn-danger" data-reset>↺ Reset whole sandbox</button>` : ''}</span></div>
    <section class="card"><h3 class="card-title">New test pool</h3>
      <form data-scenario class="sbx-grid">
        <label class="field"><span>Pool type</span><select class="input" name="kind">
          <option value="squares">Squares 10×10</option><option value="squares5">Quick Squares 5×5</option><option value="pickem">Pick'em</option><option value="confidence">Confidence pick'em</option></select></label>
        <label class="field"><span>Games</span><input class="input" name="games" type="number" min="1" max="16" value="1"><span class="hint">Squares 1–4 · pick'em 1–16</span></label>
        <label class="field"><span>Fill %</span><input class="input" name="fillPct" type="number" min="0" max="100" value="100"><span class="hint">100 = sold out (pick'em: 50 entries)</span></label>
        <label class="field"><span>Paid %</span><input class="input" name="paidPct" type="number" min="0" max="100" value="70"></label>
        <label class="field"><span>Start games</span><select class="input" name="start"><option value="">Not yet</option>${LENGTHS.map(([m, l]) => html`<option value="${m}">Now · ${l} game</option>`)}</select></label>
        ${tenant ? '' : html`<label class="field"><span>Team</span><select class="input" name="tenant"><option value="">Sandbox Sharks (default)</option>${st.status.tenants.map((t) => html`<option value="${t.slug}">${t.name}</option>`)}</select></label>`}
        <label class="check" style="align-self:center"><input type="checkbox" name="digits" checked> Draw squares numbers</label>
        <div class="row" style="align-self:end"><button class="btn btn-primary" type="submit">Create pool</button></div>
      </form></section>
    <section data-pools></section>
    ${isAdmin ? html`<section class="card" id="feedback"><div class="row between"><h3 class="card-title" style="margin:0">💬 Feedback</h3>
      <div class="row" style="gap:.5rem"><select class="input" data-fb-filter style="width:auto">${['open', 'new', 'triaged', 'done', 'wontfix', 'all'].map((s) => html`<option ${st.fbStatus === s ? 'selected' : ''}>${s}</option>`)}</select>
      <a class="btn btn-sm" data-fb-md href="/api/sandbox/feedback.md?status=${st.fbStatus}" target="_blank" rel="noopener">Markdown ↗</a></div></div>
      <div data-feedback style="margin-top:.75rem"></div></section>` : ''}
    <section class="card"><div class="row between"><h3 class="card-title" style="margin:0">✉️ Captured email</h3><button class="btn btn-xs" data-emails-refresh>Refresh</button></div>
      ${isAdmin ? html`<div data-realmail style="margin-top:.75rem"></div>` : ''}
      <div data-emails style="margin-top:.75rem"></div></section>
  </div>`);

  function gameRow(c, g) {
    const sim = g.provider === 'sim';
    return html`<div class="sbx-game">
      <div class="row between"><b>${g.away} ${g.awayScore} @ ${g.home} ${g.homeScore}</b>
        <span class="small">${g.state === 'pre' ? 'Not started' : g.detail || g.state}${g.running ? ` · ▶ ${g.lengthMin} min game` : ''}${sim ? '' : ` · ${g.provider}`}</span></div>
      ${sim ? html`<div class="row sbx-ctl">
        ${g.running ? html`<button class="btn btn-xs" data-act="sim-pause" data-c="${c.id}" data-g="${g.id}">⏸ Pause</button>
            <button class="btn btn-xs" data-act="sim-speed" data-c="${c.id}" data-g="${g.id}" data-len-from="${c.id}">⏩ Apply length</button>`
          : g.state !== 'post' ? html`<button class="btn btn-xs btn-primary" data-act="sim-start" data-c="${c.id}" data-g="${g.id}" data-len-from="${c.id}">▶ Start</button>` : ''}
        ${g.state !== 'post' ? html`<button class="btn btn-xs" data-act="sim-quarter" data-c="${c.id}" data-g="${g.id}">⏭ Quarter</button><button class="btn btn-xs" data-act="sim-finish" data-c="${c.id}" data-g="${g.id}">🏁 Finish</button>` : ''}
        <button class="btn btn-xs" data-act="sim-reset" data-c="${c.id}" data-g="${g.id}">↺ Reset</button>
        ${g.state !== 'post' ? ['away', 'home'].map((side) => html`<span class="small muted">${g[side]}</span>${[7, 3].map((p) => html`<button class="btn btn-xs" data-act="sim-score" data-c="${c.id}" data-g="${g.id}" data-side="${side}" data-pts="${p}">+${p}</button>`)}`) : ''}
      </div>` : ''}</div>`;
  }

  function pools() {
    const list = st.status.contests;
    q('[data-pools]').innerHTML = String(html`<div class="card"><h3 class="card-title">Pools (${list.length})</h3>
      ${list.length ? '' : html`<p class="muted">No pools yet — create one above or add the sample pools.</p>`}
      ${list.map((c) => {
        const allSim = c.games.every((g) => g.provider === 'sim');
        const anyRunning = c.games.some((g) => g.running);
        return html`<article class="sbx-pool">
          <div class="row between"><div style="min-width:0"><b>${c.title}</b>
            <div class="small muted">${tenant ? '' : `${c.tenantName} · `}${c.type === 'squares' ? `squares ${c.grid}×${c.grid}` : "pick'em"} · <span class="chip chip-${c.status}">${c.status}</span>${c.isDemo ? html` <span class="chip chip-demo">demo</span>` : ''}
            · ${c.capacity ? `${c.sold}/${c.capacity} sold` : `${c.sold} entries`} · ${c.paid} paid${c.type === 'squares' ? ` · numbers ${c.digits ? 'drawn' : 'not drawn'}` : ''}</div></div>
            <div class="row" style="gap:.4rem"><a class="btn btn-xs" href="${c.url}" target="_blank" rel="noopener">Public ↗</a><a class="btn btn-xs" href="${c.adminUrl}"${external}>Manage</a></div></div>
          <div class="row sbx-ctl">
            ${c.capacity == null || c.sold < c.capacity ? html`<button class="btn btn-xs btn-primary" data-act="sellout" data-c="${c.id}">💰 Sell out</button><button class="btn btn-xs" data-act="fill" data-pct="50" data-c="${c.id}">+50%</button>` : html`<span class="chip chip-open">Sold out</span>`}
            ${c.paid < c.sold ? html`<button class="btn btn-xs" data-act="mark-paid" data-c="${c.id}">✓ Mark all paid</button>` : ''}
            ${c.sold ? html`<button class="btn btn-xs" data-act="clear" data-c="${c.id}">🗑 Clear entries</button>` : ''}
            ${c.type === 'squares' && !c.digits ? html`<button class="btn btn-xs" data-act="digits" data-c="${c.id}">🎲 Draw numbers</button>` : ''}
            ${c.status === 'open' ? html`<button class="btn btn-xs" data-act="closed" data-c="${c.id}">🔒 Lock</button>` : c.status === 'closed' || c.status === 'draft' ? html`<button class="btn btn-xs" data-act="open" data-c="${c.id}">🔓 Open</button>` : ''}
            ${allSim ? '' : html`<button class="btn btn-xs" data-act="to-sim" data-c="${c.id}">🧪 Make games simulated</button>`}
          </div>
          ${allSim && c.games.length > 1 ? html`<div class="row sbx-ctl"><span class="small muted">All ${c.games.length} games:</span>
            ${anyRunning ? html`<button class="btn btn-xs" data-act="sim-pause" data-c="${c.id}">⏸ Pause all</button>` : html`<button class="btn btn-xs btn-primary" data-act="sim-start" data-c="${c.id}" data-len-from="${c.id}">▶ Start all</button>`}
            <button class="btn btn-xs" data-act="sim-finish" data-c="${c.id}">🏁 Finish all</button><button class="btn btn-xs" data-act="sim-reset" data-c="${c.id}">↺ Reset all</button></div>` : ''}
          ${allSim ? html`<div class="row sbx-ctl"><span class="small muted">Game length</span>${lengthSelect(`len-${c.id}`)}</div>` : ''}
          ${c.games.map((g) => gameRow(c, g))}
        </article>`;
      })}</div>`);
  }

  function feedbackList() {
    q('[data-feedback]').innerHTML = String(st.feedback.length ? html`${st.feedback.map((f) => html`<article class="sbx-fbitem sev-${f.severity}">
        <div class="row between"><b>#${f.id} ${KIND_ICON[f.kind] || ''} ${f.kind} · ${f.severity}</b><span class="small muted">${f.user_email} · ${fmtDate(f.created_at)}</span></div>
        <p class="sbx-msg">${f.message}</p>
        <div class="small muted"><a href="${sandboxHref(f.page_url)}" target="_blank" rel="noopener">${f.page_url}</a>${f.modal ? ` · dialog “${f.modal}”` : ''}${f.element ? ` · ${f.element.selector}` : ''}</div>
        ${f.context?.errors?.length ? html`<div class="small" style="color:var(--danger,#b91c1c)">${f.context.errors.length} JS error(s) captured</div>` : ''}
        <div class="row" style="gap:.5rem;margin-top:.5rem"><select class="input" data-fb-status="${f.id}" style="width:auto">${['new', 'triaged', 'done', 'wontfix'].map((s) => html`<option ${f.status === s ? 'selected' : ''}>${s}</option>`)}</select>
          <input class="input" data-fb-note="${f.id}" value="${f.note}" placeholder="Triage note" style="flex:1 1 12rem"></div>
      </article>`)}` : html`<p class="muted">No ${st.fbStatus === 'all' ? '' : st.fbStatus} feedback. Use the 💬 button on any sandbox page.</p>`);
  }

  function emailList() {
    q('[data-emails]').innerHTML = String(st.emails.length ? html`<div class="table-wrap"><table class="table"><tbody>${st.emails.map((m) => html`<tr>
        <td class="small">${fmtDate(m.created_at)}</td><td class="small">${m.to_email}</td><td><button class="link-btn" data-email="${m.id}">${m.subject}</button></td><td class="small muted">${m.status === 'sent' ? html`<span class="chip chip-open">📬 sent</span> ` : m.status === 'failed' ? html`<span class="chip chip-draft">failed</span> ` : ''}${m.kind || ''}${m.team ? ` · ${m.team}` : ''}</td></tr>`)}</tbody></table></div>`
      : html`<p class="muted">Nothing captured yet. Sign-ups, invites, receipts, reminders and winner emails show up here.</p>`);
  }

  async function loadStatus() {
    if (!root.isConnected) return;
    st.status = await api(statusUrl);
    pools();
    clearTimeout(st.timer);
    // Poll faster while a simulated game is running so scores tick visibly; stop once this view is gone.
    const running = st.status.contests.some((c) => c.games.some((g) => g.running));
    st.timer = setTimeout(() => { if (root.isConnected && !document.hidden) loadStatus().catch(() => {}); }, running ? 2000 : 15000);
  }
  async function loadRealMail() {
    if (!isAdmin) return;
    const m = await api('/sandbox/mail');
    const on = m.users.filter((u) => u.on);
    q('[data-realmail]').innerHTML = String(html`<details class="po-step" ${on.length ? '' : 'open'}><summary>📬 Real email delivery — ${on.length ? `on for ${on.map((u) => u.email).join(', ')}` : 'off for everyone'}</summary>
      <p class="small muted">Mail to an opted-in account is really sent via Amazon SES; everything else is captured below. Plus-addresses count as the same inbox, so enter pools as <b>you+winner@…</b>, <b>you+buyer2@…</b> to play several people.</p>
      ${m.sesEnabled ? html`<p class="small">Sending from <b>${m.from}</b>.</p>` : html`<p class="notice warn small">Amazon SES isn't set up in the sandbox yet — add it under <a href="${boot.apex}platform#settings">Platform → Settings</a>.</p>`}
      <div class="stack" style="--gap:.3rem">${m.users.map((u) => html`<label class="check"><input type="checkbox" data-realmail-user="${u.id}" ${u.on ? 'checked' : ''}> <span>${u.email}${u.id === me.user.id ? ' (you)' : ''}</span></label>`)}</div>
    </details>`);
  }
  const loadFeedback = async () => { if (!isAdmin) return; st.feedback = (await api(`/sandbox/feedback?status=${st.fbStatus}`)).feedback; feedbackList(); };
  const loadEmails = async () => { st.emails = (await api(`/sandbox/emails${isAdmin ? '' : `?tenant=${encodeURIComponent(tenant)}`}`)).emails; emailList(); };
  const refreshFrom = (status) => { st.status = status; if (tenant) loadStatus().catch(() => {}); else { pools(); loadStatus().catch(() => {}); } };

  pools();
  await Promise.all([loadStatus(), loadFeedback(), loadEmails(), loadRealMail()]).catch((err) => toast(err.message, 'err'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && root.isConnected) loadStatus().catch(() => {}); });
  if (location.hash === '#feedback') q('#feedback')?.scrollIntoView();

  on(root, 'change', '.sbx-len', (_e, el) => { st.length = Number(el.value); });
  on(root, 'click', '[data-act]', async (_e, b) => {
    const action = b.dataset.act;
    if (action === 'clear' && !(await confirmDialog({ title: 'Clear entries?', message: 'Removes every entry, result and drawn number from this pool.', confirmText: 'Clear', danger: true }))) return;
    const body = { action, gameId: b.dataset.g ? Number(b.dataset.g) : undefined, pct: b.dataset.pct ? Number(b.dataset.pct) : undefined, side: b.dataset.side, points: b.dataset.pts ? Number(b.dataset.pts) : undefined };
    if (b.dataset.lenFrom) body.durationMin = Number(q(`[name="len-${b.dataset.lenFrom}"]`)?.value || st.length);
    b.classList.add('is-busy');
    try { refreshFrom(await api(`/sandbox/contests/${b.dataset.c}`, { method: 'POST', body })); } catch (err) { toast(err.message, 'err'); b.classList.remove('is-busy'); }
    if (['sellout', 'fill', 'mark-paid'].includes(action)) loadEmails().catch(() => {});
  });
  on(root, 'submit', '[data-scenario]', async (e, f) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    const btn = f.querySelector('[type=submit]');
    btn.classList.add('is-busy');
    try {
      refreshFrom(await api('/sandbox/scenario', { method: 'POST', body: {
        kind: d.kind, games: Number(d.games), fillPct: Number(d.fillPct), paidPct: Number(d.paidPct), digits: Boolean(d.digits), tenant: tenant || d.tenant || undefined,
        durationMin: d.start ? Number(d.start) : undefined,
      } }));
      toast('Pool created', 'ok');
    } catch (err) { toast(err.message, 'err'); }
    btn.classList.remove('is-busy');
  });
  on(root, 'click', '[data-seed]', async (_e, b) => {
    b.classList.add('is-busy');
    try { refreshFrom(await api('/sandbox/seed', { method: 'POST', body: { tenant: tenant || undefined } })); toast('Sample pools added', 'ok'); } catch (err) { toast(err.message, 'err'); }
    b.classList.remove('is-busy');
  });
  on(root, 'click', '[data-reset]', async () => {
    const ok = await confirmDialog({ title: 'Reset the sandbox?', message: 'Deletes every sandbox team, pool, entry, captured email and log, then recreates the Sandbox Sharks sample site. Sandbox accounts and feedback are kept. Production is never touched.', confirmText: 'Reset sandbox', danger: true, requireCheck: 'I understand all sandbox test data will be wiped' });
    if (!ok) return;
    try {
      await api('/sandbox/reset', { method: 'POST', body: { confirm: true } });
      toast('Sandbox reset', 'ok');
      // This team may no longer exist; the sample site always does.
      location.assign(tenant && tenant !== 'sharks' ? `${boot.apex}sandbox` : location.href);
    } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'change', '[data-fb-filter]', (_e, el) => {
    st.fbStatus = el.value;
    q('[data-fb-md]').href = `/api/sandbox/feedback.md?status=${st.fbStatus}`;
    loadFeedback().catch((err) => toast(err.message, 'err'));
  });
  on(root, 'change', '[data-fb-status]', async (_e, el) => {
    try { await api(`/sandbox/feedback/${el.dataset.fbStatus}`, { method: 'PATCH', body: { status: el.value } }); toast('Updated', 'ok'); } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'change', '[data-fb-note]', async (_e, el) => {
    try { await api(`/sandbox/feedback/${el.dataset.fbNote}`, { method: 'PATCH', body: { note: el.value } }); toast('Note saved', 'ok'); } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'change', '[data-realmail-user]', async (_e, el) => {
    try {
      await api(`/sandbox/mail/${el.dataset.realmailUser}`, { method: 'PATCH', body: { on: el.checked } });
      toast(el.checked ? 'Real email on for that inbox' : 'Real email off — mail is captured again', 'ok');
      await loadRealMail();
    } catch (err) { toast(err.message, 'err'); el.checked = !el.checked; }
  });
  on(root, 'click', '[data-emails-refresh]', () => loadEmails().catch((err) => toast(err.message, 'err')));
  on(root, 'click', '[data-email]', async (_e, b) => {
    try {
      const { email: m } = await api(`/sandbox/emails/${b.dataset.email}`);
      // Only links into this sandbox are clickable (verify, invite, reset, pool pages).
      const links = [...new Set(m.body_text.match(/https?:\/\/[^\s<>"']+/g) || [])].filter(inSandbox);
      sheet({ title: m.subject, wide: true, body: html`<p class="small muted">To ${m.to_email} · ${fmtDate(m.created_at)}${m.reply_to ? ` · reply-to ${m.reply_to}` : ''}</p>
        ${links.length ? html`<div class="row" style="gap:.4rem;margin-bottom:.75rem">${links.map((u) => html`<a class="btn btn-xs" href="${u}" target="_blank" rel="noopener">${(new URL(u).host + new URL(u).pathname).slice(0, 50)} ↗</a>`)}</div>` : ''}
        <pre class="mail-body">${m.body_text}</pre>` });
    } catch (err) { toast(err.message, 'err'); }
  });
}
