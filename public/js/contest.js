// Public contest page (squares or pick'em).
import { $, api, boot, html, liveFeed, money, on, sheet, siteHeader, teamBadge, toast, gameStateLabel, fmtDate, loadMe, axisLabels } from './core.js';
import { mineHtml, payPanel } from './checkout.js';
import { SquaresView } from './squares.js';
import { PickemView } from './pickem.js';
import { Alerts } from './alerts.js';

const T = boot.tenant.slug;
const C = boot.contestSlug;
const API = `/t/${T}/c/${C}`;
const app = $('#app');

const state = { board: null, rev: -1, mine: null, tab: 'board', view: null, overlay: null, alerts: null };

function frame(b) {
  const c = b.contest;
  const actions = html`${c.showLeaderboard ? html`<button class="btn btn-sm head-lb" data-action="open-leaderboard" aria-label="Player leaderboard">🏆 <span>Leaderboard</span></button>` : ''}
    <button class="btn btn-sm" data-action="print" aria-label="Print board">🖨 <span>Print</span></button>
    ${b.viewerIsAdmin ? html`<a class="btn btn-sm" href="${boot.base}/admin/contests/${c.id}">⚙ <span>Manage</span></a>` : ''}`;
  app.innerHTML = String(html`
    ${c.isDemo ? html`<div class="demo-banner no-print">DEMO POOL — simulated game, not real money</div>` : ''}
    ${c.status === 'draft' ? html`<div class="preview-banner no-print">Preview — this pool is a draft and is only visible to admins.</div>` : ''}
    ${siteHeader(b.tenant, { title: c.title, sub: c.subtitle, actions })}
    <main id="main" class="contest t-${c.type}" data-tab="board">
      <div class="main">
        <div class="top-row">
          <div id="scorebug"></div>
          <div class="stat-bar">
            <div id="stats"></div>
            <div class="quick no-print">
              <button type="button" class="quick-btn" data-action="open-info"><i aria-hidden="true">💵</i><span>Payments &amp; Payouts</span></button>
              <button type="button" class="quick-btn" data-action="open-mine"><i aria-hidden="true">★</i><span>My ${c.type === 'squares' ? 'Squares' : 'Entries'}</span><b class="count hidden" id="mine-count"></b></button>
              <button type="button" class="quick-btn" data-action="open-alerts" id="alerts-btn"><i aria-hidden="true">🔔</i><span>Alerts</span></button>
              <button type="button" class="quick-btn" data-action="open-share"><i aria-hidden="true">🔗</i><span>Share</span></button>
            </div>
          </div>
        </div>
        <div id="periods"></div>
        ${c.type === 'pickem' ? html`<nav class="tabs mobile-tabs no-print" role="tablist" aria-label="Pool sections">
          ${[['board', 'Make Picks'], ['standings', 'Standings']].map(([k, l]) => html`<button role="tab" data-tab="${k}" aria-selected="${k === 'board'}">${l}</button>`)}
        </nav>` : ''}
        <section class="sec sec-board" id="sec-board"></section>
        ${c.type === 'pickem' ? html`<section class="sec sec-standings" id="sec-standings"></section>` : ''}
      </div>
    </main>
    <footer class="site-footer no-print">
      <p>${b.tenant.name} · Powered by <a href="${boot.apex}">TeamPoolHub</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>
      <p class="tiny">Live scores update automatically. Organizers are responsible for complying with local fundraising rules.</p>
    </footer>
    <div class="checkout-bar no-print" id="checkout-bar" aria-live="polite"></div>
    <div id="print-pages" class="print-pages"></div>`);
}

function multiScore(b) {
  return html`<div class="multi-score">${b.games.map((g, i) => {
    const live = g.state === 'in' || g.state === 'half';
    return html`<div class="ms-row ${live ? 'live' : ''}"><span class="ms-n">G${i + 1}</span>
      <span class="ms-team">${teamBadge(g.away)}<b>${g.away.abbr}</b></span>
      <span class="ms-score">${g.state === 'pre' ? '@' : html`<span class="no-print">${g.awayScore}<i>–</i>${g.homeScore}</span><span class="print-only-inline">@</span>`}</span>
      <span class="ms-team right"><b>${g.home.abbr}</b>${teamBadge(g.home)}</span>
      <span class="ms-state print-only-inline">${fmtDate(g.startTime, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
      <span class="ms-state no-print">${live ? html`<span class="chip chip-live">${gameStateLabel(g)}</span>` : g.state === 'pre' ? fmtDate(g.startTime, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : gameStateLabel(g)}</span></div>`;
  })}</div>`;
}

function scorebug(b) {
  if (b.contest.type === 'squares' && b.games?.length > 1) return multiScore(b);
  const g = b.game || (b.games?.length === 1 ? b.games[0] : null);
  if (!g) return '';
  const c = b.contest;
  const live = g.state === 'in' || g.state === 'half';
  const L = axisLabels(c, g);
  const axisTag = (side) => (c.type === 'squares' ? html`<span class="axis-tag">${c.topSide === side ? `▲ ${L.decided ? 'Top' : L.top}` : `◀ ${L.decided ? 'Side' : L.left}`}</span>` : '');
  const team = (t, side, right) => html`<div class="team ${right ? 'right' : ''}">${teamBadge(t)}<div class="tname">${t.short || t.name}${t.record ? html`<small>${t.record}</small>` : ''}${axisTag(side)}</div></div>`;
  const n = Math.max(4, g.homeLines.length, g.awayLines.length);
  const cols = Array.from({ length: n }, (_, i) => i);
  return html`<div class="scorebug" aria-live="polite">
    ${team(g.away, 'away', false)}
    <div class="mid">
      <div class="${g.state === 'pre' ? '' : 'print-only'}" style="font-size:1.4rem;font-family:var(--font-head)">VS</div>
      ${g.state === 'pre' ? '' : html`<div class="row no-print" style="gap:.6rem;justify-content:center"><span class="pts">${g.awayScore}</span><span style="opacity:.5">–</span><span class="pts">${g.homeScore}</span></div>`}
      <span class="when print-only-inline">${fmtDate(g.startTime)}</span>
      <span class="no-print">${live ? html`<span class="chip chip-live">${gameStateLabel(g)}</span>` : html`<span class="when">${g.state === 'pre' ? fmtDate(g.startTime) : gameStateLabel(g)}</span>`}</span>
      ${g.name ? html`<span class="when">${g.name}</span>` : ''}
    </div>
    ${team(g.home, 'home', true)}
    ${g.state !== 'pre' ? html`<table class="linescore no-print" style="grid-column:1/-1"><thead><tr><th></th>${cols.map((i) => html`<th>${i < 4 ? i + 1 : 'OT'}</th>`)}<th>T</th></tr></thead>
      <tbody>${[['away', g.away, g.awayLines, g.awayScore], ['home', g.home, g.homeLines, g.homeScore]].map(([, t, l, s]) => html`<tr><td>${t.abbr}</td>${cols.map((i) => html`<td>${l[i] ?? '–'}</td>`)}<td class="tot">${s}</td></tr>`)}</tbody></table>` : ''}
  </div>`;
}

function infoSection(b) {
  const c = b.contest;
  const pot = b.pot || {};
  let payouts = '';
  if (c.type === 'squares') {
    const nGames = pot.games || 1;
    const P = (b.periods || []).filter((p) => (p.gameIndex || 0) === 0);
    payouts = html`${nGames > 1 ? html`<p class="small" style="margin:0 0 .5rem"><b>${nGames} games, one board.</b> Your squares count in every game. Each game pays:</p>` : ''}
      <ul class="payout-list">${P.map((p) => html`<li><span>${p.periodLabel || p.label}${c.payouts.mode === 'percent' ? html` <span class="muted small">(${c.payouts.periods[p.periodKey || p.key]}%)</span>` : ''}</span><b>${money(c.payouts.basis === 'sold' ? (p.fullBase ?? p.base) : p.base)}</b></li>`)}</ul>
      ${nGames > 1 ? html`<p class="small" style="margin:.4rem 0 0"><b>${nGames * P.length} chances to win</b> · ${money(pot.prizePool)} total in prizes.</p>` : ''}
      <p class="small muted" style="margin-top:.6rem">${c.payouts.mode === 'percent'
        ? html`Prize pool is ${c.payouts.pool_percent}% of ${c.payouts.basis === 'full' ? 'a full board' : 'squares sold'} (${money(pot.prizePool)} now${c.payouts.basis === 'sold' ? html` · ${money(pot.fullPrize)} if all ${c.grid * c.grid} sell` : ''}). The rest${pot.teamFull ? ` (${money(pot.teamFull)} on a full board)` : ''} supports the team.`
        : 'Fixed payouts per period.'}
      ${c.payouts.unsold === 'rollover' ? ' If a winning square is unsold, its prize rolls to the next period.' : ' Prizes for unsold winning squares go to the team.'}</p>`;
  } else {
    payouts = html`<ul class="payout-list">${c.payouts.places.map((pct, i) => html`<li><span>${['1st', '2nd', '3rd', '4th', '5th'][i]} place <span class="muted small">(${pct}%)</span></span><b>${money(pot.placeAmounts?.[i] || 0)}</b></li>`)}</ul>
      <p class="small muted" style="margin-top:.6rem">Prize pool is ${c.payouts.pool_percent}% of entries (${money(pot.prizePool)} so far). Ties split the prize.${c.tiebreaker ? ' Tiebreaker: closest guess to total points in the final game.' : ''}${c.scoring === 'confidence' ? ' Confidence scoring: correct picks earn the points you assigned.' : ' One point per correct pick.'}</p>`;
  }
  return html`<div class="card"><h3 class="card-title">🏆 Payouts</h3>${payouts}</div>
    ${c.description ? html`<div class="card"><h3 class="card-title">About this pool</h3><div class="rich">${c.description}</div></div>` : ''}
    ${c.rules ? html`<div class="card"><h3 class="card-title">Rules</h3><div class="rich">${c.rules}</div></div>` : ''}
    ${c.type === 'pickem' && c.deadline ? html`<div class="card"><h3 class="card-title">Deadline</h3><p>Entries close ${fmtDate(c.deadline)}.</p></div>` : ''}`;
}

function render() {
  const b = state.board;
  const y = window.scrollY;
  const sc = $('.board-scroller');
  const sx = sc ? [sc.scrollLeft, sc.scrollTop] : null;
  $('#scorebug').innerHTML = String(scorebug(b));
  state.view.update(b);
  renderMine();
  if (state.overlay?.kind === 'info') state.overlay.s.setBody(infoOverlay(b));
  if (state.overlay?.kind === 'leaderboard') loadLeaderboard();
  const sc2 = $('.board-scroller');
  if (sc2 && sx) [sc2.scrollLeft, sc2.scrollTop] = sx;
  if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
}

function infoOverlay(b) {
  const prizes = b.contest.type === 'squares' && b.periods?.length
    ? html`<div class="card io-prizes"><h3 class="card-title">🏆 Prizes &amp; winners</h3>${state.view.periodsHtml(b)}</div>` : '';
  return html`<div class="info-overlay">
    ${prizes}
    <div class="io-pay">${payPanel(b.contest)}</div>
    <div class="io-info">${infoSection(b)}</div>
  </div>`;
}

function mineOverlay() {
  return html`${mineHtml(state.board.contest, state.mine?.orders || null)}${state.view.watchHtml?.() || ''}`;
}

function leaderboardHtml(players) {
  const c = state.board.contest;
  const unit = c.type === 'squares' ? ['square', 'squares'] : ['entry', 'entries'];
  if (!players.length) return html`<div class="lb-empty"><div class="big">🏆</div><p>No players on the roster yet.</p></div>`;
  const total = players.reduce((a, p) => a + p.sold, 0);
  const top = players[0].sold || 1;
  const sellers = players.filter((p) => p.sold);
  const rest = players.filter((p) => !p.sold);
  const medal = (r) => ['🥇', '🥈', '🥉'][r - 1];
  const row = (p) => html`<li class="lb-row ${p.rank <= 3 && p.sold ? `lb-top lb-r${p.rank}` : ''}">
    <span class="lb-rank" aria-label="Rank ${p.rank}">${p.sold && medal(p.rank) ? medal(p.rank) : p.rank}</span>
    <span class="jersey">${p.number || '–'}</span>
    <span class="lb-main"><b>${p.name}</b><span class="lb-bar" aria-hidden="true"><i style="width:${Math.round((p.sold / top) * 100)}%"></i></span></span>
    <span class="lb-count"><b>${p.sold}</b><small>${p.sold === 1 ? unit[0] : unit[1]}</small></span></li>`;
  return html`<p class="lb-sub"><b>${total}</b> ${total === 1 ? unit[0] : unit[1]} sold by <b>${sellers.length}</b> player${sellers.length === 1 ? '' : 's'}</p>
    ${sellers.length ? html`<ol class="lb-list">${sellers.map(row)}</ol>` : html`<p class="notice small">No ${unit[1]} credited to players yet — be the first!</p>`}
    ${rest.length ? html`<details class="lb-rest"><summary>Still waiting on a first sale <span class="chip">${rest.length}</span></summary><ol class="lb-list lb-zero">${rest.map(row)}</ol></details>` : ''}`;
}

async function loadLeaderboard() {
  const ov = state.overlay;
  try {
    const { players } = await api(`${API}/leaderboard`);
    if (state.overlay !== ov) return;
    const open = ov.s.el.querySelector('.lb-rest')?.open;
    ov.s.setBody(leaderboardHtml(players));
    if (open) ov.s.el.querySelector('.lb-rest').open = true;
  } catch (err) { if (state.overlay === ov) ov.s.setBody(html`<p class="notice warn">${err.message}</p>`); }
}

function openLeaderboard() {
  state.overlay?.s.close();
  const s = sheet({ title: '🏆 Player leaderboard', body: html`<div class="page-loading" style="min-height:160px"><div class="spinner"></div></div>`, onClose: () => { state.overlay = null; } });
  s.el.classList.add('overlay-leaderboard');
  state.overlay = { kind: 'leaderboard', s };
  loadLeaderboard();
}

function openShare(c) {
  const url = c.url;
  const text = `${c.title} — pick your squares and support the team!`;
  const enc = encodeURIComponent;
  const s = sheet({
    title: '🔗 Share this pool',
    body: html`<div class="share-sheet">
      <div class="share-link"><input readonly value="${url}" aria-label="Pool link" data-share-url><button type="button" class="btn btn-primary" data-share-copy>Copy</button></div>
      <div class="share-actions">
        ${navigator.share ? html`<button type="button" class="btn btn-dark" data-share-native>📤 Share…</button>` : ''}
        <a class="btn" href="sms:?&body=${enc(`${text} ${url}`)}">💬 Text</a>
        <a class="btn" href="mailto:?subject=${enc(c.title)}&body=${enc(`${text}\n\n${url}`)}">✉️ Email</a>
        <a class="btn" href="https://www.facebook.com/sharer/sharer.php?u=${enc(url)}" target="_blank" rel="noopener">Facebook</a>
      </div>
      <div class="share-qr"><img src="/api${API}/qr.svg" alt="QR code linking to this pool" width="180" height="180"><p class="small muted">Scan to open the pool — great for team chats and printed flyers.</p></div>
    </div>`,
  });
  s.el.querySelector('[data-share-url]').addEventListener('focus', (e) => e.target.select());
  s.el.querySelector('[data-share-copy]').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copied!', 'ok'); } catch { s.el.querySelector('[data-share-url]').select(); toast('Press ⌘C / Ctrl+C to copy'); }
  });
  s.el.querySelector('[data-share-native]')?.addEventListener('click', async () => {
    try { await navigator.share({ title: c.title, text, url }); s.close(); } catch { /* cancelled */ }
  });
}

function renderMine() {
  const n = state.board.mineCount ?? state.board.entries?.filter((e) => e.mine).length ?? 0;
  const cnt = $('#mine-count');
  if (cnt) { cnt.textContent = n; cnt.classList.toggle('hidden', !n); }
  if (state.overlay?.kind === 'mine') state.overlay.s.setBody(mineOverlay());
}

function openOverlay(kind) {
  state.overlay?.s.close();
  const c = state.board.contest;
  const s = kind === 'info'
    ? sheet({ title: 'Payments & Payouts', body: infoOverlay(state.board), wide: true, onClose: () => { state.overlay = null; } })
    : sheet({ title: `My ${c.type === 'squares' ? 'Squares' : 'Entries'}`, body: mineOverlay(), onClose: () => { state.overlay = null; } });
  s.el.classList.add(`overlay-${kind}`);
  state.overlay = { kind, s };
  if (kind === 'mine') refreshMine();
}

const boardSig = (b) => JSON.stringify({ ...b, serverTime: undefined });

export async function refresh() {
  const b = await api(API);
  if (b.revision < state.rev) return;
  // Polling and reconnects often return identical data; re-rendering would only disturb the user.
  const sig = boardSig(b);
  if (sig === state.sig) return;
  state.sig = sig;
  state.rev = b.revision;
  state.board = b;
  render();
}
export async function refreshMine() {
  try { state.mine = await api(`${API}/mine`); } catch { state.mine = { orders: [] }; }
  if (state.board) renderMine();
}

function setTab(tab) {
  state.tab = tab;
  $('#main').dataset.tab = tab;
  for (const btn of document.querySelectorAll('.mobile-tabs [data-tab]')) btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
}

async function init() {
  try {
    await loadMe().catch(() => {});
    const b = await api(API);
    state.board = b;
    state.rev = b.revision;
    state.sig = boardSig(b);
    frame(b);
    const ctx = { api: API, refresh, refreshMine, setTab, onWatchChange: () => state.alerts?.syncWatch(), get board() { return state.board; } };
    state.view = b.contest.type === 'squares' ? new SquaresView(ctx) : new PickemView(ctx);
    render();
    refreshMine();
    state.alerts = new Alerts({
      apiBase: API, contest: b.contest, getWatch: () => state.view.watchPayload?.() || [],
      onState: (on) => { const btn = $('#alerts-btn'); if (btn) { btn.classList.toggle('on', on); btn.querySelector('span').textContent = on ? 'Alerts on' : 'Alerts'; } },
    });
    state.alerts.init();
    if (boot.print) setTimeout(() => window.print(), 600);
    window.addEventListener('beforeprint', () => {
      const pages = state.view.printPagesHtml?.(state.board) || '';
      $('#print-pages').innerHTML = String(pages);
      document.body.classList.toggle('has-print-pages', Boolean(String(pages)));
    });
    window.addEventListener('afterprint', () => { $('#print-pages').innerHTML = ''; document.body.classList.remove('has-print-pages'); });

    on(app, 'click', '.mobile-tabs [data-tab]', (_e, el) => { setTab(el.dataset.tab); window.scrollTo({ top: $('.mobile-tabs').offsetTop - 4, behavior: 'smooth' }); });
    on(app, 'click', '[data-action=print]', () => window.print());
    on(app, 'click', '[data-action=open-info]', () => openOverlay('info'));
    on(app, 'click', '[data-action=open-mine]', () => openOverlay('mine'));
    on(app, 'click', '[data-action=open-alerts]', () => state.alerts.open());
    on(app, 'click', '[data-action=open-leaderboard]', openLeaderboard);
    // Overlay sheets live outside #app, so delegate their actions from the document.
    const root = document.body;
    on(app, 'click', '[data-action=open-share]', () => openShare(state.board.contest));
    on(root, 'click', '[data-action=highlight-mine]', () => { state.overlay?.s.close(); setTab('board'); state.view.highlightMine?.(); });
    on(root, 'click', '.overlay-mine [data-detail]', (_e, el) => { state.overlay?.s.close(); state.view.detail?.(Number(el.dataset.detail)); });
    on(root, 'submit', '[data-form=claim]', async (e, form) => {
      e.preventDefault();
      try {
        await api(`${API}/claim`, { method: 'POST', body: { reference: form.reference.value.trim().toUpperCase(), phoneLast4: form.phoneLast4.value.trim() } });
        toast('Found it — added to this device ★', 'ok');
        await Promise.all([refresh(), refreshMine()]);
      } catch (err) { toast(err.message, 'err'); }
    });

    liveFeed(`/api${API}/events`, refresh, (rev) => { if (rev > state.rev) refresh().catch(() => {}); });
    // Keep relative times and live clocks fresh even without board changes.
    setInterval(() => { if (!document.hidden && state.board?.game?.state === 'in') refresh().catch(() => {}); }, 30000);
  } catch (err) {
    app.innerHTML = String(html`<main class="error-wrap"><div class="error-card"><div class="error-code">${err.status || '!'}</div><h1>${err.message}</h1><p><a class="btn btn-primary" href="${boot.base || '/'}">Back to all pools</a></p></div></main>`);
  }
}

init();
