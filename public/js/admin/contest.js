// Admin: single pool management (board, entries, game & scoring, settings, payouts, demo, share, activity).
import { $, api, html, money, on, sheet, toast, confirmDialog, fmtDate, teamBadge, gameStateLabel, statusChip, liveFeed, safeUrl, esc, axisLabels } from '../core.js';
import { T, ROOT, ctx, navigate, setView, view, payoutPreview } from './shared.js';
import { schedulePicker } from './wizard.js';

let feed = null;
const PERIOD_LABEL = { q1: '1st Quarter', q2: 'Halftime', q3: '3rd Quarter', final: 'Final' };

export async function contestPage(id) {
  feed?.close();
  const params = new URLSearchParams(location.search);
  const st = { tab: params.get('tab') || 'board', data: null, orders: null, filter: { q: '', status: '', method: '' }, adminSel: new Set(), audit: null };
  const API = `/admin/t/${T}/c/${id}`;
  const root = view();

  const load = async () => { st.data = await api(API); };
  const loadOrders = async () => { st.orders = await api(`${API}/orders`); };
  const loadPlayers = async () => { st.players = (await api(`/admin/t/${T}/players`)).players; };
  setView(html`<div class="page-loading"><div class="spinner"></div></div>`);
  await Promise.all([load(), loadOrders(), loadPlayers()]);

  const playerLabel = (o) => (o.player_name ? `${o.player_number ? `#${o.player_number} ` : ''}${o.player_name}` : '');
  function playerPicker(o) {
    const players = st.players || [];
    const cur = o?.player_id && players.some((p) => p.id === o.player_id) ? String(o.player_id) : '';
    const keep = o && !cur && o.player_name;
    return html`<label class="field"><span>Player</span><select name="playerId" data-admin-player>
        ${keep ? html`<option value="keep" selected>${playerLabel(o)} (current)</option>` : html`<option value="">— None —</option>`}
        ${players.map((p) => html`<option value="${p.id}" ${cur === String(p.id) ? 'selected' : ''}>${p.number ? `#${p.number} ` : ''}${p.first_name} ${p.last_name}</option>`)}
        <option value="other">Other (type a name)…</option></select></label>
      <label class="field hidden" data-admin-player-other><span>Player name</span><input name="playerName" maxlength="60"></label>`;
  }
  function wirePicker(form) {
    const sel = form.querySelector('[data-admin-player]');
    const other = form.querySelector('[data-admin-player-other]');
    sel?.addEventListener('change', () => other.classList.toggle('hidden', sel.value !== 'other'));
  }
  function readPicker(f) {
    const val = f.playerId.value;
    if (val === 'keep') return {};
    if (val === 'other') return { playerName: f.playerName.value };
    if (!val) return { playerName: '' };
    return { playerId: Number(val) };
  }

  const c = () => st.data.contest;
  const isSq = () => c().type === 'squares';

  const tabs = () => [
    ['board', isSq() ? 'Board' : 'Standings'], ['entries', `Entries (${c().stats.sold})`], ['game', isSq() ? 'Game & scores' : 'Games & scores'],
    ['settings', 'Settings'], ['payouts', 'Winners & payouts'], ['demo', c().isDemo ? '🧪 Simulator' : 'Demo'], ['share', 'Share & print'], ['audit', '✓ Score audit'], ['activity', 'Activity'],
  ];

  function head() {
    const k = c();
    const statusBtns = {
      draft: html`<button class="btn btn-primary" data-status="open">🚀 Open pool</button>`,
      open: html`<button class="btn btn-dark" data-status="closed">🔒 Lock entries</button>`,
      closed: html`<button class="btn" data-status="open">Reopen entries</button><button class="btn btn-dark" data-status="final">Mark final</button>`,
      final: html`<button class="btn" data-status="closed">Reopen results</button>`,
      archived: html`<button class="btn" data-status="closed">Unarchive</button>`,
    }[k.status];
    return html`<a class="back-link" href="${ROOT}" data-link>← Pools</a>
      <div class="page-head"><div style="min-width:0"><div class="row" style="gap:.4rem;margin-bottom:.35rem">${statusChip(k.status, k.isDemo)}<span class="chip">${isSq() ? `Squares ${k.settings.grid}×${k.settings.grid}` : k.settings.scoring === 'confidence' ? "Confidence pick'em" : "Pick'em"}</span></div>
        <h1>${k.title}</h1><a class="small muted" href="${k.url}" target="_blank" rel="noopener">${k.url.replace(/^https?:\/\//, '')} ↗</a></div>
        <div class="actions"><a class="btn" href="${k.url}" target="_blank" rel="noopener">View page ↗</a>${statusBtns}</div></div>
      <div class="kpis">
        <div class="kpi"><span>${isSq() ? 'Squares sold' : 'Entries'}</span><b>${k.stats.sold}${k.stats.total ? html`<small> / ${k.stats.total}</small>` : ''}</b><small>${k.stats.paid} paid · ${k.stats.unpaid} unpaid</small></div>
        <div class="kpi"><span>Collected</span><b style="color:var(--ok)">${money(k.stats.collectedCents)}</b><small>marked paid</small></div>
        <div class="kpi"><span>Outstanding</span><b style="color:var(--warn)">${money(k.stats.outstandingCents)}</b><small>awaiting payment</small></div>
        <div class="kpi"><span>Prize pool</span><b>${money(st.data.board.pot?.prizePool || 0)}</b><small>${(() => {
          const pot = st.data.board.pot || {};
          if (!isSq() || pot.teamFull == null) return `team keeps ${money(pot.raised || 0)}`;
          const soldOut = pot.gross >= pot.full;
          return soldOut ? `team keeps ${money(pot.teamFull)}` : `team keeps ${money(pot.teamFull)} if sold out · ${money(pot.gross)} in so far`;
        })()}</small></div>
      </div>
      <nav class="tabs" role="tablist">${tabs().map(([key, label]) => html`<button role="tab" data-tab="${key}" aria-selected="${st.tab === key}">${label}</button>`)}</nav>`;
  }

  function render() {
    const body = { board: boardTab, entries: entriesTab, game: gameTab, settings: settingsTab, payouts: payoutsTab, demo: demoTab, share: shareTab, audit: auditTab, activity: activityTab }[st.tab] || boardTab;
    setViewKeepScroll(html`${head()}<div id="tab-body">${body()}</div>`);
    if (st.tab === 'settings') updatePayoutPreview();
    if (st.tab === 'settings' && !st.members) api(`/admin/t/${T}/members`).then((r) => { st.members = r; if (st.tab === 'settings') rerenderNotify(); }).catch(() => {});
    if (st.tab === 'audit' && !st.scoring) loadScoring();
    if (st.tab === 'activity' && !st.audit) api(`${API}/audit`).then((r) => { st.audit = r.log; if (st.tab === 'activity') render(); });
  }
  function setViewKeepScroll(h) { const y = window.scrollY; root.innerHTML = String(h); window.scrollTo(0, y); }

  // ---------------- Board ----------------
  function checklist() {
    const k = c();
    const s = k.settings;
    const g = st.data.games;
    const items = [
      [s.price_cents > 0, 'Set the price'],
      [!s.payment.methods.includes('venmo') || Boolean(s.payment.venmo_handle), 'Add your Venmo handle (QR code is generated automatically)'],
      [s.payment.methods.includes('cash') ? Boolean(s.payment.cash_instructions) : true, 'Write cash instructions'],
      [g.length && g.every((x) => x.provider !== 'manual' || x.startTime), g[0]?.provider === 'manual' ? 'Link the live game when it is scheduled (or score manually)' : 'Choose the game'],
    ];
    if (isSq()) items.push([Boolean(s.digits?.published_at), 'Draw the numbers after entries close']);
    if (items.every(([ok]) => ok) || k.status === 'final') return '';
    return html`<div class="card" style="margin-bottom:1rem"><h3 class="card-title">Setup checklist</h3><ul class="checklist">${items.map(([ok, l]) => html`<li class="${ok ? 'done' : ''}">${l}</li>`)}</ul></div>`;
  }

  function digitsCard() {
    const d = c().settings.digits;
    if (d?.published_at && st.data.board.digitsByGame) {
      const gs = st.data.board.games || [];
      return html`<div class="card" style="margin-bottom:1rem"><h3 class="card-title">🎲 Numbers drawn — new numbers for each game</h3>
        <p class="small muted">Published ${fmtDate(d.published_at)} — locked. Squares stay put; only the axis numbers change per game.</p>
        <label class="game-picker"><span>Board shows</span><span class="gp-select"><select data-admin-numgame>${gs.map((g, k) => html`<option value="${k}" ${k === numGameIdx() ? 'selected' : ''}>Game ${k + 1} · ${g.away.abbr} @ ${g.home.abbr}</option>`)}</select></span></label>
        ${st.data.board.digitsByGame.map((x, k) => html`<div class="small" style="margin-top:.3rem"><b>G${k + 1}</b> ${axisLabels(st.data.board.contest, gs[k]).topAbbr}: <span class="mono">${x.top.map((t) => t.join('·')).join(' ')}</span> · ${axisLabels(st.data.board.contest, gs[k]).leftAbbr}: <span class="mono">${x.left.map((t) => t.join('·')).join(' ')}</span></div>`)}</div>`;
    }
    if (d?.published_at) {
      return html`<div class="card" style="margin-bottom:1rem"><h3 class="card-title">🎲 Numbers drawn</h3>
        <p class="small muted">Published ${fmtDate(d.published_at)} — locked.</p>
        <div class="small"><b>${axisLabels(st.data.board.contest, st.data.board.game).top}:</b> <span class="mono">${d.top.join(' ')}</span></div>
        <div class="small"><b>${axisLabels(st.data.board.contest, st.data.board.game).left}:</b> <span class="mono">${d.left.join(' ')}</span></div></div>`;
    }
    return html`<div class="card" style="margin-bottom:1rem"><div class="row between"><div><h3 class="card-title" style="margin:0">🎲 Numbers not drawn yet</h3>
      <p class="small muted" style="margin:.25rem 0 0">Numbers are drawn automatically at the entry deadline${c().settings.deadline ? ` (${fmtDate(c().settings.deadline)})` : ''} — or lock entries and draw them yourself. Each axis gets a secure random 0–9 shuffle that can't be changed.${st.data.games.length > 1 ? (c().settings.digits_mode === 'per_game' ? ' Each game gets its own numbers.' : ' The same numbers are used for every game.') : ''}</p></div>
      <button class="btn btn-primary" data-action="digits">Draw numbers</button></div></div>`;
  }

  function numGameIdx() {
    const b = st.data.board;
    if (st.numGame != null) return st.numGame;
    const gs = b.games || [];
    const live = gs.findIndex((g) => g.state === 'in' || g.state === 'half');
    if (live >= 0) return live;
    const next = gs.findIndex((g) => g.state === 'pre');
    return next >= 0 ? next : 0;
  }

  function adminGrid() {
    const b = st.data.board;
    const n = c().settings.grid;
    const d = b.digitsByGame ? b.digitsByGame[numGameIdx()] : b.digits;
    const L = axisLabels(b.contest, b.games?.[numGameIdx()] || b.game);
    const cells = [html`<div class="top-title" style="grid-row:1;grid-column:3 / span ${n}">${L.top}</div>`,
      html`<div class="left-title" style="grid-column:1;grid-row:3 / span ${n}">${L.left}</div>`];
    for (let j = 0; j < n; j++) cells.push(html`<div class="digit ${d ? '' : 'hidden-digit'}" style="grid-row:2;grid-column:${j + 3}">${d ? d.top[j].join('·') : '?'}</div>`);
    for (let r = 0; r < n; r++) {
      cells.push(html`<div class="digit ${d ? '' : 'hidden-digit'}" style="grid-row:${r + 3};grid-column:2">${d ? d.left[r].join('·') : '?'}</div>`);
      for (let j = 0; j < n; j++) {
        const sq = b.squares[r * n + j];
        const sel = st.adminSel.has(sq.i);
        const cls = sel ? 'selected' : { a: 'available', u: 'reserved-unpaid', p: 'reserved-paid' }[sq.s];
        cells.push(html`<button type="button" class="square ${cls} ${sq.w ? 'winner' : ''}" style="grid-row:${r + 3};grid-column:${j + 3}" data-sq="${sq.i}">
          ${sq.s === 'a' ? html`<span class="num">${sq.i + 1}</span>` : html`<span class="corner-num">${sq.i + 1}</span><span class="sq-body"><span class="nm">${sq.n}</span>${c().settings.show_player && sq.p ? html`<span class="pl">${sq.p}</span>` : ''}<span class="st">${sq.s === 'p' ? 'Paid' : 'Unpaid'}</span></span>`}
          ${sq.w ? html`<span class="wtag">${sq.w.join(' · ')}</span>` : ''}</button>`);
      }
    }
    return html`<div class="board-scroller admin-board"><div class="board n${n}" style="--n:${n}">${cells}</div></div>`;
  }

  function boardTab() {
    if (!isSq()) return html`${checklist()}${standings()}`;
    return html`${checklist()}${digitsCard()}
      <div class="row between" style="margin-bottom:.5rem"><p class="small muted" style="margin:0">Tap a reserved square to manage it. Tap gray squares to add a reservation for someone (cash at practice, etc.).</p>
        <a class="btn btn-sm" href="${c().url}/print" target="_blank" rel="noopener">🖨 Print board</a></div>
      ${adminGrid()}
      ${st.adminSel.size ? html`<div class="checkout-bar show" style="position:sticky;bottom:calc(64px + var(--safe-b));margin-top:.75rem;border-radius:14px"><div class="sum"><b>${st.adminSel.size} square${st.adminSel.size > 1 ? 's' : ''} selected</b><small>${[...st.adminSel].map((i) => `#${i + 1}`).join(', ')}</small></div>
        <button class="btn btn-ghost btn-sm" data-action="clear-admin-sel">Clear</button><button class="btn btn-primary" data-action="manual">Add for someone →</button></div>` : ''}`;
  }

  function standings() {
    const b = st.data.board;
    if (!b.entries?.length) return html`<div class="empty card"><div class="big">📝</div><p>No entries yet.</p></div>`;
    return html`<div class="table-wrap"><table class="table"><thead><tr><th>#</th><th>Entry</th><th>Picks</th><th style="text-align:right">Pts</th></tr></thead><tbody>
      ${b.entries.map((e) => html`<tr><td>${e.rank}</td><td><b>${e.entryName}</b><div class="small muted">${e.name} · <span class="mono">${e.reference}</span></div>${e.payout ? html`<span class="chip chip-final">🏆 ${money(e.payout)}</span>` : ''}</td>
        <td><div class="pick-dots">${b.games.map((g) => { const p = e.picks?.[g.id]; if (!p) return ''; const cls = g.winner ? (g.winner === p.pick ? 'w' : g.winner === 'tie' ? '' : 'l') : ''; return html`<span class="pick-dot ${cls}">${g[p.pick].abbr}${p.confidence ? `·${p.confidence}` : ''}</span>`; })}${e.tiebreaker != null ? html`<span class="pick-dot">TB ${e.tiebreaker}</span>` : ''}</div></td>
        <td style="text-align:right;font-family:var(--font-head);font-size:1.2rem">${e.score}</td></tr>`)}</tbody></table></div>`;
  }

  // ---------------- Entries ----------------
  const methodName = (m) => (m === 'other' ? c().settings.payment.other_label || 'Other' : m[0].toUpperCase() + m.slice(1));
  function filteredOrders() {
    const f = st.filter;
    const q = f.q.toLowerCase();
    return st.orders.orders.filter((o) => {
      const paid = o.items.filter((i) => i.payment_status === 'paid').length;
      const status = paid === o.items.length ? 'paid' : paid ? 'partial' : 'unpaid';
      if (f.status && f.status !== status) return false;
      if (f.method && o.payment_method !== f.method) return false;
      if (q && ![o.full_name, o.phone, o.email, o.player_name, o.player_number, o.reference, ...o.items.map((i) => (i.square_idx != null ? `#${i.square_idx + 1}` : i.entry_name))].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function summaries() {
    const by = (keyFn) => {
      const m = new Map();
      for (const o of st.orders.orders) {
        const k = keyFn(o) || '—';
        const r = m.get(k) || { count: 0, collected: 0, outstanding: 0 };
        for (const i of o.items) { r.count++; if (i.payment_status === 'paid') r.collected += i.amount_cents; else r.outstanding += i.amount_cents; }
        m.set(k, r);
      }
      return [...m.entries()].sort((a, b) => b[1].collected + b[1].outstanding - (a[1].collected + a[1].outstanding));
    };
    const tbl = (title, rows) => html`<div class="card"><h3 class="card-title">${title}</h3><table class="table"><thead><tr><th></th><th>#</th><th>Collected</th><th>Outstanding</th></tr></thead><tbody>
      ${rows.map(([k, r]) => html`<tr><td><b>${k}</b></td><td>${r.count}</td><td style="color:var(--ok)">${money(r.collected)}</td><td style="color:var(--warn)">${money(r.outstanding)}</td></tr>`)}</tbody></table></div>`;
    return html`<div class="grid-2" style="margin-top:1rem;align-items:start;gap:1rem">${tbl('By player', by((o) => playerLabel(o)))}${tbl('By payment method', by((o) => methodName(o.payment_method)))}</div>`;
  }

  function entriesTab() {
    const list = filteredOrders();
    const f = st.filter;
    return html`<div class="filters">
        <input class="input" type="search" placeholder="Search name, phone, player, ref, #square" value="${f.q}" data-filter="q">
        <select class="input" data-filter="status"><option value="">All statuses</option>${['unpaid', 'partial', 'paid'].map((s) => html`<option value="${s}" ${f.status === s ? 'selected' : ''}>${s}</option>`)}</select>
        <select class="input" data-filter="method"><option value="">All methods</option>${c().settings.payment.methods.map((m) => html`<option value="${m}" ${f.method === m ? 'selected' : ''}>${methodName(m)}</option>`)}</select>
        <a class="btn btn-sm" href="/api${API}/export.csv" download>⬇ CSV</a>
        <a class="btn btn-sm btn-ghost" href="/api${API}/export.csv?history=1" download>⬇ Full history</a>
      </div>
      ${list.length ? html`<div class="table-wrap"><table class="table cards"><thead><tr><th>Who</th><th>${isSq() ? 'Squares' : 'Entry'}</th><th>Amount</th><th>Status</th><th></th></tr></thead><tbody>
        ${list.map((o) => {
          const paid = o.items.filter((i) => i.payment_status === 'paid').length;
          const allPaid = paid === o.items.length;
          return html`<tr>
            <td data-label="Who"><b>${o.full_name}</b> ${o.source !== 'public' ? html`<span class="chip">${o.source}</span>` : ''}<div class="small">${o.phone}${o.email ? html` · ${o.email}` : ''}</div>
              <div class="small muted">${o.player_name ? html`Player: <b>${playerLabel(o)}</b> · ` : ''}<span class="mono">${o.reference}</span> · ${fmtDate(o.created_at)}</div>${o.notes ? html`<div class="small" style="color:var(--ink-2)">📝 ${o.notes}</div>` : ''}</td>
            <td data-label="${isSq() ? 'Squares' : 'Entry'}">${isSq() ? html`<div class="sqs row" style="gap:.25rem">${o.items.map((i) => html`<button class="mini-sq-tag ${i.payment_status === 'paid' ? 'paid' : ''}" style="cursor:pointer" data-item-pay="${i.id}" data-to="${i.payment_status === 'paid' ? 'unpaid' : 'paid'}" title="Toggle paid">#${i.square_idx + 1}</button>`)}</div>`
              : o.items.map((i) => html`<div>${i.entry_name}${i.tiebreaker != null ? html` <span class="muted small">TB ${i.tiebreaker}</span>` : ''}</div>`)}</td>
            <td data-label="Amount"><b>${money(o.items.reduce((a, i) => a + i.amount_cents, 0))}</b><div class="small muted">${methodName(o.payment_method)}</div></td>
            <td data-label="Status"><span class="pay-badge ${allPaid ? 'paid' : 'unpaid'}">${allPaid ? 'Paid' : paid ? `${paid}/${o.items.length} paid` : 'Unpaid'}</span></td>
            <td class="actions-cell">${allPaid ? html`<button class="btn btn-xs" data-order-pay="${o.id}" data-to="unpaid">Mark unpaid</button>` : html`<button class="btn btn-xs btn-success" data-order-pay="${o.id}" data-to="paid">✓ Mark paid</button>`}
              <button class="btn btn-xs" data-edit="${o.id}">Edit</button><button class="btn btn-xs btn-danger" data-release="${o.id}">Release</button></td>
          </tr>`;
        })}</tbody></table></div>` : html`<div class="empty card"><p>${st.orders.orders.length ? 'No entries match your filters.' : 'No entries yet.'}</p></div>`}
      ${st.orders.orders.length ? summaries() : ''}`;
  }

  // ---------------- Game ----------------
  function gameCard(g) {
    const n = Math.max(4, g.homeLines.length, g.awayLines.length);
    const provider = g.autolink ? html`<span class="chip chip-closed">⏳ Auto-links when the matchup is set</span>` : { espn: html`<span class="chip chip-open">● Live feed</span>`, manual: html`<span class="chip chip-draft">Manual scoring</span>`, sim: html`<span class="chip chip-demo">Simulated</span>` }[g.provider];
    return html`<div class="card"><div class="row between"><div class="row" style="gap:.4rem">${provider}<b>${g.name || `${g.away.name} @ ${g.home.name}`}</b></div><span class="small muted">${gameStateLabel(g)}</span></div>
      <div class="row" style="margin:.75rem 0;gap:.75rem;font-weight:700">${teamBadge(g.away)} ${g.away.name} <span style="font-family:var(--font-head);font-size:1.6rem">${g.awayScore}</span>
        <span class="muted">@</span><span style="font-family:var(--font-head);font-size:1.6rem">${g.homeScore}</span> ${g.home.name} ${teamBadge(g.home)}</div>
      ${g.startTime ? html`<p class="small muted">Kickoff ${fmtDate(g.startTime)}${g.venue ? ` · ${g.venue}` : ''}${g.broadcast ? ` · ${g.broadcast}` : ''}</p>` : ''}
      ${g.provider === 'espn' ? html`<p class="small muted">Scores update automatically every ~20s while live (free ESPN feed). Last sync: ${g.lastSyncedAt ? fmtDate(g.lastSyncedAt, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : 'never'}.</p>
        <div class="row"><button class="btn btn-sm" data-action="refresh">↻ Refresh now</button><button class="btn btn-sm btn-ghost" data-manual="${g.id}">Switch to manual scoring</button></div>` : ''}
      ${g.provider === 'manual' ? html`<form class="score-form" data-score="${g.id}" novalidate style="margin-top:.75rem">
          <div class="score-entry"><span></span>${['Q1', 'Q2', 'Q3', 'Q4', 'OT'].map((q) => html`<span class="h">${q}</span>`)}<span class="h">Total</span>
            ${[['away', g.away, g.awayLines, g.awayScore], ['home', g.home, g.homeLines, g.homeScore]].map(([side, t, l, tot]) => html`<b>${t.abbr || t.name}</b>${[0, 1, 2, 3, 4].map((i) => html`<input class="input" name="${side}${i}" inputmode="numeric" value="${l[i] ?? ''}" aria-label="${t.name} ${i < 4 ? `Q${i + 1}` : 'OT'}">`)}<b class="center">${tot}</b>`)}
          </div>
          <div class="row" style="margin-top:.6rem"><label class="field" style="margin:0;flex:1"><span>Game status</span><select name="state">${[['pre', 'Not started'], ['in', 'In progress'], ['half', 'Halftime'], ['post', 'Final']].map(([v, l]) => html`<option value="${v}" ${g.state === v ? 'selected' : ''}>${l}</option>`)}</select></label>
            <label class="field" style="margin:0;width:110px"><span>Quarter</span><select name="period">${[0, 1, 2, 3, 4, 5].map((p) => html`<option value="${p}" ${g.period === p ? 'selected' : ''}>${p ? (p > 4 ? 'OT' : `Q${p}`) : '—'}</option>`)}</select></label>
            <button class="btn btn-primary" type="submit" style="align-self:flex-end">Save score</button></div>
          <p class="small muted" style="margin-top:.5rem">Winners for each quarter are calculated from the cumulative score at the end of that quarter.</p>
        </form>` : ''}
      ${g.provider === 'sim' ? html`<p class="small">Control this game from the <a href="#" data-tab="demo">Simulator</a> tab.</p>` : ''}
    </div>`;
  }

  function gameTab() {
    const games = st.data.games;
    const canChange = c().status !== 'final' && !(c().type === 'pickem' && c().stats.sold);
    return html`${isSq() && !c().isDemo ? html`<div class="notice info small" style="margin-bottom:1rem">Board axes: <b>${c().settings.top_label}</b> (top) = ${c().settings.top_side} team · <b>${c().settings.left_label}</b> (side) = ${c().settings.top_side === 'away' ? 'home' : 'away'} team. Change in Settings if needed.</div>` : ''}
      <div class="stack">${games.map(gameCard)}</div>
      ${canChange && !c().isDemo ? html`<div class="card" style="margin-top:1rem"><h3 class="card-title">${isSq() ? 'Link to a live game' : 'Change games'}</h3>
        <p class="small muted">${isSq() ? 'Once the matchup is set (e.g. after the conference championships), pick it here and live scoring takes over. Reservations and numbers are kept.' : 'You can change the slate until the first entry is submitted.'}</p>
        <button class="btn btn-dark" data-action="link-game">${isSq() ? 'Choose live game…' : 'Pick games…'}</button></div>` : ''}`;
  }

  // ---------------- Settings ----------------
  /** Entry alerts: a checkbox for me plus checkboxes for the team's other admins. */
  function notifyField(s) {
    const m = st.members;
    if (!m) return html`<div class="field" id="notify-field"><span class="label">New entry emails</span><p class="small muted">Loading team admins…</p></div>`;
    const me = m.members.find((x) => x.id === m.me);
    const legacy = (s.notify_admin_email || '').toLowerCase();
    const on = (u) => (s.notify_user_ids || []).includes(u.id) || (legacy && u.email.toLowerCase() === legacy);
    const others = m.members.filter((x) => x.id !== m.me);
    return html`<div class="field" id="notify-field"><span class="label">New entry emails</span>
      ${me ? html`<label class="check"><input type="checkbox" data-notify value="${me.id}" ${on(me) ? 'checked' : ''}> Email me when someone enters <span class="muted small">(${me.email})</span></label>` : ''}
      ${others.length ? html`<div class="small muted" style="margin:.5rem 0 .25rem">Also notify:</div>
        <div class="notify-list">${others.map((u) => html`<label class="notify-chip"><input type="checkbox" data-notify value="${u.id}" ${on(u) ? 'checked' : ''}><span><b>${u.name}</b><small>${u.email} · ${u.role}</small></span></label>`)}</div>`
        : html`<p class="hint" style="margin-top:.35rem">Add more admins on the <a href="${ROOT}/team" data-link>Team</a> page to notify them too.</p>`}
    </div>`;
  }
  function rerenderNotify() {
    const el = document.getElementById('notify-field');
    if (el) el.outerHTML = String(notifyField(c().settings));
  }

  function settingsTab() {
    const k = c();
    const s = k.settings;
    const p = s.payment;
    const qr = safeUrl(p.venmo_qr);
    const firstKick = st.data.games.map((g) => g.startTime).filter(Boolean).sort()[0];
    const dlIso = s.deadline || (firstKick ? new Date(new Date(firstKick).getTime() - 3600e3).toISOString() : '');
    const dl = dlIso ? new Date(new Date(dlIso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    return html`<form id="settings-form" class="stack" novalidate>
      <div class="card"><h3 class="card-title">Basics</h3>
        <div class="grid-2"><label class="field"><span>Pool name</span><input name="title" value="${k.title}" required maxlength="80"></label>
          <label class="field"><span>Pool URL</span><div class="input-prefix"><b>/</b><input name="slug" value="${k.slug}" required maxlength="40"></div><span class="hint">Changing this breaks links you've already shared.</span></label></div>
        <label class="field"><span>Subtitle</span><input name="subtitle" value="${s.subtitle}" maxlength="120"></label>
        <label class="field"><span>Description</span><textarea name="description" maxlength="4000" placeholder="Tell families what the fundraiser supports.">${s.description}</textarea></label>
        <label class="field"><span>Rules</span><textarea name="rules" maxlength="6000" placeholder="Any extra rules or notes.">${s.rules}</textarea></label>
        <div class="grid-3"><label class="field"><span>Price</span><div class="input-prefix"><b>$</b><input name="price" type="number" step="0.01" min="0" value="${(s.price_cents / 100).toFixed(2)}"></div></label>
          <label class="field"><span>Entry deadline</span><input name="deadline" type="datetime-local" value="${dl}" ${k.isDemo ? '' : 'required'}><span class="hint">Entries lock${isSq() ? ' and the numbers are drawn (if you haven’t already)' : ''} at this time.${!s.deadline && dl ? ' Suggested: 1 hour before kickoff.' : ''}</span></label>
</div>
        ${notifyField(s)}
        <label class="check"><input type="checkbox" name="show_names" ${s.show_names ? 'checked' : ''}> Show first name + last initial on the public board (otherwise "Taken")</label>
        ${isSq() ? html`<label class="check"><input type="checkbox" name="show_player" ${s.show_player ? 'checked' : ''}> Show the supporting player on each square (e.g. "#12 Jake S.")</label>
        <label class="check"><input type="checkbox" name="show_paid" ${s.show_paid ? 'checked' : ''}> Show paid / unpaid status on the public board <span class="muted small">(off: everyone sees "Taken"; buyers still see their own status)</span></label>` : ''}
      </div>
      ${isSq() ? html`<div class="card"><h3 class="card-title">Board</h3>
        <div class="grid-3"><label class="field"><span>Grid</span><select name="grid"><option value="10" ${s.grid === 10 ? 'selected' : ''}>10×10 (100)</option><option value="5" ${s.grid === 5 ? 'selected' : ''}>5×5 (25)</option></select></label>
          <label class="field"><span>Max squares per checkout</span><input name="max_per_order" type="number" min="1" max="100" value="${s.max_per_order}"></label>
          <label class="field"><span>Top axis team</span><select name="top_side"><option value="away" ${s.top_side === 'away' ? 'selected' : ''}>Away</option><option value="home" ${s.top_side === 'home' ? 'selected' : ''}>Home</option></select></label></div>
        <div class="grid-2"><label class="field"><span>Top axis label</span><input name="top_label" value="${s.top_label}" maxlength="32"></label>
          <label class="field"><span>Side axis label</span><input name="left_label" value="${s.left_label}" maxlength="32"></label></div>
        ${st.data.games.length > 1 ? html`<label class="field"><span>Numbers across games</span><select name="digits_mode" ${s.digits?.published_at ? 'disabled' : ''}>
          <option value="same" ${s.digits_mode !== 'per_game' ? 'selected' : ''}>Same numbers for every game</option>
          <option value="per_game" ${s.digits_mode === 'per_game' ? 'selected' : ''}>New numbers for each game (squares stay put)</option></select>
          <span class="hint">${s.digits?.published_at ? 'Locked — numbers are already drawn.' : 'Picked once, applies when you draw numbers.'}</span></label>` : ''}</div>
        <div class="card"><h3 class="card-title">Payouts</h3>
          <div class="grid-3"><label class="field"><span>Mode</span><select name="po_mode"><option value="percent" ${s.payouts.mode === 'percent' ? 'selected' : ''}>Percent of pool</option><option value="fixed" ${s.payouts.mode === 'fixed' ? 'selected' : ''}>Fixed dollar amounts</option></select></label>
            <label class="field"><span>Prize pool %</span><input name="po_pool" type="number" min="0" max="100" value="${s.payouts.pool_percent}" ${s.payouts.mode === 'fixed' ? 'disabled' : ''}></label>
            <label class="field"><span>Based on</span><select name="po_basis" ${s.payouts.mode === 'fixed' ? 'disabled' : ''}><option value="sold" ${s.payouts.basis === 'sold' ? 'selected' : ''}>Squares sold</option><option value="full" ${s.payouts.basis === 'full' ? 'selected' : ''}>Full board</option></select></label></div>
          <div class="grid-2">${['q1', 'q2', 'q3', 'final'].map((key) => html`<label class="field"><span>${PERIOD_LABEL[key]} <span data-unit>${s.payouts.mode === 'fixed' ? '($)' : '(%)'}</span></span><input name="po_${key}" type="number" min="0" step="${s.payouts.mode === 'fixed' ? '0.01' : '1'}" value="${s.payouts.mode === 'fixed' ? (s.payouts.periods[key] / 100).toFixed(2) : s.payouts.periods[key]}"></label>`)}</div>
          <label class="field"><span>Unsold winning square</span><select name="po_unsold"><option value="rollover" ${s.payouts.unsold === 'rollover' ? 'selected' : ''}>Roll prize to next quarter</option><option value="house" ${s.payouts.unsold === 'house' ? 'selected' : ''}>Prize goes to team</option></select></label>
          <div id="po-preview"></div></div>`
      : html`<div class="card"><h3 class="card-title">Scoring & payouts</h3>
          <div class="grid-3"><label class="field"><span>Scoring</span><select name="scoring"><option value="straight" ${s.scoring === 'straight' ? 'selected' : ''}>1 point per win</option><option value="confidence" ${s.scoring === 'confidence' ? 'selected' : ''}>Confidence points</option></select></label>
            <label class="field"><span>Prize pool %</span><input name="po_pool" type="number" min="0" max="100" value="${s.payouts.pool_percent}"></label>
            <label class="field"><span>Lock picks at (optional)</span><input name="lock_at" type="datetime-local" value="${s.lock_at ? new Date(new Date(s.lock_at).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}"></label></div>
          <div class="grid-3">${[0, 1, 2].map((i) => html`<label class="field"><span>${['1st', '2nd', '3rd'][i]} place %</span><input name="place${i}" type="number" min="0" max="100" value="${s.payouts.places[i] ?? 0}"></label>`)}</div>
          <label class="check"><input type="checkbox" name="tiebreaker" ${s.tiebreaker ? 'checked' : ''}> Tiebreaker (total points in last game)</label></div>`}
      <div class="card"><h3 class="card-title">Payments</h3>
        <div class="radio-cards" style="margin-bottom:1rem">${[['venmo', 'Venmo'], ['cash', 'Cash'], ['other', 'Other']].map(([key, l]) => html`<label class="radio-card"><input type="checkbox" name="m_${key}" ${p.methods.includes(key) ? 'checked' : ''}>${l}</label>`)}</div>
        <div class="grid-2" style="align-items:start">
          <div><label class="field"><span>Venmo handle</span><div class="input-prefix"><b>@</b><input name="venmo_handle" value="${p.venmo_handle}" maxlength="40"></div></label>
            <label class="field"><span>Last 4 of the Venmo phone number</span><input name="venmo_last4" value="${p.venmo_last4 || ''}" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" placeholder="1234" style="max-width:8rem"><span class="hint">Venmo sometimes asks payers to confirm this before sending. Shown on the payment screen.</span></label>
            <div class="field"><span class="label">Venmo QR code</span><div class="logo-drop">${qr ? html`<img src="${qr}" alt="Venmo QR">` : p.venmo_handle ? html`<img src="/api/t/${T}/c/${k.slug}/venmo-qr.svg" alt="Generated Venmo QR" style="background:#fff">` : html`<div class="qr-placeholder" style="width:96px;height:80px;display:grid;place-items:center;border-radius:8px">None</div>`}
              <div class="stack" style="flex:1"><input type="file" accept="image/png,image/jpeg,image/webp" data-upload="qr"><span class="hint">${qr ? 'Using your uploaded code.' : p.venmo_handle ? html`<b>Generated automatically</b> from @${p.venmo_handle}. Optional: upload your own Venmo code instead.` : 'Add your Venmo handle and a QR code is generated for you.'}</span></div></div></div></div>
          <div><label class="field"><span>Cash instructions</span><textarea name="cash_instructions" maxlength="1000">${p.cash_instructions}</textarea></label>
            <div class="grid-2"><label class="field"><span>Other method name</span><input name="other_label" value="${p.other_label}" maxlength="40"></label>
              <label class="field"><span>Other instructions</span><input name="other_instructions" value="${p.other_instructions}" maxlength="1000"></label></div></div></div></div>
      <div class="card"><h3 class="card-title">Entry form & privacy</h3>
        <label class="check"><input type="checkbox" name="c_phone" ${s.collect.phone ? 'checked' : ''}> Require phone number</label>
        <label class="check" style="margin:.5rem 0"><input type="checkbox" name="c_player" ${s.collect.player ? 'checked' : ''}> Ask which player they support</label>
        <div class="grid-2"><label class="field"><span>Player field label</span><input name="player_label" value="${s.collect.player_label}" maxlength="40"></label>
          <label class="field"><span>Email</span><select name="c_email">${[['optional', 'Optional'], ['required', 'Required'], ['off', "Don't ask"]].map(([v, l]) => html`<option value="${v}" ${s.collect.email === v ? 'selected' : ''}>${l}</option>`)}</select></label></div>
        <label class="field"><span>Privacy notice</span><textarea name="privacy_notice" maxlength="1500">${s.privacy_notice}</textarea></label></div>
      <p class="error-text" data-error role="alert"></p>
      <div class="row" style="position:sticky;bottom:calc(70px + var(--safe-b));z-index:5"><button class="btn btn-primary btn-lg" type="submit" style="box-shadow:var(--shadow-lg)">Save settings</button></div>
      <div class="card" style="border-color:#fecaca"><h3 class="card-title" style="color:var(--danger)">Danger zone</h3>
        <div class="row"><button type="button" class="btn btn-sm" data-status="archived">Archive pool</button><button type="button" class="btn btn-sm btn-danger" data-action="delete">Delete pool</button></div>
        <p class="small muted" style="margin-top:.5rem">Archived pools are hidden from the public. Pools with real entries can't be deleted — archive them instead.</p></div>
    </form>`;
  }

  function readSettings(f) {
    const e = f.elements;
    const local = (v) => (v ? new Date(v).toISOString() : null);
    const s = {
      subtitle: e.subtitle.value, description: e.description.value, rules: e.rules.value, price_cents: Math.round(Number(e.price.value || 0) * 100),
      deadline: local(e.deadline.value), show_names: e.show_names.checked, ...(e.show_paid ? { show_paid: e.show_paid.checked, show_player: e.show_player.checked } : {}), notify_admin_email: '', notify_user_ids: [...f.querySelectorAll('[data-notify]:checked')].map((x) => Number(x.value)),
      payment: { methods: ['venmo', 'cash', 'other'].filter((m) => e[`m_${m}`].checked), venmo_handle: e.venmo_handle.value, venmo_last4: e.venmo_last4.value.trim(), venmo_qr: c().settings.payment.venmo_qr, cash_instructions: e.cash_instructions.value, other_label: e.other_label.value, other_instructions: e.other_instructions.value },
      collect: { phone: e.c_phone.checked, player: e.c_player.checked, player_label: e.player_label.value, email: e.c_email.value },
      privacy_notice: e.privacy_notice.value,
    };
    if (isSq()) {
      const mode = e.po_mode.value;
      const val = (k) => (mode === 'fixed' ? Math.round(Number(e[`po_${k}`].value || 0) * 100) : Number(e[`po_${k}`].value || 0));
      Object.assign(s, { grid: Number(e.grid.value), max_per_order: Number(e.max_per_order.value), top_side: e.top_side.value, top_label: e.top_label.value, left_label: e.left_label.value,
        ...(e.digits_mode && !e.digits_mode.disabled ? { digits_mode: e.digits_mode.value } : {}),
        payouts: { mode, pool_percent: Number(e.po_pool.value), basis: e.po_basis.value, unsold: e.po_unsold.value, periods: { q1: val('q1'), q2: val('q2'), q3: val('q3'), final: val('final') } } });
    } else {
      const places = [0, 1, 2].map((i) => Number(e[`place${i}`].value || 0));
      while (places.length > 1 && places.at(-1) === 0) places.pop();
      Object.assign(s, { scoring: e.scoring.value, tiebreaker: e.tiebreaker.checked, lock_at: local(e.lock_at.value), payouts: { mode: 'percent', basis: 'sold', pool_percent: Number(e.po_pool.value), places } });
    }
    return { title: e.title.value, slug: e.slug.value.toLowerCase(), settings: s };
  }

  // ---------------- Payouts ----------------
  function updatePayoutPreview() {
    const f = root.querySelector('#settings-form');
    const box = root.querySelector('#po-preview');
    if (!f || !box || !isSq()) return;
    const mode = f.po_mode.value;
    const num = (k) => Number(f.elements[`po_${k}`].value || 0);
    const grid = Number(f.grid.value);
    box.innerHTML = String(payoutPreview({
      priceCents: Math.round(Number(f.price.value || 0) * 100), cells: grid * grid, sold: c().stats.sold,
      mode, poolPct: Number(f.po_pool.value || 0), basis: f.po_basis.value, games: Math.max(1, st.data.games.length),
      periods: Object.fromEntries(['q1', 'q2', 'q3', 'final'].map((k) => [k, mode === 'fixed' ? Math.round(num(k) * 100) : num(k)])),
    }));
  }

  function payoutsTab() {
    const b = st.data.board;
    const results = new Map(st.data.results.map((r) => [r.period_key, r]));
    if (isSq()) {
      return html`<div class="card"><h3 class="card-title">Winners</h3>
        <div class="table-wrap"><table class="table cards"><thead><tr><th>Period</th><th>Score</th><th>Winner</th><th>Prize</th><th>Paid out</th></tr></thead><tbody>
        ${b.periods.map((p) => {
          const r = results.get(p.key);
          return html`<tr><td data-label="Period"><b>${p.label}</b></td>
            <td data-label="Score">${p.complete && p.top != null ? html`${axisLabels(b.contest, b.games?.[p.gameIndex || 0] || b.game).topAbbr}: ${p.top} · ${axisLabels(b.contest, b.games?.[p.gameIndex || 0] || b.game).leftAbbr}: ${p.left}${p.square != null ? html` → <b>#${p.square + 1}</b>` : ''}` : html`<span class="muted">${p.complete && p.pending ? 'Draw numbers first' : 'Not yet'}</span>`}</td>
            <td data-label="Winner">${p.winner ? html`🏆 <b>${p.winner.name}</b> ${p.winner.paid ? '' : html`<span class="pay-badge unpaid">square unpaid</span>`}` : p.rolled ? 'Unsold — rolled over' : p.house ? 'Unsold — to team' : '—'}</td>
            <td data-label="Prize"><b>${money(p.amount)}</b></td>
            <td data-label="Paid out">${r && p.winner ? html`<label class="check"><input type="checkbox" data-paidout="${p.key}" ${r.paid_out_at ? 'checked' : ''}> ${r.paid_out_at ? fmtDate(r.paid_out_at, { dateStyle: 'short' }) : 'Prize paid out'}</label>` : ''}</td></tr>`;
        })}</tbody></table></div>
        <p class="small muted" style="margin-top:.75rem">Winners are determined automatically as each quarter ends. Look up winner contact details in Entries.</p></div>`;
    }
    return html`<div class="card"><h3 class="card-title">Payouts</h3>
      ${st.data.results.length ? html`<table class="table"><tbody>${st.data.results.map((r) => html`<tr><td><b>${r.label}</b></td><td>${r.winner_name}</td><td><b>${money(r.amount_cents)}</b></td>
        <td><label class="check"><input type="checkbox" data-paidout="${r.period_key}" ${r.paid_out_at ? 'checked' : ''}> Paid out</label></td></tr>`)}</tbody></table>`
        : html`<p class="muted">Payouts are calculated automatically when all games are final. Current projection: ${b.pot.placeAmounts.map((a, i) => `${['1st', '2nd', '3rd', '4th', '5th'][i]} ${money(a)}`).join(' · ')}</p>`}</div>`;
  }

  // ---------------- Demo / simulator ----------------
  function demoTab() {
    const k = c();
    if (!k.isDemo) {
      return html`<div class="card"><h3 class="card-title">🧪 Practice with a demo copy</h3>
        <p>Create a private copy of this pool with a <b>simulated game</b>. Fill it with fake fans, draw numbers, and run a whole game in about a minute to see how winners are crowned — without touching your real pool.</p>
        <button class="btn btn-primary" data-action="demo-copy">Create demo copy</button></div>`;
    }
    const games = st.data.games;
    return html`<div class="sim-panel"><h3>🧪 Game simulator</h3>
      <p class="small" style="opacity:.85">Open the <a href="${k.url}" target="_blank" rel="noopener" style="color:#facc15">public page ↗</a> on your phone and watch it update live while you run the game.</p>
      <div class="row" style="margin:.75rem 0"><button class="btn btn-sm" data-sim="fill">Fill with fake fans</button><button class="btn btn-sm" data-sim="clear">Clear entries</button>
        ${isSq() && !k.settings.digits?.published_at ? html`<button class="btn btn-sm" data-action="digits">Draw numbers</button>` : ''}</div>
      ${games.map((g) => html`<div style="background:rgba(0,0,0,.25);border-radius:12px;padding:.75rem;margin-top:.6rem">
        <div class="row between"><b>${g.away.abbr} ${g.awayScore} @ ${g.home.abbr} ${g.homeScore}</b><span class="small">${g.state === 'pre' ? 'Not started' : gameStateLabel(g)}${g.sim?.running ? ' · ▶ running' : ''}</span></div>
        <div class="row" style="margin-top:.6rem;gap:.4rem">
          ${g.sim?.running ? html`<button class="btn btn-sm" data-sim="pause" data-game="${g.id}">⏸ Pause</button>`
            : html`<button class="btn btn-sm btn-primary" data-sim="start" data-game="${g.id}" data-speed="fast">▶ Run fast (~1 min)</button><button class="btn btn-sm" data-sim="start" data-game="${g.id}" data-speed="normal">▶ Normal (~3 min)</button>`}
          <button class="btn btn-sm" data-sim="quarter" data-game="${g.id}">⏭ Next quarter</button>
          <button class="btn btn-sm" data-sim="finish" data-game="${g.id}">🏁 Finish</button>
          <button class="btn btn-sm" data-sim="reset" data-game="${g.id}">↺ Reset</button></div>
        <div class="row" style="margin-top:.5rem;gap:.4rem">${['away', 'home'].map((side) => html`<span class="small" style="opacity:.8">${g[side].abbr}:</span>${[7, 3, 2].map((pts) => html`<button class="btn btn-xs" data-sim="score" data-game="${g.id}" data-side="${side}" data-pts="${pts}">+${pts}</button>`)}`)}</div>
      </div>`)}
    </div>`;
  }

  // ---------------- Share ----------------
  function shareTab() {
    const k = c();
    const msg = `${ctx.info.tenant.name} ${k.title}! ${k.settings.subtitle ? `${k.settings.subtitle}. ` : ''}${isSq() ? `Pick your squares (${money(k.settings.price_cents)} each)` : `Make your picks (${money(k.settings.price_cents)}/entry)`}: ${k.url}`;
    const qr = `/api/t/${T}/c/${k.slug}/qr.svg`;
    return html`<div class="card"><h3 class="card-title">Share link</h3>
        <div class="copy-field"><input class="input" readonly value="${k.url}"><button class="btn" data-copy="${k.url}">Copy</button></div>
        <div class="share-box" style="margin-top:1rem"><img src="${qr}" alt="QR code"><div class="stack"><a class="btn btn-sm" href="${qr}" download="${k.slug}-qr.svg">⬇ Download QR</a><a class="btn btn-sm" href="${k.url}/print" target="_blank" rel="noopener">🖨 Print board</a></div></div></div>
      <div class="card"><h3 class="card-title">Text / group chat message</h3><textarea class="input" rows="3" readonly>${msg}</textarea>
        <div class="row" style="margin-top:.5rem"><button class="btn btn-sm" data-copy="${msg}">Copy message</button><a class="btn btn-sm" href="sms:?&body=${encodeURIComponent(msg)}">Send as text</a></div></div>`;
  }

  async function loadScoring() {
    try { st.scoring = await api(`${API}/scoring-audit`); } catch (err) { st.scoring = { error: err.message }; }
    if (st.tab === 'audit') render();
  }

  function auditTab() {
    const a = st.scoring;
    if (!a) return html`<div class="card"><p class="muted">Loading score audit…</p></div>`;
    if (a.error) return html`<div class="card"><p class="error-text">${a.error}</p></div>`;
    const LBL = { verified: '✓ Verified', manual: '✓ Approved', pending: '⏳ Verifying', mismatch: '⚠ Mismatch' };
    const f = a.feed || {};
    const backoff = Object.entries(f.backoff || {}).filter(([, v]) => v.failures);
    const needs = a.results.filter((r) => r.verify.status === 'mismatch');
    return html`<div class="stack">
      <div class="card"><div class="row between"><div><h3 class="card-title" style="margin:0">Score verification</h3>
        <p class="small muted" style="margin:.25rem 0 0">Every quarter result is re-checked against a second, independent ESPN data source before winners are final. If the sources disagree, the pool won't finalize until they agree or you approve it.</p></div>
        <button class="btn btn-primary" data-action="reverify">Re-check now</button></div>
        <div class="small muted" style="margin-top:.6rem">Live feed: ${f.requests || 0} requests · ${f.failures || 0} failed · ${f.rateLimited || 0} rate-limited · ${f.mirrorUsed || 0} served by backup host · ${f.staleServed || 0} served from cache${backoff.length ? html` · <b>backing off:</b> ${backoff.map(([h, v]) => `${h} (${v.retryInSec}s)`).join(', ')}` : ''}</div></div>
      ${needs.length ? html`<p class="notice warn">⚠ ${needs.length} result(s) need review. Compare against the official box score, then approve.</p>` : ''}
      <div class="card"><h3 class="card-title">Results audit</h3>
        ${a.results.length ? html`<div class="table-wrap"><table class="table cards audit-table small"><thead><tr><th>Period</th><th>Score</th><th>Square</th><th>Winner</th><th>Check</th><th></th></tr></thead><tbody>
          ${a.results.map((r) => html`<tr>
            <td data-label="Period"><b>${r.label}</b>${r.game && a.games.length > 1 ? html`<div class="muted">${r.game.name}</div>` : ''}</td>
            <td data-label="Score">${r.scores ? html`<b>${r.scores.top} – ${r.scores.left}</b> <span class="muted">(ends ${r.scores.topDigit} / ${r.scores.leftDigit})</span>` : '—'}</td>
            <td data-label="Square">${r.position ? html`<b>#${r.position.square}</b> <span class="muted">col ${r.position.col} · row ${r.position.row}</span>` : '—'}</td>
            <td data-label="Winner">${r.winner ? html`${r.winner.name} · <b>${money(r.amountCents || 0)}</b>${r.winner.reference ? html`<div class="muted mono">${r.winner.reference}</div>` : ''}` : html`${r.rolled ? 'Unsold · rolled over' : r.house ? 'Unsold · to team' : '—'}${r.amountCents ? html` · ${money(r.amountCents)}` : ''}`}</td>
            <td data-label="Check" class="v-${r.verify.status}" title="${r.verify.detail ? JSON.stringify(r.verify.detail) : ''}">${LBL[r.verify.status] || r.verify.status}${r.verify.at ? html` <span class="muted" style="font-weight:400">${fmtDate(r.verify.at, { hour: 'numeric', minute: '2-digit' })}</span>` : ''}${r.verify.status === 'pending' && r.verify.attempts ? html` <span class="muted" style="font-weight:400">· attempt ${r.verify.attempts}</span>` : ''}</td>
            <td class="actions-cell">${r.verify.status === 'pending' || r.verify.status === 'mismatch' ? html`<button class="btn btn-xs" data-approve="${r.key}">Approve</button>` : ''}</td></tr>`)}
        </tbody></table></div>` : html`<p class="muted small">No results yet — they appear here as each quarter ends.</p>`}
        ${a.results.some((r) => r.numbers) ? html`<p class="small muted" style="margin-top:.6rem">How to check: find the last digit of each team's score on the axis — the column under the ${c().settings.top_label} digit and the row beside the ${c().settings.left_label} digit meet at the winning square.</p>` : ''}
      </div></div>`;
  }

  function activityTab() {
    if (!st.audit) return html`<div class="page-loading" style="min-height:120px"><div class="spinner"></div></div>`;
    return html`<div class="card"><h3 class="card-title">Activity log</h3><ul class="audit-list">${st.audit.map((a) => html`<li><time>${fmtDate(a.created_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
      <span><b>${a.action.replace(/_/g, ' ')}</b> <span class="muted">by ${a.actor === 'public' ? 'entrant' : a.actor}</span>
        ${a.subject ? a.subject.map((s) => html`<div class="audit-subject"><b>${s.name}</b>${s.squares.length ? html` · squares <b>#${s.squares.join(', #')}</b>` : ''}${s.entries.length ? html` · ${s.entries.join(', ')}` : ''} · ${money(s.amountCents)} · ${methodName(s.method)} · <span class="mono">${s.reference}</span></div>`)
          : a.target ? html` <span class="mono small">${a.target}</span>` : ''}
        ${auditDetails(a)}</span></li>`)}</ul></div>`;
  }

  function auditDetails(a) {
    let d;
    try { d = a.details ? JSON.parse(a.details) : null; } catch { return ''; }
    if (!d || typeof d !== 'object') return '';
    if (a.action === 'status_changed') return html`<div class="audit-subject">${d.from} → <b>${d.to}</b></div>`;
    if (a.action === 'member_updated' || a.action === 'deadline_reached' || a.action === 'result_approved_manually') return html`<div class="audit-subject small muted">${Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')}</div>`;
    if (d.reason) return html`<div class="audit-subject small muted">Reason: ${d.reason}</div>`;
    return '';
  }

  // ---------------- Sheets ----------------
  function orderSheet(orderId, squareIdx) {
    const o = st.orders.orders.find((x) => x.id === orderId);
    if (!o) return;
    const s = sheet({
      title: isSq() ? `Square #${squareIdx + 1}` : o.full_name,
      body: html`<dl class="kv"><dt>Name</dt><dd>${o.full_name}</dd><dt>Phone</dt><dd>${o.phone ? html`<a href="tel:${o.phone.replace(/[^\d+]/g, '')}">${o.phone}</a>` : '—'}</dd>
        ${o.email ? html`<dt>Email</dt><dd>${o.email}</dd>` : ''}<dt>Player</dt><dd>${playerLabel(o) || '—'}</dd><dt>Method</dt><dd>${methodName(o.payment_method)}</dd>
        <dt>Reference</dt><dd class="mono">${o.reference}</dd><dt>Reserved</dt><dd>${fmtDate(o.created_at)}</dd>
        ${isSq() ? html`<dt>Squares</dt><dd>${o.items.map((i) => html`<span class="mini-sq-tag ${i.payment_status === 'paid' ? 'paid' : ''}" style="margin:0 .2rem .2rem 0">#${i.square_idx + 1}</span>`)}</dd>` : ''}</dl>
        <div class="stack" style="margin-top:1rem">
          ${(() => { const it = o.items.find((i) => i.square_idx === squareIdx); return it ? html`<button class="btn btn-block ${it.payment_status === 'paid' ? '' : 'btn-success'}" data-s-item="${it.id}" data-to="${it.payment_status === 'paid' ? 'unpaid' : 'paid'}">${it.payment_status === 'paid' ? `Mark #${squareIdx + 1} unpaid` : `✓ Mark #${squareIdx + 1} paid`}</button>` : ''; })()}
          ${o.items.length > 1 ? html`<button class="btn btn-block btn-outline" data-s-order="${o.id}" data-to="paid">Mark all ${o.items.length} paid</button>` : ''}
          <div class="row"><button class="btn grow" data-s-edit="${o.id}">Edit details</button><button class="btn btn-danger grow" data-s-release="${o.id}" ${isSq() ? html`data-sq="${squareIdx}"` : ''}>Release…</button></div></div>`,
    });
    s.el.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.sItem) { s.close(); await setPay({ itemIds: [Number(b.dataset.sItem)] }, b.dataset.to); }
      if (b.dataset.sOrder) { s.close(); await setPay({ orderId: Number(b.dataset.sOrder) }, b.dataset.to); }
      if (b.dataset.sEdit) { s.close(); editSheet(Number(b.dataset.sEdit)); }
      if (b.dataset.sRelease) { s.close(); await release(Number(b.dataset.sRelease), b.dataset.sq != null ? Number(b.dataset.sq) : null); }
    });
  }

  function editSheet(orderId) {
    const o = st.orders.orders.find((x) => x.id === orderId);
    const s = sheet({
      title: 'Edit entry',
      body: html`<form novalidate><label class="field"><span>Full name</span><input name="fullName" value="${o.full_name}" required></label>
        <div class="grid-2"><label class="field"><span>Phone</span><input name="phone" type="tel" value="${o.phone}"></label><label class="field"><span>Email</span><input name="email" type="email" value="${o.email}"></label></div>
        <div class="grid-2"><div>${playerPicker(o)}</div>
          <label class="field"><span>Payment method</span><select name="paymentMethod">${['venmo', 'cash', 'other'].map((m) => html`<option value="${m}" ${o.payment_method === m ? 'selected' : ''}>${methodName(m)}</option>`)}</select></label></div>
        <label class="field"><span>Private notes</span><textarea name="notes" maxlength="500">${o.notes}</textarea></label>
        <p class="error-text" data-error></p><button class="btn btn-primary btn-block" type="submit">Save</button></form>`,
    });
    wirePicker(s.el.querySelector('form'));
    s.el.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        await api(`${API}/orders/${o.id}`, { method: 'PATCH', body: { fullName: f.fullName.value, phone: f.phone.value, email: f.email.value, ...readPicker(f), paymentMethod: f.paymentMethod.value, notes: f.notes.value } });
        s.close(); toast('Saved', 'ok'); await reload();
      } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
    });
  }

  function manualSheet() {
    const squares = [...st.adminSel];
    const k = c();
    const s = sheet({
      title: `Add ${squares.length} square${squares.length > 1 ? 's' : ''}`,
      body: html`<form novalidate><p class="small muted">${squares.map((i) => `#${i + 1}`).join(', ')} · ${money(squares.length * k.settings.price_cents)}</p>
        <label class="field"><span>Full name</span><input name="fullName" required autofocus></label>
        <div class="grid-2"><label class="field"><span>Phone (optional)</span><input name="phone" type="tel"></label><label class="field"><span>Email (optional)</span><input name="email" type="email"></label></div>
        <div class="grid-2"><div>${playerPicker(null)}</div>
          <label class="field"><span>Method</span><select name="paymentMethod">${['cash', 'venmo', 'other'].map((m) => html`<option value="${m}">${methodName(m)}</option>`)}</select></label></div>
        <label class="check"><input type="checkbox" name="paid" checked> Already paid</label>
        <p class="error-text" data-error></p><button class="btn btn-primary btn-block btn-lg" type="submit" style="margin-top:1rem">Add to board</button></form>`,
    });
    wirePicker(s.el.querySelector('form'));
    s.el.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const r = await api(`${API}/manual-reservation`, { method: 'POST', body: { squares, fullName: f.fullName.value, phone: f.phone.value, email: f.email.value, ...readPicker(f), paymentMethod: f.paymentMethod.value, paid: f.paid.checked } });
        st.adminSel.clear(); s.close(); toast(`Added · ref ${r.reference}`, 'ok'); await reload();
      } catch (err) { f.querySelector('[data-error]').textContent = err.message; }
    });
  }

  // ---------------- Actions ----------------
  async function reload() {
    await Promise.all([load(), loadOrders()]);
    st.audit = null;
    st.scoring = null;
    render();
  }
  async function setPay(target, status) {
    try { await api(`${API}/payment`, { method: 'POST', body: { ...target, status } }); toast(status === 'paid' ? 'Marked paid — the board shows green' : 'Marked unpaid', 'ok'); await reload(); } catch (err) { toast(err.message, 'err'); }
  }
  async function release(orderId, squareIdx) {
    const o = st.orders.orders.find((x) => x.id === orderId);
    const items = squareIdx != null ? o.items.filter((i) => i.square_idx === squareIdx) : o.items;
    const anyPaid = items.some((i) => i.payment_status === 'paid');
    let all = false;
    if (squareIdx != null && o.items.length > 1) all = await confirmDialog({ title: 'Release which squares?', message: `${o.full_name} has ${o.items.length} squares. Release all of them, or cancel to release only #${squareIdx + 1}.`, confirmText: `Release all ${o.items.length}` });
    const target = all ? o.items : items;
    const r = await confirmDialog({
      title: `Release ${isSq() ? target.map((i) => `#${i.square_idx + 1}`).join(', ') : 'entry'}?`,
      message: `This makes ${isSq() ? 'the square(s) available again' : 'the entry inactive'}. History is kept in the audit log.`,
      confirmText: 'Release', danger: true,
      requireCheck: anyPaid || target.some((i) => i.payment_status === 'paid') ? 'This was PAID — I will handle the refund separately.' : null,
      input: { label: 'Reason (optional)', placeholder: 'e.g. duplicate, changed mind' },
    });
    if (!r) return;
    try {
      await api(`${API}/release`, { method: 'POST', body: { itemIds: target.map((i) => i.id), confirm: true, confirmPaid: true, reason: r.value } });
      toast('Released', 'ok'); await reload();
    } catch (err) { toast(err.message, 'err'); }
  }
  async function changeStatus(status) {
    const msgs = { open: 'Open this pool to the public?', closed: 'Lock entries now? No new reservations will be accepted.', final: 'Mark this pool final? Results will be locked.', archived: 'Archive this pool? It will be hidden from the public.' };
    if (!(await confirmDialog({ title: 'Change status', message: msgs[status] || `Set status to ${status}?`, confirmText: 'Yes' }))) return;
    try {
      await api(`${API}/status`, { method: 'POST', body: { status } });
    } catch (err) {
      if (err.status === 400 && /price/i.test(err.message) && err.data.problems?.length === 1) {
        if (!(await confirmDialog({ title: 'Free pool?', message: 'The price is $0. Open it as a free pool?', confirmText: 'Open free pool' }))) return;
        await api(`${API}/status`, { method: 'POST', body: { status, confirmFree: true } }).catch((e2) => toast(e2.message, 'err'));
      } else { toast(err.message, 'err'); return; }
    }
    toast('Status updated', 'ok');
    await reload();
  }
  async function drawDigits() {
    const ok = await confirmDialog({ title: 'Draw the numbers?', message: 'Each axis gets a secure random 0–9 order. This is permanent and visible to everyone immediately.', confirmText: 'Draw & publish', requireCheck: 'I understand the numbers cannot be changed.' });
    if (!ok) return;
    try { await api(`${API}/digits`, { method: 'POST', body: { confirm: true } }); }
    catch (err) {
      if (!err.data?.needsOpenConfirm) return toast(err.message, 'err');
      if (!(await confirmDialog({ title: 'Pool is still open', message: 'Entries are still open. Usually you close the board first. Draw anyway?', confirmText: 'Draw anyway', danger: true }))) return;
      await api(`${API}/digits`, { method: 'POST', body: { confirm: true, allowWhileOpen: true } }).catch((e2) => toast(e2.message, 'err'));
    }
    toast('Numbers drawn!', 'ok');
    await reload();
  }
  function linkGameSheet() {
    let chosen = [];
    const s = sheet({ title: isSq() ? 'Choose the live game(s)' : 'Pick games', wide: true, body: html`${isSq() ? html`<p class="small muted">Pick one game, or several to use this board for all of them (prize pool split evenly per game).</p>` : ''}<div id="pick"></div><div class="sheet-foot"><button class="btn btn-primary btn-block" data-save>Use selected</button></div>` });
    schedulePicker(s.el.querySelector('#pick'), { multi: true, onChange: (evs) => { chosen = evs; } });
    s.el.querySelector('[data-save]').addEventListener('click', async () => {
      if (!chosen.length) return toast('Pick a game first', 'err');
      const keepName = isSq() && chosen.length === 1 ? st.data.games[0]?.name : '';
      try {
        await api(`${API}/games`, { method: 'PUT', body: { games: chosen.map((g) => ({ provider: 'espn', league: g.league, eventId: g.eventId, name: keepName && !/ at /.test(keepName) ? keepName : g.notes || '' })) } });
        s.close(); toast('Game linked — live scoring is on', 'ok'); await reload();
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  on(root, 'change', '[data-admin-numgame]', (_e, el) => { st.numGame = Number(el.value); render(); });
  on(root, 'click', '[data-action="reverify"]', async (_e, b) => {
    b.disabled = true; b.textContent = 'Checking…';
    try { const r = await api(`${API}/verify`, { method: 'POST' }); toast(r.verified || r.mismatched || r.waiting ? `${r.verified} verified · ${r.waiting} still checking · ${r.mismatched} need review` : 'Nothing waiting for verification', r.mismatched ? 'err' : 'ok'); } catch (err) { toast(err.message, 'err'); }
    st.scoring = null; await reload();
  });
  on(root, 'click', '[data-approve]', async (_e, b) => {
    const key = b.dataset.approve;
    const r = st.scoring?.results.find((x) => x.key === key);
    const ok = await confirmDialog({ title: `Approve ${r?.label || 'result'}?`, message: `Only approve after checking the official box score shows ${r?.scores ? `${r.scores.top} – ${r.scores.left}` : 'this score'}. This is recorded in the activity log.`, confirmText: 'I checked — approve' });
    if (!ok) return;
    try { await api(`${API}/results/${encodeURIComponent(key)}/approve`, { method: 'POST', body: { confirm: true, note: 'Approved from score audit' } }); toast('Approved', 'ok'); } catch (err) { toast(err.message, 'err'); }
    await reload();
  });
  on(root, 'click', '[data-tab]', (e, b) => { e.preventDefault(); st.tab = b.dataset.tab; history.replaceState({}, '', `${location.pathname}?tab=${st.tab}`); render(); });
  on(root, 'click', '[data-status]', (_e, b) => changeStatus(b.dataset.status));
  on(root, 'click', '[data-action=digits]', drawDigits);
  on(root, 'click', '[data-sq]', (_e, b) => {
    if (!b.classList.contains('square')) return;
    const i = Number(b.dataset.sq);
    const sq = st.data.board.squares[i];
    if (sq.s === 'a') {
      if (c().status === 'final') return;
      st.adminSel.has(i) ? st.adminSel.delete(i) : st.adminSel.add(i);
      render();
    } else orderSheet(sq.o, i);
  });
  on(root, 'click', '[data-action=clear-admin-sel]', () => { st.adminSel.clear(); render(); });
  on(root, 'click', '[data-action=manual]', manualSheet);
  on(root, 'input', '[data-filter]', (_e, el) => { st.filter[el.dataset.filter] = el.value; const pos = el.selectionStart; render(); const again = root.querySelector(`[data-filter="${el.dataset.filter}"]`); again?.focus(); if (pos != null && again?.setSelectionRange) again.setSelectionRange(pos, pos); });
  on(root, 'click', '[data-order-pay]', (_e, b) => setPay({ orderId: Number(b.dataset.orderPay) }, b.dataset.to));
  on(root, 'click', '[data-item-pay]', (_e, b) => setPay({ itemIds: [Number(b.dataset.itemPay)] }, b.dataset.to));
  on(root, 'click', '[data-edit]', (_e, b) => editSheet(Number(b.dataset.edit)));
  on(root, 'click', '[data-release]', (_e, b) => release(Number(b.dataset.release), null));
  on(root, 'click', '[data-action=refresh]', async () => { try { await api(`${API}/games/refresh`, { method: 'POST' }); toast('Scores refreshed', 'ok'); await reload(); } catch (err) { toast(err.message, 'err'); } });
  on(root, 'click', '[data-manual]', async (_e, b) => {
    if (!(await confirmDialog({ title: 'Switch to manual scoring?', message: 'Automatic score updates will stop for this game. You will enter scores by hand.', confirmText: 'Switch', danger: true }))) return;
    const g = st.data.games.find((x) => x.id === Number(b.dataset.manual));
    await api(`${API}/games/${g.id}`, { method: 'PATCH', body: { override: true, homeLines: g.homeLines, awayLines: g.awayLines, state: g.state, period: g.period } }).catch((err) => toast(err.message, 'err'));
    await reload();
  });
  on(root, 'submit', '[data-score]', async (e, f) => {
    e.preventDefault();
    const lines = (side) => { const a = [0, 1, 2, 3, 4].map((i) => f.elements[`${side}${i}`].value.trim()); while (a.length && a.at(-1) === '') a.pop(); return a.map((x) => Number(x || 0)); };
    try {
      await api(`${API}/games/${f.dataset.score}`, { method: 'PATCH', body: { homeLines: lines('home'), awayLines: lines('away'), state: f.state.value, period: Number(f.period.value) } });
      toast('Score saved — winners updated', 'ok'); await reload();
    } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'click', '[data-action=link-game]', linkGameSheet);
  on(root, 'submit', '#settings-form', async (e, f) => {
    e.preventDefault();
    try {
      const body = readSettings(f);
      const r = await api(API, { method: 'PATCH', body });
      st.data.contest = r.contest;
      toast('Settings saved', 'ok'); await reload();
    } catch (err) { f.querySelector('[data-error]').textContent = err.message; toast(err.message, 'err'); }
  });
  on(root, 'input', '#settings-form', updatePayoutPreview);
  on(root, 'change', '#settings-form [name=po_mode]', (_e, sel) => {
    const fixed = sel.value === 'fixed';
    const f = sel.form;
    f.po_pool.disabled = fixed;
    f.po_basis.disabled = fixed;
    for (const k of ['q1', 'q2', 'q3', 'final']) {
      const input = f.elements[`po_${k}`];
      input.step = fixed ? '0.01' : '1';
      input.value = '';
      input.closest('label').querySelector('[data-unit]').textContent = fixed ? '($)' : '(%)';
    }
    f.po_final.focus();
    updatePayoutPreview();
  });
  on(root, 'change', '[data-upload=qr]', async (_e, input) => {
    const fd = new FormData();
    fd.append('file', input.files[0]);
    try { await api(`${API}/qr`, { method: 'POST', form: fd }); toast('QR code uploaded', 'ok'); await reload(); } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'click', '[data-action=delete]', async () => {
    const r = await confirmDialog({ title: 'Delete pool?', message: 'This permanently deletes the pool. Type the pool URL to confirm.', confirmText: 'Delete forever', danger: true, input: { label: `Type "${c().slug}"` } });
    if (!r) return;
    try { await api(API, { method: 'DELETE', body: { confirm: r.value } }); toast('Deleted', 'ok'); navigate('/'); } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'change', '[data-paidout]', async (_e, el) => {
    await api(`${API}/results/${el.dataset.paidout}/paid-out`, { method: 'POST', body: { paid: el.checked } }).catch((err) => toast(err.message, 'err'));
    await reload();
  });
  on(root, 'click', '[data-action=demo-copy]', async () => {
    try { const r = await api(`${API}/demo-copy`, { method: 'POST' }); toast('Demo copy created', 'ok'); navigate(`/contests/${r.contest.id}?tab=demo`); } catch (err) { toast(err.message, 'err'); }
  });
  on(root, 'click', '[data-sim]', async (_e, b) => {
    const body = { action: b.dataset.sim, gameId: b.dataset.game ? Number(b.dataset.game) : undefined, speed: b.dataset.speed, side: b.dataset.side, points: b.dataset.pts ? Number(b.dataset.pts) : undefined };
    if (body.action === 'clear' && !(await confirmDialog({ title: 'Clear demo entries?', message: 'Removes all entries and numbers from this demo pool.', confirmText: 'Clear', danger: true }))) return;
    b.classList.add('is-busy');
    try { await api(`${API}/sim`, { method: 'POST', body }); await reload(); } catch (err) { toast(err.message, 'err'); b.classList.remove('is-busy'); }
  });

  render();
  // Live: refresh when the public board changes (new reservations, scores, sim ticks).
  let pending = null;
  feed = liveFeed(`/api/t/${T}/c/${c().slug}/events`, async () => {}, (rev) => {
    if (!document.body.contains(root)) { feed?.close(); return; }
    if (rev <= st.data.contest.revision || st.tab === 'settings') return;
    clearTimeout(pending);
    pending = setTimeout(() => { if (document.body.contains(root) && !document.querySelector('.sheet-backdrop')) reload().catch(() => {}); }, 400);
  });
}

export { esc };
